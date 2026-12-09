use crate::{
    config::{self, Profile, Proxy},
    environment,
    process::{self, AppError, Result},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs,
    io::{BufRead, BufReader},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub script: String,
    pub requirement: String,
    pub node_version: Option<String>,
    pub missing: Option<String>,
    pub dependencies_installed: bool,
    pub dependencies_current: bool,
    pub install_command: String,
    pub preview_command: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub root: Option<PathBuf>,
    pub run_id: u64,
    pub operation: Option<&'static str>,
    pub phase: &'static str,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub detail: Option<String>,
    log_count: u64,
    logs: VecDeque<String>,
}

pub struct Preview {
    snapshot: Arc<Mutex<Snapshot>>,
    cancel: Arc<AtomicBool>,
}
impl Default for Preview {
    fn default() -> Self {
        Self {
            snapshot: Arc::new(Mutex::new(Snapshot {
                root: None,
                run_id: 0,
                operation: None,
                phase: "idle",
                url: None,
                port: None,
                detail: None,
                log_count: 0,
                logs: VecDeque::new(),
            })),
            cancel: Arc::default(),
        }
    }
}

#[derive(Clone)]
pub struct Project {
    root: PathBuf,
    script: String,
    requirement: String,
    tool: Option<(PathBuf, PathBuf, String)>,
    stamp: PathBuf,
    fingerprint: Option<String>,
    has_dependencies: bool,
}

fn candidate(
    node: PathBuf,
    root: &Path,
    range: &node_semver::Range,
) -> Result<(PathBuf, PathBuf, String)> {
    let mut cmd = process::command(&node, root);
    let version = process::text(process::output(cmd.arg("--version"), "Node.js")?.stdout);
    let semver = version
        .trim_start_matches('v')
        .parse::<node_semver::Version>()
        .map_err(|_| AppError::new("node", "Node.js 版本输出无效"))?;
    if !range.satisfies(&semver) {
        return Err(AppError::new(
            "node",
            format!("Node.js {version} 不满足要求 {range}"),
        ));
    }
    let npm = node
        .parent()
        .unwrap()
        .join("node_modules/npm/bin/npm-cli.js");
    if !npm.is_file() {
        return Err(AppError::new("npm", "Node.js 目录不含官方 npm"));
    }
    Ok((node, npm, version))
}

