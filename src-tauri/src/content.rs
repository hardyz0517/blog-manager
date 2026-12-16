use crate::{
    config::{self, confined, relative, Kind, Profile},
    git,
    process::{AppError, Result},
};
use chrono::{DateTime, FixedOffset, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_yaml_ng::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    path: String,
    directory: String,
    title: String,
    labels: Vec<String>,
    updated: u64,
    draft: bool,
    malformed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    entries: Vec<Entry>,
    directory: String,
    directories: Vec<String>,
    categories: Vec<String>,
    authors: BTreeMap<String, String>,
    tags: BTreeMap<String, String>,
    default_tags: BTreeMap<String, Vec<String>>,
    recent_category: Option<String>,
    extension: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewContent {
    pub kind: Kind,
    pub category: String,
    title: String,
    description: String,
    #[serde(default)]
    stem: String,
    date: String,
    authors: Vec<String>,
    tags: Vec<String>,
    draft: bool,
    use_mdx: Option<bool>,
    body: String,
}

#[derive(Serialize)]
pub struct DocumentPathPreview {
    stem: String,
    path: String,
}

#[derive(Deserialize)]
pub struct MomentPhoto {
    source: PathBuf,
    revision: String,
}

#[derive(Serialize)]
pub struct Metadata {
    yaml: String,
    revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    path: String,
    public_url: String,
    markdown: String,
    preview: Option<String>,
}

const MOMENT_FILENAME_FORMAT: &str = "%Y-%m-%d-%H-%M-%S";

fn current_time(profile: &Profile) -> Result<DateTime<FixedOffset>> {
    let offset = profile
        .timezone_offset
        .checked_mul(60)
        .and_then(FixedOffset::east_opt)
        .ok_or_else(|| AppError::input("无效的时区分钟偏移"))?;
    Ok(Utc::now().with_timezone(&offset))
}

fn yaml_value(yaml: &str) -> Result<Value> {
    let parsed: Value =
        serde_yaml_ng::from_str(yaml).map_err(|e| AppError::new("yaml", e.to_string()))?;
    if !parsed.is_mapping() && !parsed.is_null() {
        return Err(AppError::input("Front Matter 必须是 YAML 映射"));
    }
    Ok(parsed)
}

pub(crate) fn read_small(path: &Path, limit: u64) -> Result<String> {
    let file = File::open(path)?;
    let mut body = String::new();
    file.take(limit + 1).read_to_string(&mut body)?;
    if body.len() as u64 > limit {
        return Err(AppError::input("文件过大，请使用外部编辑器"));
    }
    Ok(body)
}

#[derive(Default)]
struct Parts<'a> {
    prefix: &'a str,
    yaml: &'a str,
    closing: &'a str,
    body: &'a str,
}
fn parts(raw: &str) -> Result<Parts<'_>> {
    let no_bom = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let line = no_bom.split_inclusive('\n').next().unwrap_or("");
    if !matches!(line, "---\n" | "---\r\n") {
        return Ok(Parts {
            prefix: &raw[..raw.len() - no_bom.len()],
            body: no_bom,
            ..Parts::default()
        });
    }
    let start = raw.len() - no_bom.len() + line.len();
    let mut end = start;
    for next in raw[start..].split_inclusive('\n') {
        if matches!(next.trim_end_matches(['\r', '\n']), "---" | "...") {
            return Ok(Parts {
                prefix: &raw[..start],
                yaml: &raw[start..end],
                closing: next,
                body: &raw[end + next.len()..],
            });
        }
        end += next.len();
    }
    Err(AppError::input("Front Matter 缺少结束分隔符"))
}

pub(crate) fn markdown_metadata(raw: &str) -> (&str, Option<Value>) {
    match parts(raw) {
        Ok(parts) => (parts.body, yaml_value(parts.yaml).ok()),
        Err(_) => (raw, None),
    }
}

fn mapping(root: &Path, file: &str, label: &str) -> Result<BTreeMap<String, String>> {
    let path = confined(root, file)?;
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let yaml = yaml_value(&read_small(&path, 256_000)?)?;
    Ok(yaml
        .as_mapping()
        .into_iter()
        .flatten()
        .filter_map(|(id, value)| {
            let id = id.as_str()?;
            Some((
                id.to_owned(),
                value
                    .get(label)
                    .and_then(Value::as_str)
                    .unwrap_or(id)
                    .into(),
            ))
        })
        .collect())
}

