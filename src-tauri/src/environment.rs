use crate::{
    config::{self, Proxy},
    process::{self, AppError, Result},
};
use reqwest::{blocking::Client, redirect::Policy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

const DEVICE_CODE_TIMEOUT: Duration = Duration::from_secs(30);
const DEVICE_AUTH_TIMEOUT: Duration = Duration::from_secs(900);

#[derive(Serialize)]
pub struct Tool {
    name: &'static str,
    path: Option<String>,
    version: Option<String>,
    error: Option<String>,
}
#[derive(Serialize)]
pub struct Auth {
    account: Option<String>,
    identity: Option<CommitIdentity>,
    error: Option<String>,
}

#[derive(Serialize)]
struct CommitIdentity {
    name: String,
    email: Option<String>,
}

#[derive(Deserialize)]
struct GitHubUser {
    login: String,
    id: Option<u64>,
    name: Option<String>,
    email: Option<String>,
}

impl GitHubUser {
    fn into_auth(self) -> Result<Auth> {
        let login = self.login;
        if login.is_empty()
            || login.len() > 39
            || !login
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(AppError::new("auth", "无法解析登录账号"));
        }

        let name = self
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty() && !name.chars().any(char::is_control))
            .unwrap_or(&login)
            .to_owned();
        let email = self
            .email
            .as_deref()
            .map(str::trim)
            .filter(|email| {
                email.contains('@') && !email.chars().any(|c| c.is_whitespace() || c.is_control())
            })
            .map(str::to_owned)
            .or_else(|| {
                self.id
                    .filter(|id| *id > 0)
                    .map(|id| format!("{id}+{login}@users.noreply.github.com"))
            });
        Ok(Auth {
            account: Some(login),
            identity: Some(CommitIdentity { name, email }),
            error: None,
        })
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub job: String,
    pub stage: &'static str,
    pub received: u64,
    pub total: Option<u64>,
    pub detail: String,
}

pub fn detect(tools: &Path, cwd: &Path) -> Vec<Tool> {
    ["git", "gh", "node", "npm", "WebView2"]
        .into_iter()
        .map(|name| {
            if name == "WebView2" {
                return match tauri::webview_version() {
                    Ok(version) => Tool {
                        name,
                        path: None,
                        version: Some(version),
                        error: None,
                    },
                    Err(error) => Tool {
                        name,
                        path: None,
                        version: None,
                        error: Some(error.to_string()),
                    },
                };
            }
            let found = if name == "npm" {
                npm_cli(tools)
            } else {
                process::executable(name, tools)
            };
            match found {
                Ok(path) => {
                    let args = if name == "npm" {
                        process::executable("node", tools).map(|node| {
                            let mut command = process::command(&node, cwd);
                            command.arg(&path).arg("--version");
                            command
                        })
                    } else {
                        let mut command = process::command(&path, cwd);
                        command.arg("--version");
                        Ok(command)
                    };
                    let version = args.and_then(|mut command| process::output(&mut command, name));
                    match version {
                        Ok(result) => Tool {
                            name,
                            path: Some(config::display(&path)),
                            version: process::text(result.stdout)
                                .lines()
                                .next()
                                .map(str::to_owned),
                            error: None,
                        },
                        Err(error) => Tool {
                            name,
                            path: Some(config::display(&path)),
                            version: None,
                            error: Some(error.message),
                        },
                    }
                }
                Err(error) => Tool {
                    name,
                    path: None,
                    version: None,
                    error: Some(error.message),
                },
            }
        })
        .collect()
}

pub fn npm_cli(tools: &Path) -> Result<PathBuf> {
    let node = process::executable("node", tools)?;
    let search = std::env::var_os("PATH").unwrap_or_default();
    let npm_path = std::iter::once(node.parent().unwrap().to_path_buf())
        .chain(std::env::split_paths(&search).filter(|p| p.is_absolute()))
        .map(|path| path.join("node_modules/npm/bin/npm-cli.js"))
        .find(|p| p.is_file());
    npm_path.ok_or_else(|| {
        AppError::new(
            "missingTool",
            "未找到 npm。请安装带有 npm 的官方 Node.js 发行包",
        )
    })
}

