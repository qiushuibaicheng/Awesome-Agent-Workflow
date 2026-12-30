//! 解释器发现只读文件信息。运行时固定脚本路径和解释器参数，不把用户输入展开为命令。
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tempfile::TempDir;
use tokio::process::Command;

#[cfg(windows)]
mod python;

const SOURCE_LIMIT: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Python,
    Node,
    Powershell,
    Batch,
    Shell,
}

impl Language {
    fn snapshot_name(self, original: Option<&str>) -> &str {
        let extension = original
            .and_then(|s| Path::new(s).extension())
            .and_then(|ext| ext.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let fallback = match self {
            Self::Python => "script.py",
            Self::Node if extension == "mjs" => "script.mjs",
            Self::Node if extension == "cjs" => "script.cjs",
            Self::Node => "script.js",
            Self::Powershell => "script.ps1",
            Self::Batch if extension == "bat" => "script.bat",
            Self::Batch => "script.cmd",
            Self::Shell if extension == "bash" => "script.bash",
            Self::Shell => "script.sh",
        };
        // 有些脚本按自身文件名生成报告。只保留语言匹配的单一文件名，绝不接受原路径。
        if let Some(name) = original
            && !extension.is_empty()
            && fallback.strip_prefix("script.") == Some(extension.as_str())
            && safe_leaf(name)
        {
            return name;
        }
        fallback
    }
}

fn safe_leaf(name: &str) -> bool {
    if name.is_empty()
        || name.trim() != name
        || name.len() > 255
        || name.encode_utf16().count() > 96
        || name
            .chars()
            .any(|ch| ch.is_control() || r#"\/:*?"<>|"#.contains(ch))
    {
        return false;
    }
    // 排除 Windows 保留设备名，包括带扩展名、空格和上标编号的变体。
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    !stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(suffix, "¹" | "²" | "³")
                || (suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_digit())
        })
}

#[cfg(test)]
#[test]
fn keeps_only_valid_script_names_for_the_expected_language() {
    for (language, name) in [
        (Language::Node, "日常 核对.mjs"),
        (Language::Node, "启动.cjs"),
        (Language::Python, "报表.生成.py"),
        (Language::Powershell, "测试.PS1"),
        (Language::Batch, "构建 & 检查.cmd"),
        (Language::Shell, "检查.bash"),
    ] {
        assert_eq!(language.snapshot_name(Some(name)), name);
    }
    for input in [
        r"..\abc.py",
        "/x.py",
        "a/b.py",
        "NUL.py",
        "com¹.py",
        "COM1 .x.py",
        "LPT3.py",
        "wrong.js",
        "file:stream.py",
        "x\n.py",
        "x\0.py",
        "  .py",
        "a?.py",
        r##""x".py"##,
    ] {
        assert_eq!(
            Language::Python.snapshot_name(Some(input)),
            "script.py",
            "{input:?}"
        );
    }
    assert_eq!(Language::Node.snapshot_name(Some("../x.mjs")), "script.mjs");
}

#[derive(Serialize)]
pub struct Interpreter {
    pub language: Language,
    pub path: String,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub language: Language,
    pub interpreter: String,
    pub file_name: Option<String>,
    pub source: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub stdin: Option<String>,
    pub timeout_ms: Option<u64>,
}

fn local_absolute(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        // 同时拒绝 UNC、设备路径和混用正反斜杠的网络路径。
        path.is_absolute()
            && matches!(path.components().next(),
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    }
    #[cfg(unix)]
    {
        path.is_absolute()
    }
}

fn check_executable(path: &Path) -> Result<(), &'static str> {
    if !local_absolute(path) {
        return Err("解释器需要本机绝对路径");
    }
    let metadata = fs::metadata(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "解释器文件不存在，请检查路径或重新选择",
        std::io::ErrorKind::PermissionDenied => "没有权限访问解释器，请检查文件权限",
        _ => "无法读取解释器，请检查路径和文件权限",
    })?;
    if !metadata.is_file() {
        return Err("解释器应指向可执行文件，不能选择目录");
    }
    if metadata.len() == 0 {
        return Err("解释器文件为空，请选择实际安装的解释器");
    }
    #[cfg(windows)]
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err("Windows 解释器应指向 .exe 文件");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err("解释器没有执行权限");
        }
    }
    Ok(())
}