fn authors_and_tags(
    root: &Path,
    profile: &Profile,
) -> Result<(BTreeMap<String, String>, BTreeMap<String, String>)> {
    let mut authors = mapping(root, &profile.authors, "name")?;
    if authors.is_empty() {
        let preset = confined(root, "src/presets/profileAuthors.ts")?;
        let data = confined(root, "src/data/profile.ts")?;
        if let (Ok(preset), Ok(data)) = (read_small(&preset, 256_000), read_small(&data, 256_000)) {
            if preset.contains("const authors = {") && preset.contains("name: displayName") {
                if let Some((_, remainder)) = data.split_once("displayName: '") {
                    if let Some((name, _)) = remainder.split_once('\'') {
                        authors.insert("author".into(), name.into());
                    }
                }
            }
        }
    }
    Ok((authors, mapping(root, &profile.tags, "label")?))
}

fn category_tags(root: &Path, tags: &BTreeMap<String, String>) -> BTreeMap<String, Vec<String>> {
    let Ok(path) = confined(root, "scripts/new-content.mjs") else {
        return BTreeMap::new();
    };
    let Ok(script) = read_small(&path, 256_000) else {
        return BTreeMap::new();
    };
    let Some((_, tail)) = script.split_once("const postTags = {") else {
        return BTreeMap::new();
    };
    let Some((object, _)) = tail.split_once("};") else {
        return BTreeMap::new();
    };
    object
        .lines()
        .filter_map(|line| {
            let (key, values) = line.trim().split_once(':')?;
            let values = values
                .trim()
                .trim_end_matches(',')
                .strip_prefix('[')?
                .strip_suffix(']')?;
            let values = values
                .split(',')
                .map(|value| value.trim().trim_matches(['\'', '"']))
                .filter(|tag| tags.contains_key(*tag))
                .map(str::to_owned)
                .collect();
            Some((key.to_owned(), values))
        })
        .collect()
}

fn labels(value: &Value) -> Vec<String> {
    let Some(value) = value.get("tags") else {
        return vec![];
    };
    if let Some(list) = value.as_sequence() {
        return list
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("label").and_then(Value::as_str))
            })
            .map(str::to_owned)
            .collect();
    }
    value.as_str().into_iter().map(str::to_owned).collect()
}

