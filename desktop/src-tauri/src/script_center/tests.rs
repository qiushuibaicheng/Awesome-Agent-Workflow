use super::*;
use launch::Language;
use std::{cell::RefCell, env, fs, path::Path, sync::atomic::AtomicBool};

fn fixture(language: Language, source: &str) -> Option<Request> {
    let Some(interpreter) = launch::discover()
        .into_iter()
        .find(|item| item.language == language)
    else {
        eprintln!("本机未发现 {language:?}，跳过可选解释器实测");
        return None;
    };
    Some(Request {
        language,
        interpreter: interpreter.path,
        file_name: None,
        source: source.to_owned(),
        args: vec![],
        cwd: None,
        stdin: None,
        timeout_ms: Some(15_000),
    })
}

async fn once(request: Request) -> RunResult {
    run(request, &AtomicBool::new(false), |_| {}).await
}

#[test]
fn limits_to_main_and_reads_camel_case_options() {
    assert!(require_main("main").is_ok());
    assert!(require_main("tool").is_err());
    assert!(require_main("embedded-browser").is_err());
    let request: Request = serde_json::from_value(serde_json::json!({
        "language":"node", "interpreter":"node", "source":"console.log(1)", "args":[],
        "fileName":"代码.mjs", "timeoutMs":1000, "stdin":"标准输入"
    }))
    .unwrap();
    assert_eq!(request.file_name.as_deref(), Some("代码.mjs"));
    assert_eq!(request.timeout_ms, Some(1000));
    assert!(launch::prepare(&request).is_err());
}

#[test]
fn discovers_only_absolute_distinct_interpreters_without_running_them() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder
        .path()
        .join(format!("node{}", env::consts::EXE_SUFFIX));
    fs::write(&file, b"not a program").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let dirs = vec![".".into(), folder.path().into(), folder.path().into()];
    let found = launch::in_directories(dirs);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].language, Language::Node);
    assert_eq!(Path::new(&found[0].path), file);
}

fn system_script() -> Request {
    #[cfg(windows)]
    let test = fixture(
        Language::Batch,
        "@echo off\r\nif not exist marker.txt exit /b 99\r\necho %~1\r\necho warning 1>&2\r\nexit /b 7\r\n",
    );
    #[cfg(unix)]
    let test = fixture(
        Language::Shell,
        "test -f marker.txt || exit 99\necho \"$1\"\necho warning >&2\nexit 7",
    );
    test.expect("应存在系统命令解释器")
}

#[tokio::test]
async fn rejects_bad_paths_limits_and_pre_cancelled_work() {
    let mut request = system_script();
    request.cwd = Some(".".into());
    assert!(launch::prepare(&request).is_err());
    request.cwd = None;
    request.timeout_ms = Some(0);
    assert!(launch::prepare(&request).is_err());
    request.timeout_ms = Some(1_800_001);
    assert!(launch::prepare(&request).is_err());
    request.timeout_ms = None;
    request.stdin = Some("*".repeat(256 * 1024 + 1));
    assert!(launch::prepare(&request).is_err());
    request.stdin = None;
    request.args = vec!["a\0b".to_string()];
    assert!(launch::prepare(&request).is_err());
    request.args.clear();
    request.source = "*".repeat(256 * 1024 + 1);
    assert!(launch::prepare(&request).is_err());
    let stopped = run(request, &AtomicBool::new(true), |_| {}).await;
    assert_eq!(stopped.result.failure.as_deref(), Some("cancelled"));
    let mut missing = system_script();
    missing.interpreter = "not-on-disk".into();
    assert_eq!(once(missing).await.result.failure.as_deref(), Some("spawn"));
}

