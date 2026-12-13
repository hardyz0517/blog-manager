use crate::{
    config::{self, Proxy},
    environment::Progress,
    git,
    process::{self, AppError, ProcessTree, Result},
};
use std::{
    fs,
    io::{BufRead, BufReader},
    os::windows::fs::MetadataExt,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;

pub const JOB: &str = "clone";

pub fn run(
    tools: &Path,
    remote: &str,
    path: &Path,
    proxy: &Proxy,
    cancel: &AtomicBool,
    emit: impl Fn(Progress) + Sync,
    finish: impl FnOnce() -> Result<()>,
) -> Result<()> {
    emit(progress("connecting", "正在连接仓库…", None));
    git::check_remote(remote)?;
    if !path.is_absolute() {
        return Err(AppError::input("请选择克隆保存位置"));
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::input("无效的目标文件夹名称"))?;
    config::file_component(name)?;
    let parent = path
        .parent()
        .filter(|parent| parent.is_dir())
        .ok_or_else(|| AppError::input("克隆目标的父目录不存在"))?
        .canonicalize()?;
    let target = parent.join(name);
    let had_empty_target = empty_target(&target)?;
    let staging = tempfile::Builder::new()
        .prefix(".blogmanager-clone-")
        .tempdir_in(&parent)?;
    let mut command = process::git_command(tools, staging.path(), Some(proxy))?;
    command.args([
        "clone",
        "--progress",
        "--no-recurse-submodules",
        "--",
        remote,
        "checkout",
    ]);
    if let Err(error) = run_git(command, cancel, &emit).and_then(|()| finish()) {
        staging.close().map_err(|cleanup| {
            AppError::new(
                "io",
                format!("{}\n清理克隆临时目录失败（{cleanup}）", error.message),
            )
        })?;
        return Err(error);
    }
    emit(progress("binding", "正在保存并绑定仓库…", None));
    if empty_target(&target)? != had_empty_target {
        return Err(AppError::new("changed", "克隆目标已变更，请重试"));
    }
    if had_empty_target {
        fs::remove_dir(&target)?;
    }
    if let Err(error) = fs::rename(staging.path().join("checkout"), &target) {
        if had_empty_target {
            let _ = fs::create_dir(&target);
        }
        return Err(error.into());
    }
    Ok(())
}

fn empty_target(target: &Path) -> Result<bool> {
    // Junctions and other reparse points are not ordinary empty directories.
    const REPARSE_POINT: u32 = 0x400;
    match target.symlink_metadata() {
        Ok(metadata)
            if metadata.is_dir()
                && metadata.file_attributes() & REPARSE_POINT == 0
                && target.read_dir()?.next().is_none() =>
        {
            Ok(true)
        }
        // An invalid path or inaccessible directory must not be treated as missing.
        Err(error) if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) => Ok(false),
        Err(error) => Err(error.into()),
        Ok(_) => Err(AppError::input("克隆目标必须为空目录")),
    }
}

pub fn cancelled() -> AppError {
    AppError::new("cancelled", "已取消克隆")
}

fn run_git(
    mut command: Command,
    cancel: &AtomicBool,
    emit: &(impl Fn(Progress) + Sync),
) -> Result<()> {
    if cancel.load(Ordering::Relaxed) {
        return Err(cancelled());
    }
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let tree = match ProcessTree::assign(&child) {
        Ok(tree) => tree,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let stderr = child.stderr.take().expect("Git stderr is piped");
    let (status, diagnostic) = thread::scope(|threads| {
        let output = threads.spawn(|| read_progress(BufReader::new(stderr), emit));
        let status = loop {
            if cancel.load(Ordering::Relaxed) {
                break Err(cancelled());
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(50)),
                Err(error) => break Err(error.into()),
            }
        };
        drop(tree);
        if status.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        (status, output.join().expect("Git progress reader"))
    });
    let status = status?;
    if status.success() {
        Ok(())
    } else {
        Err(process::failure("克隆仓库", status, &diagnostic?, &[]))
    }
}

fn read_progress(mut output: impl BufRead, emit: &impl Fn(Progress)) -> std::io::Result<Vec<u8>> {
    const LIMIT: usize = 4096;
    let mut frame = Vec::new();
    let mut diagnostic = Vec::new();
    let mut last = None;
    loop {
        let chunk = output.fill_buf()?;
        if chunk.is_empty() {
            diagnostic.extend_from_slice(&frame[..frame.len().min(LIMIT - diagnostic.len())]);
            return Ok(diagnostic);
        }
        for &byte in chunk {
            match byte {
                b'\r' | b'\n' => {
                    if let Some(update) = parse_progress(&String::from_utf8_lossy(&frame)) {
                        let key = (update.stage, update.total, update.received);
                        if last != Some(key) {
                            last = Some(key);
                            emit(update);
                        }
                    } else if !frame.is_empty() && diagnostic.len() < LIMIT {
                        diagnostic.extend_from_slice(
                            &frame[..frame.len().min(LIMIT - diagnostic.len() - 1)],
                        );
                        diagnostic.push(b'\n');
                    }
                    frame.clear();
                }
                _ if frame.len() < LIMIT => frame.push(byte),
                _ => {}
            }
        }
        let bytes = chunk.len();
        output.consume(bytes);
    }
}

