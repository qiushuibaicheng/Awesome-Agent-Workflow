//! 仅主窗口可提交用户确认的脚本快照。按本机用户身份运行，不提供系统沙箱。
mod launch;
mod output;
pub(crate) mod storage;
#[cfg(test)]
mod tests;

use crate::{command_cancellation::Operation, commands::CliRunResult};
use launch::{Interpreter, Request};
use output::{Capture, Output};
use serde::Serialize;
use std::{
    process::ExitStatus,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use tokio::io::AsyncWriteExt;

#[derive(Serialize)]
pub struct RunResult {
    #[serde(flatten)]
    result: CliRunResult,
    truncated: bool,
}

fn require_main(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err("脚本中心仅允许从主窗口访问".into());
    }
    Ok(())
}

/// 刷新或销毁主窗口时不一定能收到 JS 的退出通知。只停止旧页面已提交的脚本，
/// 包括没有任何输出、无法通过事件通道感知页面消失的任务。
#[derive(Default)]
pub struct ScriptPage(tokio::sync::watch::Sender<()>);

impl ScriptPage {
    pub fn retire(&self) {
        self.0.send_replace(());
    }

    async fn submit(
        &self,
        request: Request,
        flag: &AtomicBool,
        send: impl Fn(Output),
    ) -> RunResult {
        let mut page = self.0.subscribe();
        let origin = page.clone();
        let execution = run(request, flag, |event| {
            if matches!(origin.has_changed(), Ok(false)) {
                send(event);
            }
        });
        tokio::pin!(execution);
        tokio::select! {
            result = &mut execution => result,
            _ = page.changed() => {
                flag.store(true, Ordering::SeqCst);
                // 不直接丢弃运行协程，仍要清理子进程、管道和临时目录。
                execution.await
            }
        }
    }
}

#[tauri::command]
pub async fn script_discover(webview: tauri::Webview) -> Result<Vec<Interpreter>, String> {
    require_main(webview.label())?;
    tauri::async_runtime::spawn_blocking(launch::discover)
        .await
        .map_err(|e| format!("发现本机解释器失败：{e}"))
}

#[tauri::command]
pub async fn script_run(
    webview: tauri::Webview,
    page: tauri::State<'_, ScriptPage>,
    operation_id: String,
    request: Request,
    events: Channel<Output>,
) -> Result<RunResult, String> {
    require_main(webview.label())?;
    let operation = Operation::start(operation_id)?;
    let flag = operation.flag();
    Ok(page
        .submit(request, flag, |output| {
            if events.send(output).is_err() {
                flag.store(true, Ordering::SeqCst);
            }
        })
        .await)
}

async fn run(request: Request, flag: &AtomicBool, send: impl Fn(Output)) -> RunResult {
    let start = Instant::now();
    let may_use_oem = cfg!(windows)
        && matches!(
            request.language,
            launch::Language::Batch | launch::Language::Powershell
        );
    let mut stdout = Capture::new("stdout", may_use_oem);
    let mut stderr = Capture::new("stderr", may_use_oem);
    let result = execute(request, flag, &send, &mut stdout, &mut stderr).await;
    let (stdout, out_cut) = stdout.finish(&send);
    let (mut err, err_cut) = stderr.finish(&send);
    let mut truncated = out_cut || err_cut;
    let (ok, code, failure) = match result {
        Ok(status) => (status.success(), status.code().unwrap_or(-1), None),
        Err((kind, message)) => {
            let room = output::OUTPUT_LIMIT.saturating_sub(message.len() + 1);
            if err.len() > room {
                err.truncate(err.floor_char_boundary(room));
                truncated = true;
            }
            if !err.is_empty() && !err.ends_with('\n') {
                err.push('\n');
            }
            err.push_str(&message);
            (false, -1, Some(kind.to_string()))
        }
    };
    RunResult {
        result: CliRunResult {
            ok,
            code,
            stdout,
            stderr: err,
            failure,
            duration_ms: start.elapsed().as_millis() as u64,
        },
        truncated,
    }
}