#[tokio::test]
async fn separate_status_streams_and_argument_with_spaces() {
    let folder = tempfile::tempdir().unwrap();
    let marker = folder.path().join("marker.txt");
    fs::write(&marker, b"original").unwrap();
    let mut request = system_script();
    request.cwd = Some(folder.path().to_str().unwrap().to_owned());
    request.args.push("one argument".into());
    let result = once(request).await;
    let wire = serde_json::to_value(&result).unwrap();
    assert_eq!(wire["code"], 7, "{wire}");
    assert_eq!(wire["ok"], false);
    assert!(wire["durationMs"].is_number());
    assert!(result.result.failure.is_none());
    assert_eq!(result.result.stdout.trim(), "one argument");
    assert_eq!(result.result.stderr.trim(), "warning");
    assert_eq!(fs::read(&marker).unwrap(), b"original");
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn batch_rejects_secondary_expansion() {
    let mut request = system_script();
    for arg in [
        "%PATH%", "a\"b", "!A!", "a&b", "a|b", "a^b", "a>b", "a<b", "a\rb", "a\nb",
    ] {
        request.args = vec![arg.into()];
        assert!(launch::prepare(&request).is_err(), "{arg:?}");
    }
    request.args = vec!["a".repeat(8192)];
    assert!(launch::prepare(&request).is_err());
}

#[tokio::test]
async fn posix_shell_accepts_snapshot_paths_and_literal_arguments() {
    let Some(mut request) = fixture(Language::Shell, "printf '%s' \"$1\"\n") else {
        return;
    };
    request.args = vec!["参数 带空格 & $HOME".into()];
    let result = once(request).await;
    assert!(result.result.ok, "{}", result.result.stderr);
    assert_eq!(result.result.stdout, "参数 带空格 & $HOME");
}

#[tokio::test]
async fn runs_es_modules_and_commonjs_with_literal_argv_and_stdin() {
    for (ext, source) in [
        ("mjs", "import {readFileSync} from 'node:fs'"),
        ("cjs", "const {readFileSync} = require('node:fs')"),
    ] {
        let program = format!(
            "{source}; console.log(JSON.stringify([process.argv.slice(1),readFileSync(0,'utf8')]));"
        );
        let Some(mut request) = fixture(Language::Node, &program) else {
            return;
        };
        request.file_name = Some(format!("../../不可信名字.{ext}"));
        let arguments = vec!["", "中文 路径", "--version", "a & b", "a'b\"c", "%PATH%"];
        request.args = arguments.iter().map(|arg| arg.to_string()).collect();
        request.stdin = Some("两行\n输入".into());
        let result = once(request).await;
        assert!(result.result.ok, "{}", result.result.stderr);
        let (argv, stdin): (Vec<String>, String) =
            serde_json::from_str(&result.result.stdout).unwrap();
        assert_eq!(argv[1..], arguments);
        assert_eq!(stdin, "两行\n输入");
        assert!(argv[0].ends_with(&format!("script.{ext}")));
        assert!(!Path::new(&argv[0]).exists());
    }
}

#[tokio::test]
async fn reads_bounded_output_while_writing_large_stdin() {
    let Some(mut request) = fixture(
        Language::Node,
        r#"
        const fs=require("node:fs");
        fs.writeSync(1,"x".repeat(350000));
        fs.writeSync(2,"y".repeat(350000));
        if(fs.readFileSync(0).length!==225000) process.exitCode = 5;
    "#,
    ) else {
        return;
    };
    request.file_name = Some("test.cjs".into());
    request.stdin = Some("a".repeat(225000));
    let live = RefCell::new(String::new());
    let result = run(request, &AtomicBool::new(false), |out| {
        if out.stream == "stdout" {
            live.borrow_mut().push_str(&out.text);
        }
    })
    .await;
    assert!(result.result.ok, "退出码 {}", result.result.code);
    assert!(result.truncated);
    assert_eq!(result.result.stdout, "x".repeat(output::OUTPUT_LIMIT));
    assert_eq!(result.result.stderr, "y".repeat(output::OUTPUT_LIMIT));
    assert_eq!(result.result.stdout, *live.borrow());
}

#[tokio::test]
async fn streams_before_exit_and_cancels_the_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let Some(mut request) = fixture(
        Language::Node,
        r#"
        const { spawn } = require("node:child_process");
        spawn(process.execPath,["-e","setTimeout(()=>require('node:fs').writeFileSync('late','x'),900)"], {stdio:"ignore"});
        console.log(__filename);
        setTimeout(()=>process.exit(8),5000);
    "#,
    ) else {
        return;
    };
    request.cwd = Some(dir.path().to_str().unwrap().to_owned());
    request.file_name = Some("test.cjs".into());
    let flag = AtomicBool::new(false);
    let res = run(request, &flag, |event| {
        if event.stream == "stdout" {
            flag.store(true, Ordering::SeqCst);
        }
    })
    .await;
    assert_eq!(
        res.result.failure.as_deref(),
        Some("cancelled"),
        "{}",
        res.result.stderr
    );
    assert!(res.result.stdout.trim().ends_with("test.cjs"));
    assert!(!Path::new(res.result.stdout.trim()).exists());
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(!dir.path().join("late").exists(), "子进程仍在运行");
}

