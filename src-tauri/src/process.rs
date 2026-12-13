use crate::config::{display, Proxy, ProxyMode};
use serde::Serialize;
use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Output, Stdio},
    sync::{Mutex, MutexGuard},
};

pub type Result<T> = std::result::Result<T, AppError>;

#[derive(Debug, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    pub fn input(message: impl Into<String>) -> Self {
        Self::new("input", message)
    }
}
impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        Self::new("io", redact(&e.to_string()))
    }
}
impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        Self::new("json", e.to_string())
    }
}

pub fn lock<T>(value: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    value
        .lock()
        .map_err(|_| AppError::new("state", "应用状态不可用，请重新启动"))
}

pub fn redact(input: &str) -> String {
    input
        .lines()
        .map(|line| {
            let lower = line.to_ascii_lowercase();
            if [
                "authorization:",
                "password=",
                "oauth_token:",
                "gho_",
                "ghp_",
                "ghu_",
                "ghs_",
                "ghr_",
                "github_pat_",
                "bearer ",
                "access_token",
                "_authtoken",
                "api_key",
                "proxy-authorization:",
                "basic ",
                "set-cookie:",
            ]
            .iter()
            .any(|secret| lower.contains(secret))
                || (line.contains("://") && line.contains('@'))
            {
                "[已隐藏可能包含凭据的输出]"
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn executable(name: &str, tools: &Path) -> Result<PathBuf> {
    let search = std::env::var_os("PATH").unwrap_or_default();
    // Ignore relative PATH entries and Git/Node discovered in the chosen repository.
    let leaf = format!("{name}.exe");
    let system = std::env::split_paths(&search)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(&leaf))
        .find(|path| path.is_file());
    let private = match name {
        "git" => tools.join("git/cmd/git.exe"),
        "gh" => tools.join("gh/bin/gh.exe"),
        "node" => tools.join("node/node.exe"),
        _ => tools.join(&leaf),
    };
    system
        .or_else(|| private.is_file().then_some(private))
        .ok_or_else(|| AppError::new("missingTool", format!("未找到 {name}，可在设置中安装")))
}

pub fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

#[cfg(windows)]
pub struct ProcessTree(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for ProcessTree {}

#[cfg(windows)]
impl ProcessTree {
    pub fn assign(child: &Child) -> Result<Self> {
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
impl Drop for ProcessTree {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

pub fn proxy_url(proxy: &Proxy, network: &str) -> Result<Option<String>> {
    match proxy.mode {
        ProxyMode::Direct => Ok(None),
        ProxyMode::System => {
            for key in [
                "HTTPS_PROXY",
                "https_proxy",
                "ALL_PROXY",
                "all_proxy",
                "HTTP_PROXY",
                "http_proxy",
            ] {
                if let Ok(value) = std::env::var(key) {
                    if !value.is_empty() {
                        return Ok(Some(value));
                    }
                }
            }
            #[cfg(windows)]
            {
                use winreg::{enums::HKEY_CURRENT_USER, RegKey};
                let key = RegKey::predef(HKEY_CURRENT_USER)
                    .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
                if let Ok(key) = key {
                    if key.get_value::<u32, _>("ProxyEnable").unwrap_or_default() != 0 {
                        let value = key
                            .get_value::<String, _>("ProxyServer")
                            .unwrap_or_default();
                        let item = if value.contains('=') {
                            value
                                .split(';')
                                .find_map(|v| v.strip_prefix("https="))
                                .or_else(|| value.split(';').find_map(|v| v.strip_prefix("http=")))
                                .unwrap_or("")
                        } else {
                            &value
                        };
                        if !item.is_empty() {
                            return Ok(Some(if item.contains("://") {
                                item.into()
                            } else {
                                format!("http://{item}")
                            }));
                        }
                    }
                }
            }
            Ok(None)
        }
        ProxyMode::Http | ProxyMode::Socks5 => {
            let host = proxy.host.trim();
            let valid_host = host.parse::<std::net::IpAddr>().is_ok()
                || !host.is_empty()
                    && host
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || ".-".contains(c));
            if !valid_host || proxy.port == 0 {
                return Err(AppError::input("请输入有效的代理主机和端口"));
            }
            if matches!(proxy.mode, ProxyMode::Socks5) && matches!(network, "gh" | "npm") {
                return Err(AppError::new(
                    "proxy",
                    format!("{network} 使用 HTTP 代理，请选择直连或 HTTP"),
                ));
            }
            let scheme = if matches!(proxy.mode, ProxyMode::Socks5) {
                "socks5h"
            } else {
                "http"
            };
            let authority = if host.contains(':') {
                format!("[{host}]")
            } else {
                host.into()
            };
            Ok(Some(format!("{scheme}://{authority}:{}", proxy.port)))
        }
    }
}

pub fn set_proxy(command: &mut Command, proxy: &Proxy, name: &str) -> Result<Option<String>> {
    let endpoint = proxy_url(proxy, name)?;
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "npm_config_proxy",
        "npm_config_https_proxy",
        "npm_config_noproxy",
        "GIT_SSL_NO_VERIFY",
    ] {
        command.env_remove(key);
    }
    if let Some(url) = &endpoint {
        command.env("HTTPS_PROXY", url).env("HTTP_PROXY", url);
    }
    let exclusions = if matches!(proxy.mode, ProxyMode::System) {
        std::env::var("NO_PROXY")
            .or_else(|_| std::env::var("no_proxy"))
            .unwrap_or_else(|_| "localhost,127.0.0.1".into())
    } else {
        "localhost,127.0.0.1".into()
    };
    command.env("NO_PROXY", exclusions);
    // npm accepts proxy overrides separately from the standard HTTP environment.
    if name == "npm" {
        let url = endpoint.as_deref().unwrap_or("");
        command
            .env("npm_config_proxy", url)
            .env("npm_config_https_proxy", url);
    }
    Ok(endpoint)
}

pub fn command(path: &Path, cwd: &Path) -> Command {
    let mut command = Command::new(path);
    hidden(&mut command).current_dir(cwd).stdin(Stdio::null());
    for key in [
        "GH_DEBUG",
        "GIT_TRACE",
        "GIT_TRACE_PACKET",
        "GIT_TRACE_CURL",
        "GIT_CURL_VERBOSE",
        "GIT_TRACE2",
        "GIT_TRACE2_EVENT",
        "GIT_TRACE2_PERF",
    ] {
        command.env_remove(key);
    }
    command
}

pub fn git_command(tools: &Path, root: &Path, proxy: Option<&Proxy>) -> Result<Command> {
    let mut command = command(&executable("git", tools)?, root);
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("LC_ALL", "C.UTF-8");
    for key in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_PARAMETERS",
        "GIT_EXTERNAL_DIFF",
        "GIT_OPTIONAL_LOCKS",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_CONFIG_ENVIRONMENT",
    ] {
        command.env_remove(key);
    }
    command.args([
        "-c",
        "core.quotepath=false",
        "-c",
        "color.ui=false",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.longpaths=true",
    ]);
    if let Some(proxy) = proxy {
        let endpoint = set_proxy(&mut command, proxy, "git")?;
        command
            .arg("-c")
            .arg(format!("http.proxy={}", endpoint.as_deref().unwrap_or("")));
        command.args(["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=25"]);
        if let Ok(gh) = executable("gh", tools) {
            let path = display(&gh).replace('\\', "/").replace('\'', "'\\''");
            command
                .args(["-c", "credential.https://github.com.helper=", "-c"])
                .arg(format!(
                    "credential.https://github.com.helper=!'{}' auth git-credential",
                    path
                ));
        }
        command.env("GH_PROMPT_DISABLED", "1");
    }
    Ok(command)
}

pub fn output(command: &mut Command, label: &str) -> Result<Output> {
    let output = command.output()?;
    if output.status.success() {
        return Ok(output);
    }
    Err(failure(
        label,
        output.status,
        &output.stderr,
        &output.stdout,
    ))
}

pub fn failure(label: &str, status: ExitStatus, stderr: &[u8], stdout: &[u8]) -> AppError {
    let text = redact(&format!(
        "{}\n{}",
        String::from_utf8_lossy(stderr),
        String::from_utf8_lossy(stdout)
    ));
    let code = if text.contains("Could not resolve")
        || text.contains("Failed to connect")
        || text.contains("timed out")
    {
        "network"
    } else if text.contains("Authentication failed")
        || text.contains("terminal prompts disabled")
        || text.contains("HTTP 401")
    {
        "auth"
    } else {
        "process"
    };
    let excerpt = text.trim().chars().take(2600).collect::<String>();
    AppError::new(
        code,
        if excerpt.is_empty() {
            format!("{label} 失败（{status}）")
        } else {
            format!("{label} 失败\n{excerpt}")
        },
    )
}

pub fn git<I, S>(tools: &Path, root: &Path, args: I, proxy: Option<&Proxy>) -> Result<Vec<u8>>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = git_command(tools, root, proxy)?;
    Ok(output(command.args(args), "Git")?.stdout)
}

pub fn text(result: Vec<u8>) -> String {
    String::from_utf8_lossy(&result).trim_end().to_owned()
}

pub fn prepend_path(directory: &Path) -> Result<OsString> {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    std::env::join_paths(
        std::iter::once(directory.to_path_buf()).chain(std::env::split_paths(&inherited)),
    )
    .map_err(|e| AppError::input(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_redaction_covers_credential_formats() {
        let safe = redact("build step\nAuthorization: token secret\nhttps://token@example.test/a\ngithub_pat_private\nerror");
        assert!(safe.contains("build step") && safe.ends_with("error"));
        assert!(!safe.contains("secret") && !safe.contains("token@") && !safe.contains("private"));
    }
}