pub fn discover() -> Vec<Interpreter> {
    let mut dirs = env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
    #[cfg(windows)]
    if let Some(root) = env::var_os("SystemRoot") {
        let system = PathBuf::from(root).join("System32");
        dirs.push(system.join("WindowsPowerShell/v1.0"));
        dirs.push(system);
    }
    #[cfg(windows)]
    {
        // Git for Windows 的默认安装只把 Git\cmd 加入 PATH，bash.exe 位于同级 bin。
        let bash_dirs = dirs
            .iter()
            .filter_map(|dir| {
                let root = dir.parent()?;
                (dir.file_name()?.eq_ignore_ascii_case("cmd")
                    && root.file_name()?.eq_ignore_ascii_case("Git"))
                .then(|| root.join("bin"))
            })
            .collect::<Vec<_>>();
        dirs.extend(bash_dirs);
    }
    #[cfg(unix)]
    dirs.extend(["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from));
    let interpreters = in_directories(dirs);
    #[cfg(windows)]
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        return python::resolve(interpreters, Path::new(&local));
    }
    interpreters
}

pub(super) fn in_directories(dirs: Vec<PathBuf>) -> Vec<Interpreter> {
    use Language::*;
    let names = [
        ("python", Python),
        ("python3", Python),
        ("node", Node),
        ("pwsh", Powershell),
        #[cfg(windows)]
        ("powershell", Powershell),
        #[cfg(windows)]
        ("cmd", Batch),
        ("bash", Shell),
        ("sh", Shell),
        #[cfg(unix)]
        ("zsh", Shell),
    ];
    let mut list = Vec::new();
    let mut seen = HashSet::new();
    for dir in dirs {
        if !local_absolute(&dir) {
            continue;
        }
        #[cfg(windows)]
        if dir
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("WindowsApps"))
        {
            // 不自动探测网络目录、应用商店跳转别名。
            continue;
        }
        let key = dir.to_string_lossy();
        if !seen.insert(if cfg!(windows) {
            key.to_lowercase()
        } else {
            key.into_owned()
        }) {
            continue;
        }
        for (name, language) in names {
            #[cfg(windows)]
            if language == Shell
                && dir
                    .file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("System32"))
            {
                // WSL 的 bash 不能直接接收 Windows 快照路径。
                continue;
            }
            let path = dir.join(format!("{name}{}", env::consts::EXE_SUFFIX));
            if check_executable(&path).is_ok() {
                if let Some(path) = path.to_str() {
                    list.push(Interpreter {
                        language,
                        path: path.into(),
                        name: name.into(),
                    });
                }
            }
        }
    }
    list
}

pub struct Launch {
    pub command: Command,
    pub timeout: Duration,
    // 保持临时目录存活到进程回收完成。用户的工作目录从不归这里清理。
    pub snapshot: TempDir,
}