impl Project {
    pub fn load(
        root: &Path,
        tools: &Path,
        app_data: &Path,
        profile: &Profile,
    ) -> Result<(Self, Info)> {
        let package = config::confined(root, "package.json")?;
        let lockfile = config::confined(root, "package-lock.json")?;
        if !package.is_file() || !lockfile.is_file() {
            return Err(AppError::input(
                "预览要求仓库包含 package.json 和 package-lock.json",
            ));
        }
        if profile.preview_script.is_empty()
            || !profile
                .preview_script
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || ":_-".contains(c))
        {
            return Err(AppError::input("预览脚本名无效"));
        }
        let raw = fs::read(&package)?;
        let body: serde_json::Value = serde_json::from_slice(&raw)?;
        if !body["scripts"][&profile.preview_script].is_string() {
            return Err(AppError::input(format!(
                "package.json 中没有 {} 脚本",
                profile.preview_script
            )));
        }
        let requirement = profile
            .node_requirement
            .as_deref()
            .or_else(|| body["engines"]["node"].as_str())
            .unwrap_or(">=20")
            .to_owned();
        let range = environment::node_range(&requirement)?;
        let use_node = process::executable("node", tools)
            .and_then(|node| candidate(node, root, &range))
            .or_else(|system_error| {
                let portable = tools.join("node/node.exe");
                if portable.is_file() {
                    candidate(portable, root, &range)
                } else {
                    Err(system_error)
                }
            });
        let (tool, missing) = match use_node {
            Ok(value) => (Some(value), None),
            Err(error) => (None, Some(error.message)),
        };
        fs::create_dir_all(app_data.join("preview"))?;
        let stamp = app_data
            .join("preview")
            .join(format!("{:x}.txt", Sha256::digest(config::display(root))));
        let mut hash = Sha256::new();
        hash.update(raw);
        let lock = fs::read(lockfile)?;
        let locked: serde_json::Value = serde_json::from_slice(&lock)?;
        let has_dependencies = locked["packages"]
            .as_object()
            .is_none_or(|packages| packages.keys().any(|path| !path.is_empty()));
        hash.update(lock);
        let fingerprint = tool.as_ref().map(|(_, _, version)| {
            hash.update(version);
            format!("{:x}", hash.finalize())
        });
        let installed = if has_dependencies {
            dependencies_present(root)
        } else {
            stamp.is_file()
        };
        let fresh = installed && stamp_matches(&stamp, fingerprint.as_deref());
        let info = Info {
            script: profile.preview_script.clone(),
            requirement: requirement.clone(),
            node_version: tool.as_ref().map(|(_, _, v)| v.clone()),
            missing,
            dependencies_installed: installed,
            dependencies_current: fresh,
            install_command: "npm ci".into(),
            preview_command: format!(
                "npm run {} -- --host 127.0.0.1 --port <端口> --no-open",
                profile.preview_script
            ),
        };
        Ok((
            Self {
                root: root.to_path_buf(),
                script: profile.preview_script.clone(),
                requirement,
                tool,
                stamp,
                fingerprint,
                has_dependencies,
            },
            info,
        ))
    }

    pub fn requirement(&self) -> &str {
        &self.requirement
    }

    fn command(&self, proxy: &Proxy) -> Result<Command> {
        let (node, npm, _) = self
            .tool
            .as_ref()
            .ok_or_else(|| AppError::new("node", "请先准备兼容的 Node.js 和 npm"))?;
        let mut command = process::command(node, &self.root);
        command
            .arg(npm)
            .env("PATH", process::prepend_path(node.parent().unwrap())?)
            .env_remove("NODE_OPTIONS")
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .env_remove("GH_ENTERPRISE_TOKEN")
            .env_remove("GITHUB_ENTERPRISE_TOKEN")
            .env("BROWSER", "none")
            .env("HOST", "127.0.0.1");
        process::set_proxy(&mut command, proxy, "npm")?;
        Ok(command)
    }
}

fn dependencies_current(
    root: &Path,
    stamp: &Path,
    fingerprint: Option<&str>,
    has_dependencies: bool,
) -> bool {
    (!has_dependencies || dependencies_present(root)) && stamp_matches(stamp, fingerprint)
}

fn stamp_matches(stamp: &Path, fingerprint: Option<&str>) -> bool {
    fingerprint
        .is_some_and(|expected| fs::read_to_string(stamp).is_ok_and(|stamp| stamp == expected))
}

fn dependencies_present(root: &Path) -> bool {
    config::confined(root, "node_modules/.package-lock.json").is_ok_and(|path| path.is_file())
}

impl Preview {
    pub fn snapshot(&self) -> Result<Snapshot> {
        Ok(process::lock(&self.snapshot)?.clone())
    }

    pub fn stop(&self) {
        self.cancel.store(true, Ordering::Relaxed);
    }

    pub fn stop_run(&self, root: &Path, run_id: u64) -> Result<()> {
        let state = process::lock(&self.snapshot)?;
        if state.root.as_deref() != Some(root) || state.run_id != run_id {
            return Err(AppError::input("当前预览进程已变更，请刷新状态"));
        }
        self.stop();
        Ok(())
    }

    pub fn busy(&self) -> Result<bool> {
        Ok(matches!(
            process::lock(&self.snapshot)?.phase,
            "starting" | "running" | "installing"
        ))
    }

