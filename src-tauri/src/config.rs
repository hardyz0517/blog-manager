use crate::process::{AppError, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub theme: Theme,
    pub proxy: Proxy,
    pub editor: String,
    pub auto_fetch: bool,
    pub repositories: Vec<Repository>,
    pub active: Option<PathBuf>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
    System,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Proxy {
    pub mode: ProxyMode,
    pub host: String,
    pub port: u16,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    #[default]
    System,
    Direct,
    Http,
    Socks5,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub root: PathBuf,
    pub name: String,
    #[serde(default)]
    pub fetched: Option<FetchRecord>,
    #[serde(default)]
    pub published: Option<String>,
    #[serde(default)]
    pub published_at: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(default)]
    pub categories: BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchRecord {
    pub remote: String,
    pub timestamp: String,
    pub tips: BTreeMap<String, String>,
}

#[derive(Clone, Copy, Hash, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Blog,
    Docs,
    Moments,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Blog => "blog",
            Self::Docs => "docs",
            Self::Moments => "moments",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Section {
    pub directory: String,
    pub template: Option<String>,
    pub extension: String,
    pub assets: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Profile {
    pub blog: Section,
    pub docs: Section,
    pub moments: Section,
    pub authors: String,
    pub tags: String,
    pub remote: String,
    pub branch: String,
    pub website: String,
    pub workflow: String,
    pub preview_script: String,
    pub node_requirement: Option<String>,
    pub timezone_offset: i32,
}

impl Default for Section {
    fn default() -> Self {
        Self {
            directory: String::new(),
            template: None,
            extension: "md".into(),
            assets: String::new(),
        }
    }
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            blog: Section {
                directory: "blog".into(),
                template: Some("templates/blog-post.mdx".into()),
                assets: "static/img/blog".into(),
                ..Section::default()
            },
            docs: Section {
                directory: "docs".into(),
                assets: "static/img/docs".into(),
                ..Section::default()
            },
            moments: Section {
                directory: "moments".into(),
                template: Some("moments/_template.md".into()),
                assets: "static/img/moments".into(),
                ..Section::default()
            },
            authors: "blog/authors.yml".into(),
            tags: "blog/tags.yml".into(),
            remote: "origin".into(),
            branch: "main".into(),
            website: String::new(),
            workflow: "deploy.yml".into(),
            preview_script: "start".into(),
            node_requirement: None,
            timezone_offset: 480,
        }
    }
}

impl Profile {
    pub fn load(root: &Path) -> Result<Self> {
        let config = confined(root, "blogmanager.json")?;
        let mut defaults = Self::default();
        if let Ok(path) = confined(root, "docusaurus.config.ts") {
            if let Ok(text) = fs::read_to_string(path) {
                if let Some((_, tail)) = text.split_once("const siteUrl = ") {
                    if let Some(delimiter @ ('\'' | '"')) = tail.chars().next() {
                        if let Some((url, _)) = tail[1..].split_once(delimiter) {
                            if url.starts_with("https://") || url.starts_with("http://") {
                                defaults.website = url.to_owned();
                            }
                        }
                    }
                }
            }
        }
        let profile: Self = if config.exists() {
            let mut merged = serde_json::to_value(defaults)?;
            let local = serde_json::from_slice(&fs::read(config)?)?;
            overlay(&mut merged, local);
            serde_json::from_value(merged)?
        } else {
            defaults
        };
        for section in [&profile.blog, &profile.docs, &profile.moments] {
            if !matches!(section.extension.as_str(), "md" | "mdx") {
                return Err(AppError::input("扩展名必须是 md 或 mdx"));
            }
            confined(root, &section.directory)?;
            confined(root, &section.assets)?;
            if let Some(template) = &section.template {
                confined(root, template)?;
            }
        }
        confined(root, &profile.authors)?;
        confined(root, &profile.tags)?;
        if profile.remote.is_empty()
            || profile.remote.starts_with('-')
            || !profile
                .remote
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
            || profile.branch.is_empty()
            || profile.branch.starts_with('-')
            || profile.workflow.starts_with('-')
            || profile.workflow.contains(['/', '\\'])
            || !profile.workflow.ends_with(".yml") && !profile.workflow.ends_with(".yaml")
        {
            return Err(AppError::input(
                "检查 blogmanager.json 的远端、分支和工作流配置",
            ));
        }
        Ok(profile)
    }

    pub fn section(&self, kind: Kind) -> &Section {
        match kind {
            Kind::Blog => &self.blog,
            Kind::Docs => &self.docs,
            Kind::Moments => &self.moments,
        }
    }
}

fn overlay(base: &mut serde_json::Value, update: serde_json::Value) {
    if let (Some(base), serde_json::Value::Object(update)) = (base.as_object_mut(), &update) {
        for (key, value) in update {
            overlay(
                base.entry(key.clone()).or_insert(serde_json::Value::Null),
                value.clone(),
            );
        }
    } else {
        *base = update;
    }
}

pub fn read_settings(path: &Path) -> Result<Settings> {
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn write_settings(path: &Path, settings: &Settings) -> Result<()> {
    atomic_write(path, &serde_json::to_vec_pretty(settings)?)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_write_checked(path, bytes, || Ok(()))
}

pub fn atomic_write_checked(
    path: &Path,
    bytes: &[u8],
    check: impl FnOnce() -> Result<()>,
) -> Result<()> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| AppError::input("路径没有父目录"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    check()?;
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub(crate) fn reserved_device_name(value: &str) -> bool {
    let device = value
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|p| {
        device.strip_prefix(p).is_some_and(|s| {
            matches!(
                s,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

pub(crate) fn invalid_filename_character(c: char) -> bool {
    c.is_control() || "<>:\"/\\|?*".contains(c)
}

pub fn file_component(value: &str) -> Result<()> {
    if value.is_empty()
        || value.ends_with(['.', ' '])
        || value.eq_ignore_ascii_case(".git")
        || reserved_device_name(value)
        || value.encode_utf16().count() > 240
        || value.chars().any(invalid_filename_character)
    {
        return Err(AppError::input(format!(
            "无效的 Windows 文件或目录名 {value:?}"
        )));
    }
    Ok(())
}

pub fn confined(root: &Path, relative: &str) -> Result<PathBuf> {
    if relative.is_empty() {
        return Err(AppError::input("路径不能为空"));
    }
    let mut path = root.to_path_buf();
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            return Err(AppError::input("必须使用仓库内的相对路径"));
        };
        file_component(
            name.to_str()
                .ok_or_else(|| AppError::input("路径不是 UTF-8"))?,
        )?;
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(info) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if info.file_attributes() & 0x400 != 0 {
                        return Err(AppError::input("不访问重解析点或链接"));
                    }
                }
                if info.is_symlink()
                    || !path.canonicalize()?.starts_with(root) && root.is_absolute()
                {
                    return Err(AppError::input("路径超出仓库边界"));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    if path == root {
        return Err(AppError::input("需要指定仓库内的路径"));
    }
    Ok(path)
}

pub fn relative(root: &Path, path: &Path) -> Result<String> {
    Ok(path
        .strip_prefix(root)
        .map_err(|_| AppError::input("路径超出仓库边界"))?
        .to_string_lossy()
        .replace('\\', "/"))
}

pub fn display(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}