#[tokio::test]
async fn times_out_without_losing_captured_text() {
    let Some(mut request) = fixture(
        Language::Node,
        "console.log('已启动');setTimeout(()=>{},10000)",
    ) else {
        return;
    };
    request.timeout_ms = Some(2000);
    let result = once(request).await;
    assert_eq!(
        result.result.failure.as_deref(),
        Some("timeout"),
        "{}",
        result.result.stderr
    );
    assert_eq!(result.result.stdout.trim(), "已启动");
    assert!(!result.result.ok);
}

#[tokio::test]
async fn python_utf8_output_and_exit_status() {
    let Some(mut request) = fixture(
        Language::Python,
        "import sys\nprint(input())\nprint(sys.argv[1],file=sys.stderr)\nsys.exit(6)",
    ) else {
        return;
    };
    request.stdin = Some("输入完成\n".into());
    request.args = vec!["参数 带空格".into()];
    let result = once(request).await;
    assert_eq!(result.result.code, 6, "{}", result.result.stderr);
    assert_eq!(result.result.stdout.trim(), "输入完成");
    assert_eq!(result.result.stderr.trim(), "参数 带空格");
}

#[cfg(windows)]
#[tokio::test]
async fn windows_powershell_honours_policy_and_preserves_chinese_when_allowed() {
    let Some(mut request) = fixture(
        Language::Powershell,
        r#"
        if ([Console]::OutputEncoding.CodePage -notin 936,65001) {
            [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        }
        Write-Output "你好，AAW！"
        Write-Output $args[0]
        "#,
    ) else {
        return;
    };
    if let Some(legacy) = launch::discover()
        .into_iter()
        .find(|item| item.name == "powershell")
    {
        request.interpreter = legacy.path;
    }
    request.args = vec!["参数 带空格".into()];
    let launch = launch::prepare(&request).unwrap();
    let args = launch.command.as_std().get_args().collect::<Vec<_>>();
    assert_eq!(
        &args[..4],
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-File"]
    );
    assert_eq!(args.len(), 6);
    let result = once(request).await;
    if !result.result.ok && result.result.stderr.contains("PSSecurityException") {
        eprintln!("本机 PowerShell 策略禁止本地脚本，已验证拦截");
        return;
    }
    assert!(result.result.ok, "{}", result.result.stderr);
    assert_eq!(
        result.result.stdout.lines().collect::<Vec<_>>(),
        ["你好，AAW！", "参数 带空格"]
    );
}

#[cfg(windows)]
#[tokio::test]
async fn windows_batch_unicode_parameters() {
    let mut request = system_script();
    request.interpreter = request.interpreter.replace('\\', "/");
    request.source = "@echo off\r\necho 你好\r\necho %~1\r\n".into();
    request.args = vec!["参数 带空格".into()];
    let result = once(request).await;
    assert!(result.result.ok, "{}", result.result.stderr);
    assert_eq!(
        result.result.stdout.lines().collect::<Vec<_>>(),
        ["你好", "参数 带空格"]
    );
}

#[tokio::test]
async fn shell_snapshots_execute_the_first_line_of_utf8_bom_sources() {
    #[cfg(windows)]
    {
        let mut batch = system_script();
        batch.source = "\u{feff}@echo off\r\necho 第一行已关闭回显\r\n".into();
        let result = once(batch).await;
        assert!(result.result.ok && result.result.stderr.is_empty());
        assert_eq!(result.result.stdout.trim(), "第一行已关闭回显");
    }
    let Some(request) = fixture(Language::Shell, "\u{feff}printf first\nprintf second\n") else {
        return;
    };
    let result = once(request).await;
    assert!(result.result.ok && result.result.stderr.is_empty());
    assert_eq!(result.result.stdout, "firstsecond");
}

#[tokio::test]
async fn startup_errors_identify_missing_interpreters_and_directories_without_leaking_paths() {
    let dir = tempfile::tempdir().unwrap();
    let mut request = system_script();
    request.interpreter = dir.path().join("private.exe").to_string_lossy().into();
    let missing = once(request).await;
    assert_eq!(missing.result.failure.as_deref(), Some("spawn"));
    assert!(missing.result.stderr.contains("不存在"));
    assert!(!missing.result.stderr.contains("private"));
    let mut request = system_script();
    request.interpreter = dir.path().to_string_lossy().into();
    assert!(once(request).await.result.stderr.contains("目录"));
}

#[tokio::test]
async fn navigation_stops_silent_scripts_without_cancelling_new_page_runs() {
    let dir = tempfile::tempdir().unwrap();
    let Some(mut old) = fixture(
        Language::Node,
        "require('node:fs').writeFileSync('started', __filename); setTimeout(() => {}, 10000)",
    ) else {
        return;
    };
    old.cwd = Some(dir.path().to_string_lossy().into());
    old.file_name = Some("silent.cjs".into());
    let page = ScriptPage::default();
    let cancel = AtomicBool::new(false);
    let marker = dir.path().join("started");
    let navigate = async {
        while !marker.is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        page.retire();
        let fresh = fixture(Language::Node, "console.log('fresh')").unwrap();
        page.submit(fresh, &AtomicBool::new(false), |_| {}).await
    };
    let (retired, fresh) = tokio::join!(
        page.submit(old, &cancel, |_| {}),
        tokio::time::timeout(Duration::from_secs(8), navigate)
    );
    let fresh = fresh.unwrap();
    assert_eq!(retired.result.failure.as_deref(), Some("cancelled"));
    assert!(!Path::new(&fs::read_to_string(marker).unwrap()).exists());
    assert!(fresh.result.ok);
    assert_eq!(fresh.result.stdout.trim(), "fresh");
}

#[tokio::test]
async fn cleanup_reaps_a_child_that_keeps_output_open_after_normal_parent_exit() {
    let dir = tempfile::tempdir().unwrap();
    let Some(mut request) = fixture(
        Language::Node,
        r#"
        const { spawn } = require("node:child_process");
        const child = spawn(process.execPath, ["-e",
            "console.log('ready'); setTimeout(() => require('node:fs').writeFileSync('late', 'alive'), 900)"
        ], {stdio:["ignore", "pipe", "inherit"]});
        child.stdout.once("data", () => {
          require("node:fs").writeSync(1, __filename);
          process.exit(0);
        });
    "#,
    ) else {
        return;
    };
    request.file_name = Some("parent.cjs".into());
    request.cwd = Some(dir.path().to_string_lossy().into());
    let result = once(request).await;
    assert!(result.result.ok, "{}", result.result.stderr);
    assert!(result.result.stdout.ends_with("parent.cjs"));
    assert!(!Path::new(&result.result.stdout).exists());
    assert!(!result.truncated, "继承管道没有在回收时关闭");
    tokio::time::sleep(Duration::from_millis(1100)).await;
    assert!(!dir.path().join("late").exists());
}

#[tokio::test]
async fn local_source_name_is_preserved_and_relative_outputs_use_the_requested_directory() {
    let dir = tempfile::tempdir().unwrap();
    let Some(mut request) = fixture(
        Language::Node,
        r#"
        const path = require("node:path");
        const output = path.parse(__filename).name + ".txt";
        require("node:fs").writeFileSync(output, "完成");
        console.log(__filename);
        "#,
    ) else {
        return;
    };
    request.file_name = Some("今日 汇总.cjs".into());
    request.cwd = Some(dir.path().to_string_lossy().into());
    let result = once(request).await;
    assert!(result.result.ok, "{}", result.result.stderr);
    let location = Path::new(result.result.stdout.trim());
    assert_eq!(location.file_name().unwrap(), "今日 汇总.cjs");
    assert!(!location.starts_with(dir.path()));
    assert!(!location.exists());
    assert_eq!(
        fs::read_to_string(dir.path().join("今日 汇总.txt")).unwrap(),
        "完成"
    );
}

#[cfg(windows)]
#[test]
fn long_utf16_arguments_fail_before_launch_with_a_useful_suggestion() {
    let Some(mut request) = fixture(Language::Node, "console.log(1)") else {
        return;
    };
    request.args = vec!["a".repeat(33_000)];
    let error = launch::prepare(&request)
        .err()
        .expect("应在启动前拒绝超长命令");
    assert!(error.contains("标准输入"), "{error}");
    request.args = vec!["日".repeat(8_000)];
    assert!(launch::prepare(&request).is_ok());
}