fn gh_command(tools: &Path, cwd: &Path, proxy: Option<&Proxy>) -> Result<std::process::Command> {
    let mut cmd = process::command(&process::executable("gh", tools)?, cwd);
    if let Some(proxy) = proxy {
        process::set_proxy(&mut cmd, proxy, "gh")?;
    }
    cmd.env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    Ok(cmd)
}

pub fn gh(tools: &Path, cwd: &Path, proxy: &Proxy, args: &[&str]) -> Result<Output> {
    process::output(
        gh_command(tools, cwd, Some(proxy))?.args(args),
        "GitHub CLI",
    )
}

pub fn auth(tools: &Path, cwd: &Path, proxy: &Proxy) -> Auth {
    let result = gh(
        tools,
        cwd,
        proxy,
        &[
            "api",
            "--hostname",
            "github.com",
            "user",
            "--jq",
            "{login, id, name, email}",
        ],
    )
    .and_then(|output| {
        serde_json::from_slice::<GitHubUser>(&output.stdout)
            .map_err(|_| AppError::new("auth", "无法解析登录账号"))?
            .into_auth()
    });
    result.unwrap_or_else(|error| Auth {
        account: None,
        identity: None,
        error: Some(error.message),
    })
}

fn gh_hosts_file() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("GH_CONFIG_DIR") {
        return Some(PathBuf::from(path).join("hosts.yml"));
    }
    if let Some(path) = std::env::var_os("XDG_CONFIG_HOME") {
        return Some(PathBuf::from(path).join("gh/hosts.yml"));
    }
    std::env::var_os("APPDATA").map(|path| PathBuf::from(path).join("GitHub CLI/hosts.yml"))
}

fn plaintext_credential() -> bool {
    let Some(path) = gh_hosts_file() else {
        return false;
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return false;
    };
    let Ok(value) = serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&raw) else {
        return false;
    };
    let Some(host) = value.get("github.com") else {
        return false;
    };
    let Some(login) = host.get("user").and_then(serde_yaml_ng::Value::as_str) else {
        return false;
    };
    host.get("oauth_token").is_some()
        || host
            .get("users")
            .and_then(|v| v.get(login))
            .and_then(|v| v.get("oauth_token"))
            .is_some()
}

#[derive(Debug, PartialEq, Eq)]
struct DeviceCode<'a> {
    value: &'a str,
    copied: bool,
}

fn device_code(line: &str) -> Option<DeviceCode<'_>> {
    let line = line.trim();
    let line = line.strip_prefix("! ").unwrap_or(line);
    let (value, copied) = if let Some(code) = line.strip_prefix("First copy your one-time code:") {
        (code.trim(), false)
    } else {
        let code = line
            .strip_prefix("One-time code (")?
            .strip_suffix(") copied to clipboard")?;
        (code, true)
    };
    let bytes = value.as_bytes();
    (bytes.len() == 9
        && bytes[4] == b'-'
        && bytes[..4]
            .iter()
            .chain(&bytes[5..])
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
    .then_some(DeviceCode { value, copied })
}

fn device_auth_error(line: &str) -> Option<AppError> {
    let line = line.to_ascii_lowercase();
    let message = if line.contains("proxy authentication required") || line.contains("proxyconnect")
    {
        "GitHub CLI 无法通过当前代理连接 GitHub。请检查代理地址和认证要求。"
    } else if line.contains("no such host") || line.contains("could not resolve") {
        "GitHub CLI 无法解析 GitHub 域名。请检查 DNS 和应用的代理设置。"
    } else if line.contains("x509:") || line.contains("tls handshake") {
        "GitHub CLI 与 GitHub 的 TLS 连接失败。请检查 HTTPS 代理和系统证书。"
    } else if line.contains("i/o timeout") || line.contains("deadline exceeded") {
        "GitHub CLI 的网络请求超时。请检查 github.com 的连通性和应用的代理设置。"
    } else if line.contains("connectex:") || line.contains("connection refused") {
        "GitHub CLI 无法建立网络连接。请检查 github.com 的连通性和应用的代理设置。"
    } else {
        return None;
    };
    Some(AppError::new("network", message))
}