pub fn prepare(request: &Request) -> Result<Launch, String> {
    let timeout_ms = request.timeout_ms.unwrap_or(60_000);
    if !(100..=1_800_000).contains(&timeout_ms) {
        return Err("运行超时必须在 100 毫秒到 30 分钟之间".into());
    }
    if request
        .source
        .trim_start_matches('\u{feff}')
        .trim()
        .is_empty()
        || request.source.contains('\0')
        || request.source.len() > SOURCE_LIMIT
    {
        return Err("脚本不能为空，不能含空字符，最大为 256 KiB".into());
    }
    if request
        .stdin
        .as_ref()
        .is_some_and(|s| s.len() > SOURCE_LIMIT)
    {
        return Err("标准输入最多 256 KiB".into());
    }
    if request.args.len() > 256
        || request.args.iter().any(|v| v.contains('\0'))
        || request.args.iter().map(String::len).sum::<usize>() > 128 * 1024
    {
        return Err("运行参数过长、过多或含空字符".into());
    }
    let program = Path::new(&request.interpreter);
    check_executable(program)?;
    let cwd = request.cwd.as_ref().map(Path::new);
    if cwd.is_some_and(|dir| !local_absolute(dir) || !dir.is_dir()) {
        return Err("工作目录不存在，请指定本机目录的绝对路径".into());
    }
    let mut builder = tempfile::Builder::new();
    builder.prefix("aaw-script-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let snapshot = builder
        .tempdir()
        .map_err(|e| format!("创建脚本快照失败：{e}"))?;
    let path = snapshot
        .path()
        .join(request.language.snapshot_name(request.file_name.as_deref()));
    write_snapshot(&path, request).map_err(|e| format!("写入脚本快照失败：{e}"))?;
    // Windows 接受正斜杠路径，但 cmd.exe 会把程序名末尾的 /cmd.exe 当作 /c 开关。
    #[cfg(windows)]
    let mut command = Command::new(request.interpreter.replace('/', "\\"));
    #[cfg(not(windows))]
    let mut command = Command::new(program);
    command
        .current_dir(cwd.unwrap_or(snapshot.path()))
        .stdin(if request.stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(unix)]
    command.process_group(0);

    match request.language {
        Language::Python => {
            command
                .env("PYTHONIOENCODING", "utf-8")
                .arg("-u")
                .arg(&path)
                .args(&request.args);
        }
        Language::Node | Language::Shell => {
            command.arg(&path).args(&request.args);
        }
        Language::Powershell => {
            command
                .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-File"])
                .arg(&path)
                .args(&request.args);
        }
        Language::Batch => {
            #[cfg(windows)]
            batch_args(&mut command, program, &path, &request.args)?;
            #[cfg(not(windows))]
            return Err("批处理仅支持 Windows".into());
        }
    }
    #[cfg(windows)]
    if request.language != Language::Batch {
        // CreateProcess 的上限包含程序名、分隔空格和结尾空字符。
        // 先按未转义的 UTF-16 长度拒绝一定放不下的情况，实际引用由标准库处理。
        use std::os::windows::ffi::OsStrExt;
        let raw = command.as_std();
        let min_units = raw.get_program().encode_wide().count()
            + 1
            + raw
                .get_args()
                .map(|arg| 1 + arg.encode_wide().count())
                .sum::<usize>();
        if min_units > 32767 {
            return Err("命令行过长，请缩短参数，或改用标准输入或文件传递大段内容".into());
        }
    }
    Ok(Launch {
        command,
        timeout: Duration::from_millis(timeout_ms),
        snapshot,
    })
}

fn write_snapshot(path: &Path, request: &Request) -> std::io::Result<()> {
    let mut file = fs::File::create_new(path)?;
    // Windows PowerShell 5.1 将无标记源码按系统代码页解码。
    if cfg!(windows)
        && request.language == Language::Powershell
        && !request.source.starts_with('\u{feff}')
    {
        file.write_all(b"\xef\xbb\xbf")?;
    }
    // CMD 和 Bash 把 UTF-8 BOM 视为首条命令的一部分，可能跳过首行仍以 0 退出。
    let source = if matches!(request.language, Language::Shell | Language::Batch) {
        request
            .source
            .strip_prefix('\u{feff}')
            .unwrap_or(&request.source)
    } else {
        &request.source
    };
    file.write_all(source.as_bytes())
}

#[cfg(windows)]
fn batch_args(
    command: &mut Command,
    program: &Path,
    path: &Path,
    args: &[String],
) -> Result<(), String> {
    if !program
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe"))
    {
        return Err("批处理需要使用 cmd.exe".into());
    }
    let file = path.to_str().ok_or("无法表示脚本快照路径")?;
    // cmd 的 /c 此后是一整段命令，必须拒绝可能触发二次展开的输入。
    if args.iter().any(|arg| {
        arg.chars()
            .any(|c| c.is_control() || matches!(c, '"' | '%' | '!' | '&' | '|' | '<' | '>' | '^'))
    }) {
        return Err("批处理参数含 cmd 特殊字符，请改用标准输入".into());
    }
    // 临时目录可能含 &、! 或 %PATH% 等合法字面字符。只在子进程中把路径
    // 展开一次，置于双引号内，关闭延迟展开，也不使用会二次展开的 CALL。
    const SNAPSHOT: &str = "%AAW_SCRIPT_SNAPSHOT%";
    command.env("AAW_SCRIPT_SNAPSHOT", file);
    // 仅切换本次子进程的私有控制台。避免从用户工作目录查找 chcp。
    let mut tail = crate::acp_process::cmd_script_tail(SNAPSHOT, args);
    tail.insert_str(1, r#""%SystemRoot%\System32\chcp.com" 65001>nul && "#);
    // cmd.exe 只接收 8191 个字符，过长时不能冒险把截断后的参数交给脚本。
    let switches = ["/d", "/v:off", "/s", "/c"];
    use std::os::windows::ffi::OsStrExt;
    let prefix = program.as_os_str().encode_wide().count() + switches.join(" ").len() + 4;
    let extra = file.encode_utf16().count().saturating_sub(SNAPSHOT.len());
    if prefix + tail.encode_utf16().count() + extra > 8191 {
        return Err("批处理命令行超过 8191 个字符，请缩短参数或使用标准输入".into());
    }
    command.args(switches).raw_arg(tail);
    Ok(())
}

#[cfg(all(test, windows))]
#[tokio::test]
async fn cmd_preserves_literal_characters_in_the_snapshot_path() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("测试 & 资料! %PATH% ^(组)");
    fs::create_dir(&dir).unwrap();
    let file = dir.join("script.cmd");
    fs::write(&file, "@echo off\r\necho %~1\r\nexit /b 7\r\n").unwrap();
    let cmd = PathBuf::from(env::var_os("SystemRoot").unwrap())
        .join("System32")
        .join("cmd.exe");
    let mut command = Command::new(&cmd);
    command
        .current_dir(root.path())
        .stdin(Stdio::null())
        .creation_flags(0x0800_0000);
    batch_args(&mut command, &cmd, &file, &["带空格 参数".into()]).unwrap();
    let output = command.output().await.unwrap();
    assert_eq!(output.status.code(), Some(7), "{output:?}");
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        "带空格 参数"
    );
    assert!(output.stderr.is_empty());
}
