use super::*;
use std::{sync::Barrier, thread};
use tempfile::tempdir;

const OWNER: &str = "dev:个人账号";

fn change(key: &str, value: &str) -> Changes {
    Changes::from([(key.to_owned(), Some(value.to_owned()))])
}

#[test]
fn validates_the_whole_batch_and_uses_only_script_keys() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    for owner in ["", " \n ", "a\0b"] {
        assert!(load(data, owner).is_err());
        assert!(save(data, owner, 0, change("index", "x")).is_err());
    }
    for key in [
        "",
        "scripts",
        "../index",
        "script/",
        "script/.",
        "script/x/y",
        "script/中文",
        "script/%2f",
        "script/a.json",
        "script/ ",
        "script/k\n",
        "script/k\0",
        "versions/",
        "versions/x/y",
        "versions/../a",
        "INDEX",
    ] {
        let mut changes = change("index", "不应落库");
        changes.insert(key.into(), None);
        assert!(save(data, OWNER, 0, changes).is_err(), "{key:?}");
    }
    assert!(!valid_key(&format!("script/{}", "a".repeat(128))));
    assert!(valid_key(&format!("script/{}", "a".repeat(127))));
    assert!(valid_key("script/AZ_09-x"));
    assert!(valid_key("versions/AZ_09-x"));
    assert!(save(data, OWNER, MAX_REVISION + 1, change("index", "x")).is_err());
    assert!(load(data, OWNER).unwrap().entries.is_empty());
    assert_eq!(save(data, OWNER, 0, Changes::new()).unwrap().revision, 0);
}

#[test]
fn isolates_owners_and_rejects_stale_writes_after_deleting_the_last_entry() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let other = "sso:个人账号";
    let key = "script/X-1";
    let first = save(data, OWNER, 0, change(key, "print('中文')")).unwrap();
    assert!(!first.conflict);
    assert_eq!(first.revision, 1);
    assert_eq!(load(data, other).unwrap().revision, 0);
    save(data, other, 0, change(key, "不同的代码")).unwrap();
    let deleted = save(data, OWNER, 1, Changes::from([(key.into(), None)])).unwrap();
    assert_eq!(deleted.revision, 2);
    for expected in [0, 1] {
        let result = save(data, OWNER, expected, change("view", "过期的画布")).unwrap();
        assert!(result.conflict);
        assert_eq!(result.revision, 2);
    }
    assert!(load(data, OWNER).unwrap().entries.is_empty());
    let other = load(data, other).unwrap();
    assert_eq!(other.revision, 1);
    assert_eq!(other.entries[key], "不同的代码");
}

#[test]
fn same_revision_concurrent_windows_commit_exactly_one_consistent_batch() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let ready = Barrier::new(6);
    thread::scope(|scope| {
        let mut workers = Vec::new();
        for i in 0..6 {
            let ready = &ready;
            workers.push(scope.spawn(move || {
                let id = format!("窗口{i}");
                let mut changes = change("index", &id);
                changes.insert(format!("script/{i}"), Some(id.clone()));
                changes.insert(format!("versions/{i}"), Some(id));
                ready.wait();
                (i, save(data, OWNER, 0, changes).unwrap())
            }));
        }
        let attempts: Vec<_> = workers
            .into_iter()
            .map(|task| task.join().unwrap())
            .collect();
        assert!(attempts.iter().all(|(_, result)| result.revision == 1));
        let winners: Vec<_> = attempts
            .iter()
            .filter(|(_, result)| !result.conflict)
            .collect();
        assert_eq!(winners.len(), 1);
        let i = winners[0].0;
        let snapshot = load(data, OWNER).unwrap();
        assert_eq!(snapshot.entries.len(), 3);
        assert_eq!(snapshot.revision, 1);
        assert_eq!(snapshot.entries["index"], format!("窗口{i}"));
        assert_eq!(snapshot.entries[&format!("script/{i}")], format!("窗口{i}"));
        assert_eq!(
            snapshot.entries[&format!("versions/{i}")],
            format!("窗口{i}")
        );
    });
}

#[test]
fn database_error_rolls_back_overwrite_insert_delete_and_does_not_disclose_content() {
    let dir = tempdir().unwrap();
    let data = dir.path();
    let mut changes = change("index", "original");
    changes.insert("view".into(), Some("画布".into()));
    save(data, OWNER, 0, changes).unwrap();
    open(data, OWNER)
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER reject_write BEFORE UPDATE ON revisions
         BEGIN SELECT RAISE(ABORT, 'sensitive-message'); END;",
        )
        .unwrap();
    let mut changes = change("index", "new");
    changes.insert("script/a".into(), Some("SECRET-BODY".into()));
    changes.insert("view".into(), None);
    let Err(error) = save(data, OWNER, 1, changes) else {
        panic!("事务应该失败")
    };
    assert!(!error.contains("sensitive-message") && !error.contains("SECRET-BODY"));
    let snapshot = load(data, OWNER).unwrap();
    assert_eq!(snapshot.revision, 1);
    assert_eq!(snapshot.entries.len(), 2);
    assert_eq!(snapshot.entries["view"], "画布");
    assert_eq!(snapshot.entries["index"], "original");
}

#[test]
fn migration_copies_a_closed_database_without_modifying_global_preferences() {
    let source = tempdir().unwrap();
    let moved = tempdir().unwrap();
    let configuration = source.path().join("configuration");
    fs::create_dir(&configuration).unwrap();
    let preferences = configuration.join("preferences.json");
    fs::write(&preferences, b"ordinary preferences").unwrap();
    let mut changes = change("history", "运行记录");
    changes.insert("script/123".into(), Some("旧版\n新版".into()));
    save(source.path(), OWNER, 0, changes).unwrap();
    assert_eq!(fs::read(&preferences).unwrap(), b"ordinary preferences");
    let target = moved.path().join("configuration");
    crate::storage_location::copy_verified(&configuration, &target).unwrap();
    assert!(crate::storage_location::same_data(&configuration, &target).unwrap());
    let snapshot = load(moved.path(), OWNER).unwrap();
    assert_eq!(snapshot.revision, 1);
    assert_eq!(snapshot.entries["script/123"], "旧版\n新版");
    assert_eq!(snapshot.entries["history"], "运行记录");
    save(moved.path(), OWNER, 1, change("view", "moved")).unwrap();
    assert_eq!(load(source.path(), OWNER).unwrap().revision, 1);
}

#[test]
fn refuses_unknown_schema_and_never_recreates_a_missing_data_root() {
    let dir = tempdir().unwrap();
    let absent = dir.path().join("missing");
    assert!(load(&absent, OWNER).is_err());
    assert!(!absent.exists());
    let db = open(dir.path(), OWNER).unwrap();
    db.execute_batch("PRAGMA user_version=2;").unwrap();
    assert!(load(dir.path(), OWNER).is_err());
    assert!(save(dir.path(), OWNER, 0, change("index", "1")).is_err());
    assert_eq!(
        db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap(),
        2
    );
}
