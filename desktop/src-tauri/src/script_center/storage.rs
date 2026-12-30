//! 脚本库随 configuration 目录一起迁移，脚本和历史不进入全局 preferences.json。
//! 归属与条目名都只作 SQL 参数，不用作文件路径。正文原样保存，不解析、不写进日志。
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::{collections::BTreeMap, fs, path::Path, time::Duration};
use tauri::Manager;

const MAX_REVISION: u64 = (1 << 53) - 1; // JavaScript 可准确表示的最大整数
type Changes = BTreeMap<String, Option<String>>;

#[derive(Serialize)]
pub struct Snapshot {
    revision: u64,
    entries: BTreeMap<String, String>,
}

#[derive(Serialize)]
pub struct Saved {
    revision: u64,
    conflict: bool,
}

fn valid_key(key: &str) -> bool {
    matches!(key, "index" | "view" | "history")
        || key
            .strip_prefix("script/")
            .or_else(|| key.strip_prefix("versions/"))
            .is_some_and(|id| {
                (1..=127).contains(&id.len())
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            })
}

fn database_error(error: rusqlite::Error) -> String {
    // 错误会进入宿主诊断，不能直接透传可能含有数据库内容的原始消息。
    match error.sqlite_error_code() {
        Some(code) => format!("脚本库读写失败（{code:?}）"),
        None => "脚本库数据格式异常".into(),
    }
}

fn open(data: &Path, owner: &str) -> Result<Connection, String> {
    if owner.trim().is_empty() || owner.contains('\0') {
        return Err("缺少有效的脚本库归属".into());
    }
    if !data.is_dir() {
        return Err("当前数据目录不可访问".into());
    }
    let folder = data.join("configuration/script-center");
    fs::create_dir_all(&folder).map_err(|_| "无法创建脚本库目录")?;
    let mut db = Connection::open(folder.join("library.sqlite")).map_err(database_error)?;
    db.busy_timeout(Duration::from_secs(3))
        .map_err(database_error)?;
    let version = |db: &Connection| {
        db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .map_err(database_error)
    };
    if version(&db)? != 1 {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database_error)?;
        // 等待写锁期间，另一个窗口可能已初始化同一个库。
        match version(&tx)? {
            0 => tx.execute_batch(
                "CREATE TABLE revisions(owner TEXT PRIMARY KEY, revision INTEGER NOT NULL) WITHOUT ROWID;
                 CREATE TABLE entries(owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
                     PRIMARY KEY(owner, key)) WITHOUT ROWID;
                 PRAGMA user_version=1;",
            ).map_err(database_error)?,
            1 => {}
            _ => return Err("脚本库版本不兼容，请升级 Desktop".into()),
        }
        tx.commit().map_err(database_error)?;
    }
    Ok(db)
}

fn revision(db: &Connection, owner: &str) -> Result<u64, String> {
    let current = db
        .query_row(
            "SELECT revision FROM revisions WHERE owner=?1",
            [owner],
            |row| row.get(0),
        )
        .optional()
        .map_err(database_error)?
        .unwrap_or(0);
    if current > MAX_REVISION {
        return Err("脚本库版本号超出范围".into());
    }
    Ok(current)
}

fn load(data: &Path, owner: &str) -> Result<Snapshot, String> {
    let mut db = open(data, owner)?;
    // 同一个读事务，防止另一个窗口在取版本和读取条目之间提交。
    let tx = db.transaction().map_err(database_error)?;
    let revision = revision(&tx, owner)?;
    let entries = tx
        .prepare("SELECT key, value FROM entries WHERE owner=?1")
        .and_then(|mut query| {
            query
                .query_map([owner], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<BTreeMap<String, String>>>()
        })
        .map_err(database_error)?;
    if !entries.keys().all(|key| valid_key(key)) {
        return Err("脚本库含有不支持的条目".into());
    }
    tx.commit().map_err(database_error)?;
    Ok(Snapshot { revision, entries })
}

fn save(data: &Path, owner: &str, expected: u64, changes: Changes) -> Result<Saved, String> {
    if !changes.keys().all(|key| valid_key(key)) || expected > MAX_REVISION {
        return Err("无效的脚本库条目或版本号".into());
    }
    let mut db = open(data, owner)?;
    // 先拿写锁再校验版本。跨窗口或独立进程写入时只允许一个相同版本的请求提交。
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let revision = revision(&tx, owner)?;
    if revision != expected || changes.is_empty() {
        return Ok(Saved {
            revision,
            conflict: revision != expected,
        });
    }
    if revision == MAX_REVISION {
        return Err("脚本库版本号已达上限".into());
    }
    for (key, value) in changes {
        if let Some(value) = value {
            tx.prepare_cached(
                "INSERT INTO entries(owner,key,value) VALUES(?1,?2,?3)
                 ON CONFLICT(owner,key) DO UPDATE SET value=excluded.value",
            )
            .and_then(|mut query| query.execute(params![owner, key, value]))
            .map_err(database_error)?;
        } else {
            tx.prepare_cached("DELETE FROM entries WHERE owner=?1 AND key=?2")
                .and_then(|mut query| query.execute(params![owner, key]))
                .map_err(database_error)?;
        }
    }
    // 删除最后一项也保留版本，防止旧窗口在脚本库清空后以初始版本覆盖新数据。
    let revision = revision + 1;
    tx.execute(
        "INSERT INTO revisions(owner,revision) VALUES(?1,?2)
         ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision",
        params![owner, revision],
    )
    .map_err(database_error)?;
    tx.commit().map_err(database_error)?;
    Ok(Saved {
        revision,
        conflict: false,
    })
}

async fn with_storage<T: Send + 'static>(
    webview: tauri::Webview,
    operation: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    super::require_main(webview.label())?;
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        operation(&crate::storage_location::data_dir(&app)?)
    })
    .await
    .map_err(|_| "脚本库后台任务异常".to_string())?
}

#[tauri::command]
pub async fn script_storage_load(
    webview: tauri::Webview,
    owner: String,
) -> Result<Snapshot, String> {
    with_storage(webview, move |data| load(data, &owner)).await
}

#[tauri::command]
pub async fn script_storage_save(
    webview: tauri::Webview,
    owner: String,
    expected_revision: u64,
    changes: Changes,
) -> Result<Saved, String> {
    with_storage(webview, move |data| {
        save(data, &owner, expected_revision, changes)
    })
    .await
}

#[cfg(test)]
mod tests;
