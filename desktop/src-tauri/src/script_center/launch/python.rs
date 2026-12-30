//! Python 安装管理器把 PATH 指向启动器。只读取当前用户安装目录中的本地映射。
use super::{Interpreter, Language, local_absolute};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, GetDriveTypeW,
};

fn plain(path: &Path) -> Option<fs::Metadata> {
    let meta = path.symlink_metadata().ok()?;
    (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0).then_some(meta)
}

fn local_bin(bin: &Path) -> bool {
    const DRIVE_FIXED: u32 = 3;
    if !local_absolute(bin) || bin.components().any(|c| c == Component::ParentDir) {
        return false;
    }
    let dirs = bin.ancestors().collect::<Vec<_>>();
    let root = dirs.last().unwrap();
    let wide = root
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    // 从盘符逐层检查，不能通过映射盘或目录联接读取远端文件。
    (unsafe { GetDriveTypeW(wide.as_ptr()) } == DRIVE_FIXED)
        && dirs
            .iter()
            .rev()
            .all(|dir| plain(dir).is_some_and(|meta| meta.is_dir()))
}

fn path_key(path: &str) -> String {
    path.replace('/', "\\").to_ascii_lowercase()
}

fn target(bin: &Path, name: &str) -> Option<String> {
    const LIMIT: u64 = 4096;
    let alias = plain(&bin.join(format!("{name}.exe")))?;
    let sidecar = bin.join(format!("{name}.exe.__target__"));
    let map = fs::File::options()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(sidecar)
        .ok()?;
    let meta = map.metadata().ok()?;
    if !alias.is_file()
        || alias.len() == 0
        || !meta.is_file()
        || meta.len() > LIMIT
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return None;
    }
    let mut text = String::new();
    map.take(LIMIT + 1).read_to_string(&mut text).ok()?;
    let raw = text.trim();
    let version = Path::new(raw).parent()?.file_name()?.to_str()?;
    let tag = version.strip_prefix("pythoncore-")?;
    if text.len() > LIMIT as usize
        || !tag.as_bytes().first()?.is_ascii_digit()
        || tag.ends_with('.')
        || !tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    {
        return None;
    }
    // 只拼接固定的目录和文件名，侧文件里的绝对路径本身从不用于访问文件。
    let dir = bin.parent()?.join(version);
    let exe = dir.join("python.exe");
    if path_key(exe.to_str()?) != path_key(raw) || !plain(&dir)?.is_dir() {
        return None;
    }
    let file = plain(&exe)?;
    (file.is_file() && file.len() > 0).then(|| exe.to_string_lossy().into_owned())
}