fn parse_progress(line: &str) -> Option<Progress> {
    let line = line.strip_prefix("remote: ").unwrap_or(line);
    let (phase, value) = line.split_once(':')?;
    let (stage, label) = match phase {
        "Enumerating objects" => ("enumerating", "正在枚举对象"),
        "Counting objects" => ("counting", "正在统计对象"),
        "Compressing objects" => ("compressing", "正在压缩对象"),
        "Receiving objects" => ("receiving", "正在接收对象"),
        "Resolving deltas" => ("resolving", "正在解析差异"),
        "Updating files" | "Checking out files" => ("checkout", "正在检出文件"),
        "Filtering content" => ("filtering", "正在处理文件内容"),
        _ => return None,
    };
    let percent = value
        .split_once('%')
        .and_then(|(number, _)| number.trim().parse::<u64>().ok())
        .filter(|&percent| percent <= 100);
    Some(progress(stage, label, percent))
}

fn progress(stage: &'static str, label: &str, percent: Option<u64>) -> Progress {
    Progress {
        job: JOB.into(),
        stage,
        received: percent.unwrap_or_default(),
        total: percent.map(|_| 100),
        detail: percent.map_or_else(|| label.to_owned(), |value| format!("{label} {value}%")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, sync::Mutex, time::Instant};

    #[test]
    fn reads_git_progress_from_carriage_returns_and_keeps_errors() {
        let events = Mutex::new(Vec::new());
        let diagnostic = read_progress(
            &b"remote: Enumerating objects: 10, done.\r\nReceiving objects: 0% (0/10)\rReceiving objects: 50% (5/10)\rReceiving objects: 50% (5/10)\rResolving deltas: 100% (2/2), done.\nUpdating files: 20% (1/5)\rfatal: connection lost\n"[..],
            &|event| events.lock().unwrap().push((event.stage, event.received, event.total)),
        )
        .unwrap();
        assert_eq!(
            events.into_inner().unwrap(),
            [
                ("enumerating", 0, None),
                ("receiving", 0, Some(100)),
                ("receiving", 50, Some(100)),
                ("resolving", 100, Some(100)),
                ("checkout", 20, Some(100)),
            ]
        );
        assert_eq!(diagnostic, b"fatal: connection lost\n");
    }

    #[test]
    fn cancelling_a_waiting_git_clone_closes_the_connection_and_cleans_staging() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("existing");
        fs::create_dir(&target).unwrap();
        let proxy_server = TcpListener::bind("127.0.0.1:0").unwrap();
        proxy_server.set_nonblocking(true).unwrap();
        let proxy = Proxy {
            mode: config::ProxyMode::Http,
            host: "127.0.0.1".into(),
            port: proxy_server.local_addr().unwrap().port(),
        };
        let cancel = AtomicBool::new(false);
        thread::scope(|threads| {
            let worker = threads.spawn(|| {
                run(
                    dir.path(),
                    "https://clone-test.invalid/example.git",
                    &target,
                    &proxy,
                    &cancel,
                    |_| {},
                    || panic!("a cancelled clone must not be promoted"),
                )
            });
            let deadline = Instant::now() + Duration::from_secs(10);
            let connection = loop {
                match proxy_server.accept() {
                    Ok((connection, _)) => break Some(connection),
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                    Err(error) => panic!("could not accept Git connection: {error}"),
                }
                if Instant::now() >= deadline || worker.is_finished() {
                    break None;
                }
                thread::sleep(Duration::from_millis(20));
            };
            cancel.store(true, Ordering::Relaxed);
            assert_eq!(worker.join().unwrap().unwrap_err().code, "cancelled");
            let mut connection = connection.expect("Git connected to the fixture proxy");
            connection.set_nonblocking(false).unwrap();
            connection
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut data = Vec::new();
            use std::io::Read;
            match connection.read_to_end(&mut data) {
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {}
                Err(error) => panic!("Git connection did not close: {error}"),
            }
        });
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
        assert_eq!(target.read_dir().unwrap().count(), 0);
    }
}