type Failure = (&'static str, String);

async fn interrupted(flag: &AtomicBool, timeout: Duration) -> Failure {
    let wait = async {
        while !flag.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    match tokio::time::timeout(timeout, wait).await {
        Ok(()) => ("cancelled", "运行已取消".into()),
        Err(_) => (
            "timeout",
            format!("运行超过 {} 毫秒，已超时", timeout.as_millis()),
        ),
    }
}

async fn execute(
    request: Request,
    flag: &AtomicBool,
    send: &impl Fn(Output),
    stdout: &mut Capture,
    stderr: &mut Capture,
) -> Result<ExitStatus, Failure> {
    if flag.load(Ordering::SeqCst) {
        return Err(("cancelled", "运行已取消".into()));
    }
    let (mut launch, input) = tauri::async_runtime::spawn_blocking(move || {
        let launch = launch::prepare(&request)?;
        Ok::<_, String>((launch, request.stdin))
    })
    .await
    .map_err(|e| ("spawn", e.to_string()))?
    .map_err(|e| ("spawn", e))?;
    if flag.load(Ordering::SeqCst) {
        return Err(("cancelled", "运行已取消".into()));
    }
    let mut child = launch.command.spawn().map_err(|e| {
        #[cfg(windows)]
        if e.raw_os_error() == Some(206) {
            return (
                "spawn",
                "路径或命令行过长，请缩短路径和参数，或改用标准输入".into(),
            );
        }
        ("spawn", format!("启动解释器失败：{e}"))
    })?;
    let pid = child.id();
    #[cfg(windows)]
    let job = pid
        .and_then(crate::acp_process::assign_kill_on_close_job)
        .map(crate::commands::CommandJob);
    let pipe_out = child.stdout.take().expect("已请求标准输出管道");
    let pipe_err = child.stderr.take().expect("已请求标准错误管道");
    let pipe_in = child.stdin.take();
    let writing = async move {
        if let (Some(mut pipe), Some(data)) = (pipe_in, input) {
            // 脚本可以在读取全部输入前自行退出，退出码由实际进程决定。
            let _ = pipe.write_all(data.as_bytes()).await;
        }
    };
    // 输入、输出和等待进程退出必须并发，特别是脚本先大量输出再读标准输入时。
    let (status, incomplete) = {
        let pipes = async {
            tokio::join!(
                stdout.read(pipe_out, send),
                stderr.read(pipe_err, send),
                writing
            );
        };
        tokio::pin!(pipes);
        let stop = interrupted(flag, launch.timeout);
        tokio::pin!(stop);
        let mut drained = false;
        let status = loop {
            tokio::select! {
                result = child.wait() => break result.map_err(|e| ("spawn", format!("等待解释器退出失败：{e}"))),
                error = &mut stop => break Err(error),
                _ = &mut pipes, if !drained => drained = true,
            }
        };
        #[cfg(windows)]
        {
            if status.is_err() && job.is_none() {
                if let Some(pid) = pid {
                    crate::acp_process::send_tree_signal(
                        pid,
                        crate::acp_process::SignalStage::Force,
                    )
                    .await;
                }
            }
            // 根进程先退出时也回收其后代，避免后代持有管道，导致窗口无限等待。
            drop(job);
        }
        #[cfg(unix)]
        if let Some(pid) = pid {
            // 只向本次启动时创建的独立进程组发信号。
            let _ = tokio::process::Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{pid}")])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .await;
        }
        if status.is_err() {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        let incomplete = !drained
            && tokio::time::timeout(Duration::from_millis(500), pipes)
                .await
                .is_err();
        (status, incomplete)
    };
    stdout.truncated |= incomplete;
    stderr.truncated |= incomplete;
    drop(launch.snapshot);
    status
}