pub(super) fn resolve(mut list: Vec<Interpreter>, local: &Path) -> Vec<Interpreter> {
    let bin = local.join("Python").join("bin");
    if !local_bin(&bin) {
        return list;
    }
    for name in ["python", "python3"] {
        let Some(path) = target(&bin, name) else {
            continue;
        };
        let alias = path_key(&bin.join(format!("{name}.exe")).to_string_lossy());
        let mut replaced = false;
        for item in list
            .iter_mut()
            .filter(|item| item.language == Language::Python && path_key(&item.path) == alias)
        {
            item.path.clone_from(&path);
            replaced = true;
        }
        if !replaced {
            // 只有 WindowsApps 别名在 PATH 时，将本机安装追加在 PATH 候选之后。
            list.push(Interpreter {
                language: Language::Python,
                path,
                name: name.into(),
            });
        }
    }
    let mut seen = HashSet::new();
    list.retain(|item| item.language != Language::Python || seen.insert(path_key(&item.path)));
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::script_center::launch::{Request, discover, in_directories, prepare};

    #[test]
    fn resolves_launchers_in_path_order_without_changing_explicit_choices() {
        let temp = tempfile::tempdir().unwrap();
        let local = temp.path().join("本地 用户");
        let install = local.join("Python");
        let bin = install.join("bin");
        let core = install.join("pythoncore-3.15-64");
        let venv = temp.path().join("Scripts");
        let exe = core.join("python.exe");
        let alias = bin.join("python.exe");
        for dir in [&bin, &core, &venv] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("python.exe"), b"placeholder").unwrap();
        }
        fs::write(bin.join("python3.exe"), b"placeholder").unwrap();
        for name in ["python", "python3"] {
            fs::write(
                bin.join(format!("{name}.exe.__target__")),
                format!("{}\r\n", exe.display()),
            )
            .unwrap();
        }
        for (dirs, expected) in [
            (
                vec![venv.clone(), bin.clone(), core.clone()],
                vec![venv.join("python.exe"), exe.clone()],
            ),
            (
                vec![bin.clone(), venv.clone()],
                vec![exe.clone(), venv.join("python.exe")],
            ),
            (
                vec![
                    local.join("Python/bin"),
                    venv.clone(),
                    bin.clone(),
                    local.join("Python/pythoncore-3.15-64"),
                ],
                vec![exe.clone(), venv.join("python.exe")],
            ),
            (
                vec![venv.clone()],
                vec![venv.join("python.exe"), exe.clone()],
            ),
            (vec![local.join("Microsoft/WindowsApps")], vec![exe.clone()]),
        ] {
            let found = resolve(in_directories(dirs), &local);
            assert_eq!(
                found
                    .iter()
                    .map(|item| Path::new(&item.path))
                    .collect::<Vec<_>>(),
                expected
            );
        }
        // 手填启动器仍按原路径构造命令。以上占位文件均不应被执行。
        let request = Request {
            language: Language::Python,
            interpreter: alias.to_str().unwrap().into(),
            file_name: None,
            source: "pass".into(),
            args: vec![],
            cwd: None,
            stdin: None,
            timeout_ms: None,
        };
        let launch = prepare(&request).unwrap();
        assert_eq!(launch.command.as_std().get_program(), alias.as_os_str());
    }

    #[test]
    fn ignores_invalid_or_out_of_scope_targets_and_keeps_the_launcher() {
        let temp = tempfile::tempdir().unwrap();
        let local = temp.path().join("Local");
        let bin = local.join("Python/bin");
        let outside = temp.path().join("pythoncore-3.15-64");
        let core = local.join("Python/pythoncore-3.15-64");
        let exe = core.join("python.exe");
        let alias = bin.join("python.exe");
        let sidecar = bin.join("python.exe.__target__");
        for dir in [&bin, &core, &outside] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("python.exe"), b"placeholder").unwrap();
        }
        let fallback = || {
            let list = resolve(in_directories(vec![bin.clone()]), &local);
            assert_eq!(list.len(), 1);
            assert_eq!(Path::new(&list[0].path), alias);
            assert!(resolve(vec![], &local).is_empty());
        };
        fallback();
        for invalid in [
            String::new(),
            r"\\localhost\Python\pythoncore-3.15-64\python.exe".into(),
            r"..\pythoncore-3.15-64\python.exe".into(),
            outside.join("python.exe").to_string_lossy().into_owned(),
            bin.join(r"..\pythoncore-3.15-64\python.exe")
                .to_string_lossy()
                .into_owned(),
            format!("{}{}", exe.display(), " ".repeat(4096)),
        ] {
            fs::write(&sidecar, invalid).unwrap();
            fallback();
        }
        fs::write(&sidecar, exe.to_str().unwrap()).unwrap();
        fs::write(&exe, b"").unwrap();
        fallback();
        fs::remove_file(&exe).unwrap();
        fallback();
    }

    #[test]
    fn installed_python_is_visible_when_the_local_manager_is_available() {
        let Some(local) = std::env::var_os("LOCALAPPDATA") else {
            return;
        };
        let bin = Path::new(&local).join("Python").join("bin");
        if !local_bin(&bin) {
            return;
        }
        let Some(path) = target(&bin, "python") else {
            return;
        };
        let list = discover();
        assert_eq!(
            list.iter()
                .filter(|item| path_key(&item.path) == path_key(&path))
                .count(),
            1
        );
        assert!(
            !list
                .iter()
                .any(|item| Path::new(&item.path) == bin.join("python.exe"))
        );
        eprintln!(
            "已发现本机 Python 安装目录 {}",
            Path::new(&path)
                .parent()
                .unwrap()
                .file_name()
                .unwrap()
                .to_string_lossy()
        );
    }
}