pub fn catalog(
    root: &Path,
    profile: &Profile,
    kind: Kind,
    recent_category: Option<String>,
) -> Result<Catalog> {
    let section = profile.section(kind);
    let base = confined(root, &section.directory)?;
    let mut entries = Vec::new();
    let mut directories = Vec::new();
    let mut categories = Vec::new();
    if base.exists() {
        for entry in WalkDir::new(&base)
            .min_depth(1)
            .max_depth(if kind == Kind::Moments { 1 } else { 60 })
            .into_iter()
            .filter_entry(|entry| {
                let name = entry.file_name().to_string_lossy();
                !name.starts_with(['.', '_'])
                    && !entry.path_is_symlink()
                    && config::relative(root, entry.path())
                        .and_then(|path| confined(root, &path))
                        .is_ok()
            })
        {
            let entry = entry.map_err(|e| AppError::new("io", e.to_string()))?;
            let path = entry.path();
            if entry.file_type().is_dir() {
                directories.push(relative(root, path)?);
                categories.push(relative(&base, path)?);
                continue;
            }
            if !matches!(
                path.extension().and_then(|x| x.to_str()),
                Some("md" | "mdx")
            ) {
                continue;
            }
            let raw = read_small(path, 2_000_000);
            let value = raw
                .as_ref()
                .map_err(|_| AppError::input("文件无法读取"))
                .and_then(|body| parts(body))
                .and_then(|p| yaml_value(p.yaml));
            let updated = fs::metadata(path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            let yaml = value.as_ref().ok();
            let fallback = path.file_stem().unwrap_or_default().to_string_lossy();
            entries.push(Entry {
                path: relative(root, path)?,
                directory: relative(root, path.parent().unwrap_or(&base))?,
                title: yaml
                    .and_then(|v| v.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or(&fallback)
                    .into(),
                labels: yaml.map(labels).unwrap_or_default(),
                updated,
                draft: fallback.ends_with("-draft")
                    || yaml
                        .and_then(|v| v.get("draft"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                malformed: value.is_err(),
            });
        }
    }
    entries.sort_by(|a, b| b.updated.cmp(&a.updated).then(a.path.cmp(&b.path)));
    directories.sort();
    categories.sort();
    let (authors, tags) = if kind == Kind::Blog {
        authors_and_tags(root, profile)?
    } else {
        Default::default()
    };
    let default_tags = if kind == Kind::Blog {
        category_tags(root, &tags)
    } else {
        BTreeMap::new()
    };
    Ok(Catalog {
        entries,
        directory: relative(root, &base)?,
        directories,
        categories,
        authors,
        tags,
        default_tags,
        recent_category,
        extension: section.extension.clone(),
        date: current_time(profile)?.to_rfc3339_opts(SecondsFormat::Secs, false),
    })
}

fn subdirectory(root: &Path, profile: &Profile, kind: Kind, category: &str) -> Result<PathBuf> {
    if kind == Kind::Moments && !category.is_empty() {
        return Err(AppError::input("动态存放在动态目录根级"));
    }
    let base = &profile.section(kind).directory;
    if category.is_empty() {
        return confined(root, base);
    }
    if category
        .split(['/', '\\'])
        .any(|part| part.starts_with(['_', '.']))
    {
        return Err(AppError::input("分类需要使用普通目录名"));
    }
    confined(root, &format!("{base}/{category}"))
}

pub fn category(root: &Path, profile: &Profile, kind: Kind, value: &str) -> Result<String> {
    if value.trim().is_empty() {
        return Err(AppError::input("请输入分类名称"));
    }
    let path = subdirectory(root, profile, kind, value)?;
    fs::create_dir_all(&path)?;
    relative(root, &path)
}

fn yaml_string(value: &str) -> String {
    if value.chars().any(char::is_control) {
        serde_json::to_string(value).expect("string serializes")
    } else {
        format!("'{}'", value.replace('\'', "''"))
    }
}

fn yaml_list(values: &[String]) -> String {
    format!(
        "[{}]",
        values
            .iter()
            .map(|value| yaml_string(value))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

fn document_stem(title: &str, override_stem: &str) -> Result<String> {
    if title.trim().is_empty() {
        return Err(AppError::input("请填写标题"));
    }
    let requested = override_stem.trim();
    let name = if requested.is_empty() {
        title.trim()
    } else {
        match requested.rsplit_once('.') {
            Some((stem, ext))
                if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("mdx") =>
            {
                stem
            }
            _ => requested,
        }
    };
    let mut stem: String = name
        .chars()
        .map(|c| match c {
            '#' => '＃',
            '%' => '％',
            c if config::invalid_filename_character(c) => '-',
            c => c,
        })
        .collect();
    // Leave room for a collision suffix and extension on Windows and UTF-8 filesystems.
    const MAX_STEM_BYTES: usize = 230;
    let mut end = stem.len().min(MAX_STEM_BYTES);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    stem.truncate(end);
    let trimmed = stem.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.trim().is_empty() {
        return Err(AppError::input("请输入可用的文件名"));
    }
    stem.truncate(trimmed.len());
    // Docusaurus ignores dot/underscore-prefixed source files.
    if stem.starts_with(['.', '_']) || config::reserved_device_name(&stem) {
        stem.insert(0, '-');
    }
    config::file_component(&stem)?;
    Ok(stem)
}

pub fn preview_document_path(
    root: &Path,
    profile: &Profile,
    kind: Kind,
    category: &str,
    title: &str,
    stem: &str,
) -> Result<DocumentPathPreview> {
    if kind == Kind::Moments {
        return Err(AppError::input("短动态使用日期命名"));
    }
    let dir = subdirectory(root, profile, kind, category)?;
    let stem = document_stem(title, stem)?;
    let target = available_files(&dir, &stem, "md", "", true)?
        .next()
        .transpose()?
        .ok_or_else(too_many_files)?;
    Ok(DocumentPathPreview {
        path: relative(root, &target)?,
        stem,
    })
}

pub fn create(root: &Path, profile: &Profile, input: &NewContent) -> Result<String> {
    let section = profile.section(input.kind);
    let dir = subdirectory(root, profile, input.kind, &input.category)?;
    let moment = input.kind == Kind::Moments;
    let blog = input.kind == Kind::Blog;
    let ext = if !moment && input.use_mdx == Some(true) {
        "mdx"
    } else {
        "md"
    };
    let title = input.title.trim();
    let date = if input.date.trim().is_empty() {
        current_time(profile)?
    } else {
        DateTime::parse_from_rfc3339(input.date.trim())
            .map_err(|_| AppError::input("日期须包含时区，例如 2026-12-08T12:00:00+08:00"))?
    };
    let stem = if moment {
        date.format(MOMENT_FILENAME_FORMAT).to_string()
    } else {
        document_stem(title, &input.stem)?
    };
    let mut fields = Vec::new();
    if !title.is_empty() {
        fields.push(format!("title: {}", yaml_string(title)));
    }
    if !moment {
        let description = if input.description.trim().is_empty() {
            title
        } else {
            input.description.trim()
        };
        fields.push(format!("description: {}", yaml_string(description)));
    }
    let date = date.to_rfc3339_opts(SecondsFormat::Secs, false);
    fields.push(format!(
        "date: {}",
        if moment { yaml_string(&date) } else { date }
    ));
    if blog {
        let (authors, tags) = authors_and_tags(root, profile)?;
        if input.authors.iter().any(|a| !authors.contains_key(a))
            || input.tags.iter().any(|tag| !tags.contains_key(tag))
        {
            return Err(AppError::input("请选择仓库中定义的作者和标签"));
        }
        if input.authors.len() == 1 {
            fields.push(format!("authors: {}", yaml_string(&input.authors[0])));
        } else if !input.authors.is_empty() {
            fields.push(format!("authors: {}", yaml_list(&input.authors)));
        }
        if !input.tags.is_empty() {
            fields.push(format!("tags: {}", yaml_list(&input.tags)));
        }
    }
    if input.draft && !moment {
        fields.push("draft: true".into());
    }
    let mut body = if moment {
        "\n在这里写动态。\n".into()
    } else {
        "\n## 内容\n\n从这里开始写。\n".into()
    };
    if let Some(template) = &section.template {
        let path = confined(root, template)?;
        if path.is_file() {
            body = parts(&read_small(&path, 1_000_000)?)?.body.to_owned();
        }
    }
    if blog && ext == "md" {
        body = body.replacen("{/* truncate */}", "<!-- truncate -->", 1);
        if body.contains("<!-- truncate -->") {
            // Docusaurus can parse .md as MDX by default, where HTML comments are invalid.
            fields.push("mdx:\n  format: md".into());
        }
    }
    if moment && !input.body.trim().is_empty() {
        body = format!("\n{}\n", input.body.trim());
    }
    let yaml = fields.join("\n");
    yaml_value(&yaml)?;
    let raw = format!("---\n{yaml}\n---\n{body}");
    fs::create_dir_all(&dir)?;
    let extra = if moment && input.draft { "-draft" } else { "" };
    let dst = unique_file(&dir, &stem, ext, extra, true, raw.as_bytes())?;
    relative(root, &dst)
}

fn too_many_files() -> AppError {
    AppError::input("同名文件过多，请更换名称")
}

fn available_files<'a>(
    dir: &'a Path,
    stem: &'a str,
    ext: &'a str,
    extra: &'a str,
    alternate: bool,
) -> Result<impl Iterator<Item = Result<PathBuf>> + 'a> {
    let mut existing = HashSet::new();
    if alternate {
        match fs::read_dir(dir) {
            Ok(entries) => {
                for entry in entries {
                    existing.insert(entry?.file_name().to_string_lossy().to_lowercase());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let occupied = move |filename: &str| -> Result<bool> {
        if existing.contains(&filename.to_lowercase()) {
            return Ok(true);
        }
        match fs::symlink_metadata(dir.join(filename)) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error.into()),
        }
    };
    Ok((1..10_000).filter_map(move |sequence| {
        let name = if sequence == 1 {
            format!("{stem}{extra}")
        } else {
            format!("{stem}-{sequence}{extra}")
        };
        let filename = format!("{name}.{ext}");
        let free = || -> Result<bool> {
            Ok(!occupied(&filename)?
                && (!alternate
                    || !occupied(&format!(
                        "{name}.{}",
                        if ext == "md" { "mdx" } else { "md" }
                    ))?))
        };
        match free() {
            Ok(true) => Some(Ok(dir.join(filename))),
            Ok(false) => None,
            Err(error) => Some(Err(error)),
        }
    }))
}

fn unique_file(
    dir: &Path,
    stem: &str,
    ext: &str,
    extra: &str,
    alternate: bool,
    bytes: &[u8],
) -> Result<PathBuf> {
    let mut temporary = tempfile::Builder::new()
        .prefix(".blogmanager-")
        .tempfile_in(dir)?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    for candidate in available_files(dir, stem, ext, extra, alternate)? {
        let path = candidate?;
        match temporary.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temporary = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    Err(too_many_files())
}

pub(crate) fn document_path(root: &Path, profile: &Profile, path: &str) -> Result<PathBuf> {
    let file = confined(root, path)?;
    if ![Kind::Blog, Kind::Docs, Kind::Moments]
        .into_iter()
        .any(|kind| {
            confined(root, &profile.section(kind).directory)
                .is_ok_and(|base| file != base && file.starts_with(base))
        })
        || !matches!(
            file.extension().and_then(|x| x.to_str()),
            Some("md" | "mdx")
        )
    {
        return Err(AppError::input("请选择内容目录中的 Markdown 文件"));
    }
    Ok(file)
}

pub(crate) fn article_path(root: &Path, profile: &Profile, kind: Kind, name: &str) -> Result<PathBuf> {
    let path = document_path(root, profile, name)?;
    let section = confined(root, &profile.section(kind).directory)?;
    if kind == Kind::Moments || path == section || !path.starts_with(section) {
        return Err(AppError::input("请选择当前 Blog 或 Docs 分区中的文章"));
    }
    if !path.is_file() {
        return Err(AppError::input("文章不存在或不是普通文件"));
    }
    Ok(path)
}

pub fn metadata(root: &Path, profile: &Profile, name: &str) -> Result<Metadata> {
    let file = document_path(root, profile, name)?;
    let text = read_small(&file, 2_000_000)?;
    Ok(Metadata {
        yaml: parts(&text)?.yaml.to_owned(),
        revision: format!("{:x}", Sha256::digest(text.as_bytes())),
    })
}

pub fn save_metadata(
    root: &Path,
    profile: &Profile,
    name: &str,
    revision: &str,
    yaml: &str,
) -> Result<()> {
    if yaml.len() > 250_000 || yaml.lines().any(|line| matches!(line, "---" | "...")) {
        return Err(AppError::input("Front Matter 过长或含分隔符"));
    }
    yaml_value(yaml)?;
    let file = document_path(root, profile, name)?;
    let text = read_small(&file, 2_000_000)?;
    if format!("{:x}", Sha256::digest(text.as_bytes())) != revision {
        return Err(AppError::new(
            "changed",
            "文件已在外部修改，请重新加载元数据",
        ));
    }
    let original = parts(&text)?;
    let eol = if original.prefix.ends_with("\r\n")
        || original.prefix.is_empty() && text.contains("\r\n")
    {
        "\r\n"
    } else {
        "\n"
    };
    let normalized = yaml.replace("\r\n", "\n").replace('\n', eol);
    let normalized = if normalized.ends_with(eol) || normalized.is_empty() {
        normalized
    } else {
        normalized + eol
    };
    let updated = if original.closing.is_empty() {
        format!(
            "{}---{eol}{normalized}---{eol}{}",
            original.prefix, original.body
        )
    } else {
        format!(
            "{}{normalized}{}{}",
            original.prefix, original.closing, original.body
        )
    };
    if text != updated {
        config::atomic_write(&file, updated.as_bytes())?;
    }
    Ok(())
}

pub fn remove(root: &Path, profile: &Profile, name: &str, revision: &str) -> Result<()> {
    let path = document_path(root, profile, name)?;
    if file_revision(&path)? != revision {
        return Err(AppError::new("changed", "文件已在外部修改，请重新检查"));
    }
    recycle(&path)
}

pub fn revision(root: &Path, profile: &Profile, name: &str) -> Result<String> {
    file_revision(&document_path(root, profile, name)?)
}

pub(crate) fn file_revision(path: &Path) -> Result<String> {
    if !path.metadata()?.is_file() {
        return Err(AppError::input("请选择 Markdown 文件"));
    }
    let mut digest = Sha256::new();
    std::io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

pub fn remove_directory(root: &Path, profile: &Profile, kind: Kind, name: &str) -> Result<()> {
    let base = confined(root, &profile.section(kind).directory)?.canonicalize()?;
    let path = confined(root, name)?.canonicalize()?;
    if !path.is_dir() || path == base || !path.starts_with(&base) {
        return Err(AppError::input("请选择当前内容目录中的子文件夹"));
    }
    for section in [&profile.blog, &profile.docs, &profile.moments] {
        let section = confined(root, &section.directory)?;
        if section
            .canonicalize()
            .is_ok_and(|base| base.starts_with(&path))
        {
            return Err(AppError::input("不能删除包含内容根目录的文件夹"));
        }
    }
    for entry in WalkDir::new(&path).min_depth(1) {
        let entry = entry.map_err(|error| AppError::new("io", error.to_string()))?;
        if entry.file_name().eq_ignore_ascii_case(".git") || entry.path_is_symlink() {
            return Err(AppError::input(
                "文件夹内含 Git 元数据或链接，无法移至回收站",
            ));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            let info = fs::symlink_metadata(entry.path())?;
            if info.file_attributes() & 0x400 != 0 {
                return Err(AppError::input("文件夹内含重解析点，无法移至回收站"));
            }
        }
    }
    recycle(&path)
}

fn recycle(path: &Path) -> Result<()> {
    trash::delete(config::display(path)).map_err(|error| AppError::new("trash", error.to_string()))
}

pub(crate) const MAX_IMAGE_BYTES: u64 = 40_000_000;

fn read_image(source: &Path) -> Result<(String, Vec<u8>)> {
    if !source.is_absolute() || !source.metadata()?.is_file() {
        return Err(AppError::input("请选择本地图片文件"));
    }
    let ext = source
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico"
    ) {
        return Err(AppError::input("支持 PNG、JPEG、GIF、WebP、BMP、ICO"));
    }
    let file = File::open(source)?;
    if file.metadata()?.len() > MAX_IMAGE_BYTES {
        return Err(AppError::input("图片超过 40 MB"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(AppError::input("图片超过 40 MB"));
    }
    let expected = match ext.as_str() {
        "jpg" => "jpeg",
        "ico" => "x-icon",
        other => other,
    };
    if git::image_type(&bytes) != Some(expected) {
        return Err(AppError::input("图片内容与文件格式不符或已损坏"));
    }
    Ok((ext, bytes))
}

pub fn moment_photo_preview(source: &Path) -> Result<Vec<u8>> {
    let (_, bytes) = read_image(source)?;
    let revision = format!("{:x}", Sha256::digest(&bytes));
    let mut preview = Vec::with_capacity(revision.len() + bytes.len());
    preview.extend_from_slice(revision.as_bytes());
    preview.extend_from_slice(&bytes);
    Ok(preview)
}

fn image_stem(source: &Path) -> String {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let stem = stem
        .chars()
        .take(80)
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else if c == '_' {
                '_'
            } else {
                '-'
            }
        })
        .collect::<String>();
    let stem = stem.trim_matches('-');
    if stem.is_empty() || config::file_component(stem).is_err() {
        "image".into()
    } else {
        stem.into()
    }
}

fn moment_assets(profile: &Profile, year: &str) -> String {
    format!("{}/{}", profile.moments.assets, year)
}

fn image_destination(root: &Path, assets: &str) -> Result<(PathBuf, String)> {
    let dir = confined(root, assets)?;
    let public_assets = assets
        .strip_prefix("static/")
        .ok_or_else(|| AppError::input("资源目录必须位于 static/"))?;
    let encoded_assets = public_assets
        .split('/')
        .map(|part| url::form_urlencoded::byte_serialize(part.as_bytes()).collect::<String>())
        .collect::<Vec<_>>()
        .join("/");
    Ok((dir, format!("/{encoded_assets}")))
}

fn image_url(base: &str, target: &Path) -> String {
    format!(
        "{base}/{}",
        target.file_name().unwrap_or_default().to_string_lossy()
    )
}

pub fn import_image(root: &Path, profile: &Profile, kind: Kind, source: &Path) -> Result<Image> {
    let (ext, bytes) = read_image(source)?;
    let section = profile.section(kind);
    let assets = if kind == Kind::Moments {
        moment_assets(profile, &current_time(profile)?.format("%Y").to_string())
    } else {
        section.assets.clone()
    };
    let (dir, public_assets) = image_destination(root, &assets)?;
    fs::create_dir_all(&dir)?;
    let target = unique_file(&dir, &image_stem(source), &ext, "", false, &bytes)?;
    let public_url = image_url(&public_assets, &target);
    let preview = if bytes.len() <= 4_000_000 {
        git::image(bytes)
    } else {
        None
    };
    Ok(Image {
        path: relative(root, &target)?,
        markdown: format!("![图片说明]({public_url})"),
        public_url,
        preview,
    })
}

pub fn create_moment(
    root: &Path,
    profile: &Profile,
    body: &str,
    photos: &[MomentPhoto],
) -> Result<String> {
    if body.trim().is_empty() && photos.is_empty() {
        return Err(AppError::input("请填写文字或添加图片"));
    }
    let saved_at = current_time(profile)?;
    let stem = saved_at.format(MOMENT_FILENAME_FORMAT).to_string();
    let date = saved_at.to_rfc3339_opts(SecondsFormat::Secs, false);
    let dir = subdirectory(root, profile, Kind::Moments, "")?;
    fs::create_dir_all(&dir)?;
    let mut yaml = format!("date: {}\n", yaml_string(&date));
    let mut created = Vec::new();
    let result = (|| {
        if !photos.is_empty() {
            let (assets, public_assets) =
                image_destination(root, &moment_assets(profile, &date[..4]))?;
            if !public_assets.starts_with("/img/moments/") {
                return Err(AppError::input("动态图片目录必须位于 static/img/moments/"));
            }
            fs::create_dir_all(&assets)?;
            yaml.push_str("images:\n");
            for photo in photos {
                let target = (|| {
                    let (ext, bytes) = read_image(&photo.source)?;
                    if format!("{:x}", Sha256::digest(&bytes)) != photo.revision {
                        return Err(AppError::new("changed", "图片已修改，请移除后重新添加"));
                    }
                    unique_file(&assets, &image_stem(&photo.source), &ext, "", false, &bytes)
                })()
                .map_err(|error| {
                    let name = photo
                        .source
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy();
                    AppError::new(error.code, format!("{name}：{error}"))
                })?;
                yaml.push_str(&format!(
                    "  - {}\n",
                    yaml_string(&image_url(&public_assets, &target))
                ));
                created.push((target, &photo.revision));
            }
        }
        let raw = format!("---\n{yaml}---\n{}", moment_markdown(body));
        let target = unique_file(&dir, &stem, "md", "", true, raw.as_bytes())?;
        relative(root, &target)
    })();
    result.map_err(|error| {
        let mut remaining = Vec::new();
        for (path, revision) in created.into_iter().rev() {
            let Ok(name) = relative(root, &path) else {
                continue;
            };
            if confined(root, &name).is_ok()
                && file_revision(&path).is_ok_and(|current| &current == revision)
                && fs::remove_file(&path).is_err()
            {
                remaining.push(name);
            }
        }
        if remaining.is_empty() {
            error
        } else {
            AppError::new(
                error.code,
                format!("{error}。未能清理 {}", remaining.join("、")),
            )
        }
    })
}

fn moment_markdown(body: &str) -> String {
    if body.trim().is_empty() {
        return String::new();
    }
    let body = body.replace("\r\n", "\n").replace('\r', "\n");
    let mut result = String::from("\n");
    // The site compiles .md as MDX. Keep the composer's input as text and mark single line breaks.
    let mut lines = body.split_terminator('\n').peekable();
    while let Some(line) = lines.next() {
        let starts_esm = line
            .strip_prefix("import")
            .or_else(|| line.strip_prefix("export"))
            .is_some_and(|rest| rest.starts_with([' ', '\t']));
        let mut leading = true;
        for (offset, ch) in line.char_indices() {
            if leading && matches!(ch, ' ' | '\t')
                || matches!(
                    ch,
                    '&' | '<'
                        | '>'
                        | '{'
                        | '}'
                        | '['
                        | ']'
                        | '*'
                        | '_'
                        | '`'
                        | '\\'
                        | '~'
                        | '$'
                        | '|'
                        | ':'
                        | '#'
                )
                || leading && matches!(ch, '+' | '-' | '=')
                || offset == 0 && starts_esm
                || matches!(ch, '.' | ')')
                    && offset != 0
                    && line[..offset]
                        .trim_start()
                        .bytes()
                        .all(|byte| byte.is_ascii_digit())
            {
                result.push_str(&format!("&#{};", ch as u32));
            } else {
                result.push(ch);
            }
            leading &= ch.is_whitespace();
        }
        if !line.trim().is_empty() && lines.peek().is_some_and(|next| !next.trim().is_empty()) {
            result.push_str("  ");
        }
        result.push('\n');
    }
    result
}