pub fn login(
    tools: &Path,
    cwd: &Path,
    proxy: &Proxy,
    send: impl Fn(Progress),
    cancel: &AtomicBool,
) -> Result<Auth> {
    if plaintext_credential() {
        return Err(AppError::new(
            "auth",
            "GitHub CLI 的当前账号使用文件存储凭据。请先在设置中退出该账号",
        ));
    }
    for variable in ["GH_TOKEN", "GITHUB_TOKEN"] {
        if std::env::var_os(variable).is_some() {
            return Err(AppError::new(
                "auth",
                "GitHub CLI 正通过进程环境认证。请从未设置 GitHub Token 的会话重新启动应用后登录",
            ));
        }
    }
    require_keyring()?;
    let (reader, writer) = os_pipe::pipe()?;
    let mut child = gh_command(tools, cwd, Some(proxy))?
        .args([
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--web",
            "--skip-ssh-key",
        ])
        .env_remove("GH_FORCE_TTY")
        .env_remove("CLICOLOR_FORCE")
        .stdout(Stdio::from(writer.try_clone()?))
        .stderr(Stdio::from(writer))
        .spawn()?;
    let (tx, rx) = mpsc::channel();
    let _reader = std::thread::spawn(move || {
        for line in BufReader::new(reader)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let start = Instant::now();
    let mut code_received = false;
    let mut network_error = None;
    let status = loop {
        let elapsed = start.elapsed();
        let stop = if cancel.load(Ordering::Relaxed) {
            Some(AppError::new("cancelled", "设备授权已取消"))
        } else if !code_received && elapsed >= DEVICE_CODE_TIMEOUT {
            Some(AppError::new(
                "network",
                "30 秒内未收到 GitHub 设备码。请检查 GitHub CLI 能否访问 github.com，以及 BlogManager 的网络与代理设置。",
            ))
        } else if elapsed >= DEVICE_AUTH_TIMEOUT {
            Some(AppError::new(
                "auth",
                "等待浏览器授权超时，请重新获取设备码",
            ))
        } else {
            None
        };
        if let Some(error) = stop {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if error.code == "cancelled" {
                error
            } else {
                network_error.unwrap_or(error)
            });
        }
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(line) => {
                if let Some(code) = device_code(&line).filter(|_| !code_received) {
                    code_received = true;
                    send(Progress {
                        job: "auth".into(),
                        stage: if code.copied {
                            "deviceCopied"
                        } else {
                            "device"
                        },
                        received: 0,
                        total: None,
                        detail: code.value.into(),
                    });
                } else if let Some(error) = device_auth_error(&line) {
                    network_error = Some(error);
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                std::thread::sleep(Duration::from_millis(150))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
    };
    if plaintext_credential() {
        logout(tools, cwd)?;
        return Err(AppError::new(
            "auth",
            "Windows 凭据存储不可用，已清除 GitHub CLI 的文件凭据",
        ));
    }
    if !status.success() {
        if let Some(error) = network_error {
            return Err(error);
        }
        return Err(AppError::new(
            "auth",
            if code_received {
                "GitHub 设备授权未完成。请检查浏览器中的授权结果和应用的网络设置，再重试。"
            } else {
                "GitHub CLI 未能获取设备码。请检查网络与代理设置，以及 GitHub CLI 版本。"
            },
        ));
    }
    Ok(auth(tools, cwd, proxy))
}

pub fn logout(tools: &Path, cwd: &Path) -> Result<()> {
    let account = process::output(
        gh_command(tools, cwd, None)?.args([
            "auth",
            "status",
            "--active",
            "--hostname",
            "github.com",
            "--json",
            "hosts",
            "--jq",
            ".hosts[\"github.com\"][] | select(.active) | .login",
        ]),
        "GitHub CLI",
    )
    .ok()
    .map(|output| process::text(output.stdout))
    .filter(|value| {
        !value.is_empty()
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    });
    let mut command = gh_command(tools, cwd, None)?;
    command.args(["auth", "logout", "--hostname", "github.com"]);
    if let Some(account) = account {
        command.args(["--user", &account]);
    }
    process::output(&mut command, "GitHub CLI")?;
    Ok(())
}

fn require_keyring() -> Result<()> {
    use windows_sys::Win32::Security::Credentials::*;
    let mut label: Vec<u16> = format!("BlogManager:credential-check:{}", std::process::id())
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut probe = [0u8];
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: label.as_mut_ptr(),
        CredentialBlobSize: 1,
        CredentialBlob: probe.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..CREDENTIALW::default()
    };
    let saved = unsafe { CredWriteW(&credential, 0) } != 0;
    if !saved {
        return Err(AppError::new(
            "auth",
            "Windows 凭据存储不可用，无法开始设备授权",
        ));
    }
    if unsafe { CredDeleteW(label.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
        return Err(AppError::new("auth", "Windows 凭据存储无法清理会话记录"));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Release {
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    digest: Option<String>,
}
#[derive(Deserialize)]
struct NodeRelease {
    version: String,
    lts: serde_json::Value,
    files: Vec<String>,
}

fn official_url(url: &url::Url) -> bool {
    matches!(
        url.host_str(),
        Some(
            "github.com"
                | "api.github.com"
                | "release-assets.githubusercontent.com"
                | "objects.githubusercontent.com"
                | "nodejs.org"
        )
    ) && url.scheme() == "https"
}
fn client(proxy: &Proxy, timeout: Duration, redirect: Policy) -> Result<Client> {
    let builder = Client::builder()
        .no_proxy()
        .user_agent("BlogManager/1.0")
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .redirect(redirect);
    let builder = if let Some(endpoint) = process::proxy_url(proxy, "download")? {
        builder.proxy(reqwest::Proxy::all(&endpoint).map_err(network_error)?)
    } else {
        builder
    };
    builder.build().map_err(network_error)
}
fn network_error(error: reqwest::Error) -> AppError {
    AppError::new(
        "network",
        format!(
            "下载或网络请求失败：{}",
            process::redact(&error.without_url().to_string())
        ),
    )
}

pub fn node_range(requirement: &str) -> Result<node_semver::Range> {
    requirement
        .parse()
        .map_err(|_| AppError::input(format!("无法解析 Node.js 版本范围 {requirement:?}")))
}

fn archive(client: &Client, name: &str, requirement: Option<&str>) -> Result<(String, String)> {
    let arm64 = std::env::consts::ARCH == "aarch64";
    if name == "node" {
        let arch = if arm64 { "win-arm64" } else { "win-x64" };
        let requirement = node_range(requirement.unwrap_or(">=20"))?;
        let releases: Vec<NodeRelease> = client
            .get("https://nodejs.org/dist/index.json")
            .send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.json())
            .map_err(network_error)?;
        let release = releases
            .into_iter()
            .filter(|r| r.lts.is_string())
            .find(|r| {
                r.version
                    .trim_start_matches('v')
                    .parse::<node_semver::Version>()
                    .is_ok_and(|version| requirement.satisfies(&version))
                    && r.files.iter().any(|f| f == &format!("{arch}-zip"))
            })
            .ok_or_else(|| AppError::new("download", "没有找到兼容的官方 Node.js LTS 发行包"))?;
        let base = format!("https://nodejs.org/dist/{}", release.version);
        let file = format!("node-{}-{arch}.zip", release.version);
        let hashes = client
            .get(format!("{base}/SHASUMS256.txt"))
            .send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.text())
            .map_err(network_error)?;
        let digest = hashes
            .lines()
            .find_map(|line| {
                let mut parts = line.split_whitespace();
                let sum = parts.next()?;
                (parts.next()? == file).then_some(sum)
            })
            .ok_or_else(|| AppError::new("download", "官方 Node.js 校验列表缺少目标压缩包"))?;
        return Ok((format!("{base}/{file}"), digest.into()));
    }
    let (repo, prefix, suffix) = match name {
        "git" => (
            "git-for-windows/git",
            "MinGit-",
            if arm64 { "-arm64.zip" } else { "-64-bit.zip" },
        ),
        "gh" => (
            "cli/cli",
            "gh_",
            if arm64 {
                "_windows_arm64.zip"
            } else {
                "_windows_amd64.zip"
            },
        ),
        _ => return Err(AppError::input("未知工具")),
    };
    let response = client
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .send()
        .map_err(network_error)?;
    if matches!(response.status().as_u16(), 403 | 429) {
        // School networks can exhaust the shared anonymous GitHub API quota.
        // These fallback asset digests are copied from the official Releases API.
        let (tag, file, sha256) = match (name, arm64) {
            ("git", false) => (
                "v2.56.1.windows.2",
                "MinGit-2.56.1.2-64-bit.zip",
                "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28",
            ),
            ("git", true) => (
                "v2.56.1.windows.2",
                "MinGit-2.56.1.2-arm64.zip",
                "84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf",
            ),
            ("gh", false) => (
                "v2.106.1",
                "gh_2.106.1_windows_amd64.zip",
                "13a7ffb0aee8d0a172a6749916dd6d7b6b5013d4c3b08ef0533c6be769f61425",
            ),
            ("gh", true) => (
                "v2.106.1",
                "gh_2.106.1_windows_arm64.zip",
                "b52787c41fe94a0b38b33c703e24214fc74b05181f9f64d3c628e720e6867396",
            ),
            _ => unreachable!(),
        };
        return Ok((
            format!("https://github.com/{repo}/releases/download/{tag}/{file}"),
            sha256.into(),
        ));
    }
    let release: Release = response
        .error_for_status()
        .and_then(|r| r.json())
        .map_err(network_error)?;
    let asset = release
        .assets
        .into_iter()
        .find(|asset| {
            asset.name.starts_with(prefix)
                && asset.name.ends_with(suffix)
                && !asset.name.contains("busybox")
        })
        .ok_or_else(|| AppError::new("download", "官方发布缺少 Windows ZIP 安装包"))?;
    let digest = asset
        .digest
        .as_deref()
        .and_then(|v| v.strip_prefix("sha256:"))
        .ok_or_else(|| AppError::new("download", "官方发布未提供 SHA-256"))?;
    Ok((asset.browser_download_url, digest.into()))
}

pub fn install(
    tools: &Path,
    name: &str,
    proxy: &Proxy,
    requirement: Option<&str>,
    send: impl Fn(Progress),
    cancel: &AtomicBool,
) -> Result<()> {
    let progress = |stage, received, total, detail: &str| {
        send(Progress {
            job: name.into(),
            stage,
            received,
            total,
            detail: detail.into(),
        })
    };
    let ensure_active = || {
        if cancel.load(Ordering::Relaxed) {
            Err(AppError::new("cancelled", "下载已取消"))
        } else {
            Ok(())
        }
    };
    progress("resolve", 0, None, "正在查询官方发行包");
    let client = client(
        proxy,
        Duration::from_secs(300),
        Policy::custom(|attempt| {
            if attempt.previous().len() < 8 && official_url(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("unexpected download redirect")
            }
        }),
    )?;
    let (source, checksum) = archive(&client, name, requirement)?;
    let url = url::Url::parse(&source).map_err(|_| AppError::input("发行包地址无效"))?;
    if !official_url(&url) {
        return Err(AppError::input("发行包地址超出官方来源"));
    }
    ensure_active()?;
    fs::create_dir_all(tools)?;
    let work = tempfile::tempdir_in(tools)?;
    let file = work.path().join("tool.zip");
    let mut out = fs::File::create(&file)?;
    let mut remote = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(network_error)?;
    let total = remote.content_length();
    let mut n = 0u64;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut last_progress = Instant::now();
    progress("download", n, total, "下载中");
    loop {
        ensure_active()?;
        let read = remote.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        n += read as u64;
        if n > 240_000_000 {
            return Err(AppError::new("download", "发行包超过大小限制"));
        }
        out.write_all(&buffer[..read])?;
        digest.update(&buffer[..read]);
        if last_progress.elapsed() > Duration::from_millis(200) {
            progress("download", n, total, "下载中");
            last_progress = Instant::now();
        }
    }
    drop(out);
    if !checksum.eq_ignore_ascii_case(&format!("{:x}", digest.finalize())) {
        return Err(AppError::new("checksum", "SHA-256 校验失败，未安装"));
    }
    progress("extract", n, total, "校验通过，正在解压");
    let folder = work.path().join("extract");
    fs::create_dir(&folder)?;
    let mut zip = zip::ZipArchive::new(fs::File::open(&file)?).map_err(zip_error)?;
    let mut size = 0u64;
    for i in 0..zip.len() {
        ensure_active()?;
        let mut entry = zip.by_index(i).map_err(zip_error)?;
        let path = entry
            .enclosed_name()
            .ok_or_else(|| AppError::input("ZIP 路径越界"))?;
        let relative = path
            .to_str()
            .ok_or_else(|| AppError::input("ZIP 路径不是 UTF-8"))?;
        let target = config::confined(&folder.canonicalize()?, relative)?;
        if entry.is_symlink() {
            return Err(AppError::input("ZIP 内包含符号链接"));
        }
        size = size.saturating_add(entry.size());
        if size > 850_000_000 {
            return Err(AppError::new("download", "解压内容超过大小限制"));
        }
        if entry.is_dir() {
            fs::create_dir_all(target)?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            std::io::copy(&mut entry, &mut fs::File::create(target)?)?;
        }
    }
    let expected = match name {
        "git" => "cmd/git.exe",
        "gh" => "bin/gh.exe",
        "node" => "node.exe",
        _ => unreachable!(),
    };
    let source = if folder.join(expected).is_file() {
        folder
    } else {
        fs::read_dir(folder)?
            .filter_map(std::result::Result::ok)
            .find(|entry| entry.path().join(expected).is_file())
            .ok_or_else(|| AppError::new("download", format!("官方压缩包中找不到 {expected}")))?
            .path()
    };
    ensure_active()?;
    let destination = tools.join(name);
    if destination.exists() {
        return Err(AppError::new(
            "toolExists",
            "私有工具目录已存在。已保留现有文件",
        ));
    }
    fs::rename(source, destination)?;
    progress("done", n, total, "安装完成");
    Ok(())
}
fn zip_error(error: zip::result::ZipError) -> AppError {
    AppError::new("archive", error.to_string())
}

pub fn diagnostics(tools: &Path, cwd: &Path, proxy: &Proxy) -> serde_json::Value {
    use serde_json::json;
    let report = |value: Result<()>| match value {
        Ok(()) => json!({"ok": true}),
        Err(error) => json!({"ok": false, "detail": error.message}),
    };
    // Check the response from the requested host without following its redirects.
    let http = client(proxy, Duration::from_secs(12), Policy::none());
    let probe = |url| match &http {
        Ok(client) => report(
            client
                .get(url)
                .send()
                .and_then(|response| response.error_for_status())
                .map(|_| ())
                .map_err(network_error),
        ),
        Err(error) => json!({ "ok": false, "detail": error.message }),
    };
    std::thread::scope(|scope| {
        let git = scope.spawn(|| {
            process::git(
                tools,
                cwd,
                ["ls-remote", "https://github.com/git/git.git", "HEAD"],
                Some(proxy),
            )
            .map(|_| ())
        });
        let gh = scope.spawn(|| {
            let result = gh(
                tools,
                cwd,
                proxy,
                &["api", "rate_limit", "--jq", ".rate.limit"],
            );
            match result {
                Err(error)
                    if error
                        .message
                        .contains("To get started with GitHub CLI, please run:") =>
                {
                    json!({ "ok": true, "detail": "工具可用，尚未登录" })
                }
                result => report(result.map(|_| ())),
            }
        });
        let download = scope.spawn(|| probe("https://api.github.com/"));
        let google = scope.spawn(|| probe("https://www.google.com/"));
        let github = scope.spawn(|| probe("https://github.com/"));
        json!({
            "git": report(git.join().unwrap()),
            "gh": gh.join().unwrap(),
            "download": download.join().unwrap(),
            "google": google.join().unwrap(),
            "github": github.join().unwrap(),
        })
    })
}

pub fn github_slug(remote: &str) -> Option<String> {
    let rest = remote
        .strip_prefix("https://github.com/")
        .or_else(|| remote.strip_prefix("git@github.com:"))
        .or_else(|| remote.strip_prefix("ssh://git@github.com/"))?;
    let repo = rest.trim_end_matches('/').trim_end_matches(".git");
    let parts: Vec<_> = repo.split('/').collect();
    (parts.len() == 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
        }))
    .then(|| repo.to_owned())
}

#[cfg(test)]
mod tests {
    use super::{device_auth_error, device_code, DeviceCode, GitHubUser};

    #[test]
    fn suggests_commit_identity_from_public_profile_or_github_defaults() {
        let profile =
            r#"{"login":"sample","id":42,"name":" 示例姓名 ","email":"public@example.invalid"}"#;
        let auth = serde_json::from_str::<GitHubUser>(profile)
            .unwrap()
            .into_auth()
            .unwrap();
        assert_eq!(auth.account.as_deref(), Some("sample"));
        let identity = auth.identity.unwrap();
        assert_eq!(identity.name, "示例姓名");
        assert_eq!(identity.email.as_deref(), Some("public@example.invalid"));

        let profile = r#"{"login":"sample","id":42,"name":null,"email":null}"#;
        let auth = serde_json::from_str::<GitHubUser>(profile)
            .unwrap()
            .into_auth()
            .unwrap();
        let identity = auth.identity.unwrap();
        assert_eq!(identity.name, "sample");
        assert_eq!(
            identity.email.as_deref(),
            Some("42+sample@users.noreply.github.com")
        );
    }

    #[test]
    fn reads_the_device_code_from_gh_without_forwarding_other_output() {
        assert_eq!(
            device_code("! First copy your one-time code: ABCD-1234\r"),
            Some(DeviceCode {
                value: "ABCD-1234",
                copied: false
            })
        );
        assert_eq!(
            device_code("! One-time code (ABCD-1234) copied to clipboard\r"),
            Some(DeviceCode {
                value: "ABCD-1234",
                copied: true
            })
        );
        assert_eq!(
            device_code("! One-time code (ABCD-1234) copied somewhere"),
            None
        );
        assert_eq!(device_code("unexpected output: ABCD-1234"), None);
        assert_eq!(
            device_code("! First copy your one-time code: aBCD-1234"),
            None
        );
        assert_eq!(
            device_code("! First copy your one-time code: ABCD-1234 extra"),
            None
        );
    }

    #[test]
    fn summarizes_login_errors_without_exposing_cli_output() {
        let error = device_auth_error(
            "Post \"https://example.invalid/?value=private\": proxyconnect tcp: connection refused",
        )
        .unwrap();
        assert_eq!(error.code, "network");
        assert!(error.message.contains("代理"));
        assert!(!error.message.contains("private"));
        assert!(device_auth_error("Authentication complete.").is_none());
    }
}