    pub fn start(&self, project: Project, proxy: &Proxy, install: bool) -> Result<Snapshot> {
        let mut state = process::lock(&self.snapshot)?;
        if matches!(state.phase, "starting" | "running" | "installing") {
            return Err(AppError::new("busy", "请先停止当前预览或依赖安装"));
        }
        let mut command = project.command(proxy)?;
        let port = if install {
            command.arg("ci");
            if project.stamp.exists() {
                fs::remove_file(&project.stamp)?;
            }
            None
        } else {
            if !dependencies_current(
                &project.root,
                &project.stamp,
                project.fingerprint.as_deref(),
                project.has_dependencies,
            ) {
                return Err(AppError::new(
                    "deps",
                    "请先执行 npm ci，确保依赖对应当前锁文件",
                ));
            }
            let port = select_port(3000)?;
            command.args([
                "run",
                &project.script,
                "--",
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--no-open",
            ]);
            Some(port)
        };
        let (reader, writer) = os_pipe::pipe()?;
        let mut child = command
            .stdout(Stdio::from(writer.try_clone()?))
            .stderr(Stdio::from(writer))
            .spawn()?;
        drop(command);
        let job = match Job::assign(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        self.cancel.store(false, Ordering::Relaxed);
        *state = Snapshot {
            root: Some(project.root.clone()),
            run_id: state.run_id + 1,
            operation: Some(if install { "install" } else { "serve" }),
            phase: if install { "installing" } else { "starting" },
            url: port.map(|p| format!("http://127.0.0.1:{p}/")),
            port,
            detail: None,
            log_count: 0,
            logs: VecDeque::new(),
        };
        let latest = state.clone();
        let state = Arc::clone(&self.snapshot);
        let cancel = Arc::clone(&self.cancel);
        std::thread::spawn(move || {
            run_child(child, job, reader, port, project, state, cancel);
        });
        Ok(latest)
    }
}

fn select_port(preferred: u16) -> Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", preferred))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))?;
    Ok(listener.local_addr()?.port())
}

fn run_child(
    mut child: Child,
    job: Job,
    reader: os_pipe::PipeReader,
    port: Option<u16>,
    project: Project,
    snapshot: Arc<Mutex<Snapshot>>,
    cancel: Arc<AtomicBool>,
) {
    let (tx, rx) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(reader)
            .lines()
            .map_while(std::result::Result::ok)
        {
            let safe: String = process::redact(&line).chars().take(1600).collect();
            if tx.send(safe).is_err() {
                break;
            }
        }
    });
    let append = |state: &mut Snapshot, line| {
        if state.logs.len() >= 220 {
            state.logs.pop_front();
        }
        state.logs.push_back(line);
        state.log_count += 1;
    };
    let start = Instant::now();
    let mut ready = false;
    let (final_phase, final_detail) = loop {
        {
            let Ok(mut state) = snapshot.lock() else {
                break ("failed", Some("预览状态不可用".into()));
            };
            for line in rx.try_iter().take(300) {
                append(&mut state, line);
            }
        }
        if cancel.load(Ordering::Relaxed) {
            break ("stopped", None);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() && port.is_none() => {
                break match project
                    .fingerprint
                    .as_deref()
                    .map(|hash| config::atomic_write(&project.stamp, hash.as_bytes()))
                {
                    Some(Ok(())) => ("installed", None),
                    Some(Err(error)) => ("failed", Some(error.message)),
                    None => ("failed", Some("无法记录依赖版本".into())),
                };
            }
            Ok(Some(status)) => {
                break (
                    "failed",
                    Some(format!("进程已退出（{status}），请查看日志")),
                )
            }
            Err(error) => break ("failed", Some(error.to_string())),
            Ok(None) => {}
        }
        if let Some(port) = port.filter(|_| !ready) {
            if start.elapsed() > Duration::from_secs(120) {
                break ("failed", Some("等待开发服务器启动超时，请查看日志".into()));
            }
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            if TcpStream::connect_timeout(&addr, Duration::from_millis(100)).is_ok() {
                ready = true;
                if let Ok(mut state) = snapshot.lock() {
                    state.phase = "running";
                }
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    drop(job);
    let _ = child.kill();
    let _ = child.wait();
    let _ = reader.join();
    if let Ok(mut state) = snapshot.lock() {
        for line in rx.try_iter() {
            append(&mut state, line);
        }
        state.phase = final_phase;
        state.detail = final_detail;
        state.url = None;
    }
}

#[cfg(windows)]
struct Job(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for Job {}

#[cfg(windows)]
impl Job {
    fn assign(child: &Child) -> Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::*;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            let job = Self(handle);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(job.0, child.as_raw_handle().cast()) == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(job)
        }
    }
}
#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_new_port_when_preferred_is_bound() {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy = socket.local_addr().unwrap().port();
        assert_ne!(select_port(busy).unwrap(), busy);
    }
}
