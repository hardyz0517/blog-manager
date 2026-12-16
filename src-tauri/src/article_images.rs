mod download;
mod source;
#[cfg(test)]
mod tests;

use crate::{
    config::{self, confined, relative, Kind, Profile},
    content::{self, article_path},
    git,
    process::{AppError, Result},
};
use same_file::Handle;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use source::{Site, Source};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

const DOCUMENT_LIMIT: u64 = 2_000_000;
const STAGING_LIMIT: usize = 200_000_000;
const THUMBNAIL_LIMIT: usize = 128_000;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Style {
    Markdown,
    Reference,
    Markup,
    Module,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct Edit {
    start: usize,
    end: usize,
    style: Style,
}

#[derive(Deserialize)]
pub struct Reference {
    at: usize,
    source: String,
    edit: Option<Edit>,
    issue: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Document {
    text: String,
    revision: String,
}

struct Occurrence {
    original: String,
    line: usize,
    edit: Option<Edit>,
    fragment: String,
}

struct Image {
    source: Option<Source>,
    occurrences: Vec<Occurrence>,
    warning: Option<String>,
    thumbnail: Option<String>,
    revision: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRow<'a> {
    id: usize,
    kind: &'static str,
    name: String,
    references: Vec<ReferenceRow<'a>>,
    warning: Option<&'a str>,
    thumbnail: Option<&'a str>,
}

#[derive(Serialize)]
struct ReferenceRow<'a> {
    source: &'a str,
    line: usize,
}

#[derive(Serialize)]
pub struct Scan<'a> {
    id: &'a str,
    images: Vec<ImageRow<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileChange {
    id: usize,
    operation: &'static str,
    source: String,
    destination: String,
    thumbnail: Option<String>,
}

#[derive(Debug, Serialize)]
struct TextChange {
    line: usize,
    before: String,
    after: String,
}

#[derive(Serialize)]
struct Warning {
    id: usize,
    message: String,
}

#[derive(Serialize)]
pub struct Preview {
    id: String,
    files: Vec<FileChange>,
    changes: Vec<TextChange>,
    warnings: Vec<Warning>,
}

struct StagedImage {
    destination: String,
    file: NamedTempFile,
    revision: String,
    bytes: usize,
}

struct Plan {
    preview: Preview,
    updated: String,
    staged: Vec<StagedImage>,
    mapped: Vec<PathBuf>,
}

#[derive(Serialize)]
pub struct Applied {
    files: usize,
    changes: usize,
    warnings: usize,
}

pub struct Session {
    id: String,
    root: PathBuf,
    kind: Kind,
    name: String,
    document: Document,
    images: Vec<Image>,
    site: Site,
    plan: Option<Plan>,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn read(root: &Path, profile: &Profile, kind: Kind, name: &str) -> Result<Document> {
    let text = content::read_small(&article_path(root, profile, kind, name)?, DOCUMENT_LIMIT)?;
    Ok(Document {
        revision: digest(text.as_bytes()),
        text,
    })
}

fn changed() -> AppError {
    AppError::new("changed", "文章或站点配置已修改，请保存并重新扫描")
}

fn check_revision(actual: &str, expected: &str) -> Result<()> {
    if actual != expected {
        return Err(changed());
    }
    Ok(())
}

fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| AppError::new("random", "无法读取系统随机数"))?;
    Ok(bytes)
}

fn token() -> Result<String> {
    Ok(format!("{:032x}", u128::from_le_bytes(random_bytes()?)))
}

fn suffix() -> Result<String> {
    const ALPHABET: &[u8; 36] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut result = String::with_capacity(6);
    while result.len() < 6 {
        for byte in random_bytes::<8>()?.into_iter().filter(|&byte| byte < 252) {
            result.push(ALPHABET[usize::from(byte) % ALPHABET.len()] as char);
            if result.len() == 6 {
                break;
            }
        }
    }
    Ok(result)
}

fn unique_target(
    root: &Path,
    assets: &str,
    stem: &str,
    extension: &str,
    reserved: &HashSet<String>,
    mut next: impl FnMut() -> Result<String>,
) -> Result<String> {
    for _ in 0..100 {
        let path = format!("{assets}/{stem}-{}.{extension}", next()?);
        if reserved.contains(&path.to_lowercase()) {
            continue;
        }
        match fs::symlink_metadata(confined(root, &path)?) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(path),
            Err(error) => return Err(error.into()),
            Ok(_) => (),
        }
    }
    Err(AppError::input("生成的图片文件名多次冲突，请重新预览"))
}

fn check_ranges(text: &str, references: &[Reference]) -> Result<()> {
    let mut previous = 0;
    if references.len() > 4_000 {
        return Err(AppError::input("当前文章的图片引用超过 4,000 个"));
    }
    for reference in references {
        if !text.is_char_boundary(reference.at)
            || previous > reference.at
            || reference.source.len() > 16_000
            || reference.edit.is_some_and(|edit| {
                edit.start > edit.end || text.get(edit.start..edit.end).is_none()
            })
        {
            return Err(AppError::input("图片引用的原始位置无效，请重新扫描"));
        }
        previous = reference.at;
    }
    Ok(())
}

impl Session {
    pub fn scan(
        root: &Path,
        profile: &Profile,
        kind: Kind,
        name: String,
        revision: &str,
        references: Vec<Reference>,
    ) -> Result<Self> {
        let document = read(root, profile, kind, &name)?;
        check_revision(&document.revision, revision)?;
        check_ranges(&document.text, &references)?;
        let article = article_path(root, profile, kind, &name)?;
        let site = Site::load(root, profile)?;
        let mut images: Vec<Image> = Vec::new();
        let mut indices = HashMap::new();
        let mut thumbnail_budget = 2_000_000;
        let lines: Vec<_> = document
            .text
            .match_indices('\n')
            .map(|(offset, _)| offset)
            .collect();
        for reference in references {
            let line = lines.partition_point(|&offset| offset < reference.at) + 1;
            let resolved = match (reference.issue, reference.edit) {
                (Some(issue), _) => Err(AppError::input(issue)),
                (_, Some(edit)) => {
                    source::classify(root, &article, &site, &reference.source, edit.style)
                }
                _ => Err(AppError::input("无法定位图片地址")),
            };
            let (source, fragment, warning) = match resolved {
                Ok((source, fragment)) => (Some(source), fragment, None),
                Err(error) => (None, String::new(), Some(error.message)),
            };
            let occurrence = Occurrence {
                original: reference.source,
                line,
                edit: reference.edit,
                fragment,
            };
            if let Some(&index) = source.as_ref().and_then(|source| indices.get(source)) {
                let existing: &mut Image = &mut images[index];
                existing.occurrences.push(occurrence);
                continue;
            }
            if let Some(source) = &source {
                indices.insert(source.clone(), images.len());
            }
            let mut image = Image {
                source,
                occurrences: vec![occurrence],
                warning,
                thumbnail: None,
                revision: None,
            };
            let local = match &image.source {
                Some(Source::Repository(path) | Source::Site(path)) => Some((path, false)),
                Some(Source::Local(path)) => Some((path, true)),
                _ => None,
            };
            if let Some((path, importing)) = local {
                match source::read_image(path, importing) {
                    Ok(bytes) => {
                        image.revision = Some(digest(&bytes));
                        image.thumbnail = thumbnail(bytes, &mut thumbnail_budget);
                    }
                    Err(error) => image.warning = Some(error.message),
                }
            }
            images.push(image);
        }
        Ok(Self {
            id: token()?,
            root: root.into(),
            kind,
            name,
            document,
            images,
            site,
            plan: None,
        })
    }

    pub fn matches(&self, root: &Path, id: &str) -> bool {
        self.root == root && self.id == id
    }

    pub fn summary(&self) -> Scan<'_> {
        let images = self
            .images
            .iter()
            .enumerate()
            .map(|(id, image)| {
                let kind = match (&image.source, &image.warning) {
                    (_, Some(_)) | (None, _) => "invalid",
                    (Some(Source::Repository(_)), _) => "repository",
                    (Some(Source::Local(_)), _) => "local",
                    (Some(Source::Site(_)), _) => "site",
                    (Some(Source::Remote(_)), _) => "remote",
                };
                let name = match &image.source {
                    Some(Source::Local(path) | Source::Site(path) | Source::Repository(path)) => {
                        path.file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned()
                    }
                    Some(Source::Remote(url)) => source::remote_display_name(url),
                    None => "异常引用".into(),
                };
                ImageRow {
                    id,
                    kind,
                    name,
                    warning: image.warning.as_deref(),
                    thumbnail: image.thumbnail.as_deref(),
                    references: image
                        .occurrences
                        .iter()
                        .map(|reference| ReferenceRow {
                            source: &reference.original,
                            line: reference.line,
                        })
                        .collect(),
                }
            })
            .collect();
        Scan {
            id: &self.id,
            images,
        }
    }

    pub fn prepare(&mut self, profile: &Profile, downloads: Vec<usize>) -> Result<&Preview> {
        self.plan = None;
        let article = article_path(&self.root, profile, self.kind, &self.name)?;
        self.verify(&article, profile)?;
        let downloads: HashSet<_> = downloads.into_iter().collect();
        if downloads.iter().any(|&id| {
            !self.images.get(id).is_some_and(|image| {
                matches!(image.source, Some(Source::Remote(_))) && image.warning.is_none()
            })
        }) {
            return Err(AppError::input("请选择扫描结果中的远程图片"));
        }
        let client = (!downloads.is_empty()).then(download::client).transpose()?;
        let deadline = Instant::now() + Duration::from_secs(120);
        let assets = format!("static/img/{}", self.kind.label());
        let article_relative = Path::new(&self.name);
        let mut staged = Vec::new();
        let mut mapped = Vec::new();
        let mut files = Vec::new();
        let mut warnings = Vec::new();
        let mut replacements = BTreeMap::new();
        let mut reserved = HashSet::new();
        let mut bytes_left = STAGING_LIMIT;
        let mut thumbnail_budget = 2_000_000;

        for (id, image) in self.images.iter().enumerate() {
            if let Some(message) = &image.warning {
                warnings.push(Warning {
                    id,
                    message: message.clone(),
                });
                continue;
            }
            let Some(source) = &image.source else {
                continue;
            };
            if matches!(source, Source::Repository(_))
                || matches!(source, Source::Remote(_)) && !downloads.contains(&id)
            {
                continue;
            }
            let format_issue = image
                .occurrences
                .iter()
                .filter_map(|reference| reference.edit)
                .find_map(|edit| {
                    self.site
                        .target(article_relative, &format!("{assets}/image.png"), edit.style)
                        .err()
                });
            if let Some(error) = format_issue {
                warnings.push(Warning {
                    id,
                    message: error.message,
                });
                continue;
            }
            let (location, pending_file) = match source {
                Source::Repository(_) => unreachable!(),
                Source::Site(path) => {
                    mapped.push(path.clone());
                    (relative(&self.root, path)?, None)
                }
                Source::Local(_) | Source::Remote(_) => {
                    let prepared = self.prepare_file(image, source, client.as_ref(), deadline);
                    let (stem, extension, bytes) = match prepared {
                        Ok(prepared) => prepared,
                        Err(error) if matches!(source, Source::Remote(_)) => {
                            warnings.push(Warning {
                                id,
                                message: error.message,
                            });
                            continue;
                        }
                        Err(error) => return Err(error),
                    };
                    if bytes.len() > bytes_left {
                        return Err(AppError::input("本次待导入图片超过 200 MB，请减少下载数量"));
                    }
                    bytes_left -= bytes.len();
                    let destination = unique_target(
                        &self.root,
                        &assets,
                        &source::safe_stem(&stem),
                        &extension,
                        &reserved,
                        suffix,
                    )?;
                    reserved.insert(destination.to_lowercase());
                    let mut file = NamedTempFile::new()?;
                    file.write_all(&bytes)?;
                    let operation = if matches!(source, Source::Remote(_)) {
                        "download"
                    } else {
                        "copy"
                    };
                    let stage = StagedImage {
                        destination: destination.clone(),
                        file,
                        revision: digest(&bytes),
                        bytes: bytes.len(),
                    };
                    let original = match source {
                        Source::Local(path) => config::display(path),
                        _ => image.occurrences[0].original.clone(),
                    };
                    let file_row = FileChange {
                        id,
                        operation,
                        source: original,
                        destination: destination.clone(),
                        thumbnail: if operation == "download" {
                            thumbnail(bytes, &mut thumbnail_budget)
                        } else {
                            None
                        },
                    };
                    (destination, Some((stage, file_row)))
                }
            };
            for occurrence in &image.occurrences {
                let Some(edit) = occurrence.edit else {
                    continue;
                };
                let target = self.site.target(article_relative, &location, edit.style)?
                    + &occurrence.fragment;
                if self.document.text[edit.start..edit.end] != target {
                    insert_replacement(&mut replacements, edit, target)?;
                }
            }
            if let Some((stage, file)) = pending_file {
                staged.push(stage);
                files.push(file);
            }
        }
        self.verify(&article, profile)?;
        let (updated, changes) = replace(&self.document.text, replacements)?;
        let preview = Preview {
            id: token()?,
            files,
            changes,
            warnings,
        };
        Ok(&self
            .plan
            .insert(Plan {
                preview,
                updated,
                staged,
                mapped,
            })
            .preview)
    }

    fn prepare_file(
        &self,
        image: &Image,
        source: &Source,
        client: Option<&reqwest::blocking::Client>,
        deadline: Instant,
    ) -> Result<(String, String, Vec<u8>)> {
        match source {
            Source::Local(path) => {
                let article = self.root.join(&self.name);
                let original = &image.occurrences[0];
                let style = original.edit.ok_or_else(changed)?.style;
                let (current, _) =
                    source::classify(&self.root, &article, &self.site, &original.original, style)?;
                if &current != source {
                    return Err(changed());
                }
                let bytes = source::read_image(path, true)?;
                if image.revision.as_deref() != Some(&digest(&bytes)) {
                    return Err(AppError::new("changed", "本机图片已修改，请重新扫描"));
                }
                let stem = path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                let extension = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                Ok((stem, extension, bytes))
            }
            Source::Remote(url) => download::download(
                client.ok_or_else(|| AppError::input("未启用远程下载"))?,
                url,
                deadline,
            ),
            _ => Err(AppError::input("该图片无需导入")),
        }
    }

    fn verify(&self, article: &Path, profile: &Profile) -> Result<()> {
        // The scanned text is bounded. Use the same bound if an external edit
        // replaces it with a much larger file while a preview is open.
        let current = content::read_small(article, DOCUMENT_LIMIT).map_err(|_| changed())?;
        check_revision(&digest(current.as_bytes()), &self.document.revision)?;
        if self.site != Site::load(&self.root, profile)? {
            return Err(changed());
        }
        Ok(())
    }

    pub fn apply(&mut self, profile: &Profile, id: &str) -> Result<Applied> {
        self.apply_with(profile, id, |article, bytes, check| {
            config::atomic_write_checked(article, bytes, check)
        })
    }

    fn apply_with(
        &mut self,
        profile: &Profile,
        id: &str,
        write_article: impl FnOnce(&Path, &[u8], &dyn Fn() -> Result<()>) -> Result<()>,
    ) -> Result<Applied> {
        if !self.plan.as_ref().is_some_and(|plan| plan.preview.id == id) {
            return Err(AppError::input("请先预览本次修改"));
        }
        let plan = self.plan.take().unwrap();
        let article = article_path(&self.root, profile, self.kind, &self.name)?;
        self.verify(&article, profile)?;
        if plan.updated == self.document.text {
            return Err(AppError::input("当前预览没有需要应用的修改"));
        }
        for mapped in &plan.mapped {
            let path = confined(&self.root, &relative(&self.root, mapped)?)?;
            source::read_image(&path, false)?;
        }
        for image in &plan.staged {
            new_target(&self.root, &image.destination)?;
        }
        let mut created = Vec::new();
        let result = (|| {
            for image in plan.staged {
                self.write_image(image, &mut created)?;
            }
            let article = article_path(&self.root, profile, self.kind, &self.name)?;
            write_article(&article, plan.updated.as_bytes(), &|| {
                article_path(&self.root, profile, self.kind, &self.name)?;
                self.verify(&article, profile)
            })?;
            Ok(Applied {
                files: created.len(),
                changes: plan.preview.changes.len(),
                warnings: plan.preview.warnings.len(),
            })
        })();
        result.map_err(|error| rollback(&self.root, created, error))
    }

    fn write_image(&self, image: StagedImage, created: &mut Vec<Created>) -> Result<()> {
        let target = new_target(&self.root, &image.destination)?;
        let dir = target
            .parent()
            .ok_or_else(|| AppError::input("图片目录无效"))?;
        fs::create_dir_all(dir)?;
        new_target(&self.root, &image.destination)?;
        let mut file = tempfile::Builder::new()
            .prefix(".blogmanager-")
            .tempfile_in(dir)?;
        if io::copy(&mut image.file.reopen()?, &mut file)? != image.bytes as u64 {
            return Err(AppError::new("io", "未能完整复制暂存图片"));
        }
        file.as_file().sync_all()?;
        let handle = Handle::from_file(file.as_file().try_clone()?)?;
        let target = new_target(&self.root, &image.destination)?;
        file.persist_noclobber(target).map_err(|error| {
            if error.error.kind() == io::ErrorKind::AlreadyExists {
                collision()
            } else {
                error.error.into()
            }
        })?;
        created.push(Created {
            destination: image.destination,
            handle,
            revision: image.revision,
        });
        Ok(())
    }
}

fn thumbnail(bytes: Vec<u8>, budget: &mut usize) -> Option<String> {
    if bytes.len() > THUMBNAIL_LIMIT || bytes.len() > *budget {
        return None;
    }
    *budget -= bytes.len();
    git::image(bytes)
}

fn insert_replacement(
    replacements: &mut BTreeMap<(usize, usize), String>,
    edit: Edit,
    target: String,
) -> Result<()> {
    let key = (edit.start, edit.end);
    match replacements.get(&key) {
        Some(previous) if previous != &target => Err(AppError::input("同一图片地址有冲突的修改")),
        Some(_) => Ok(()),
        None => {
            replacements.insert(key, target);
            Ok(())
        }
    }
}

fn replace(
    text: &str,
    replacements: BTreeMap<(usize, usize), String>,
) -> Result<(String, Vec<TextChange>)> {
    let mut position = 0;
    let mut updated = String::with_capacity(text.len());
    let mut lines = Vec::<(usize, usize, usize, usize, usize)>::new();
    let eols: Vec<_> = text.match_indices('\n').map(|(offset, _)| offset).collect();
    for ((start, end), replacement) in replacements {
        if start < position || text.get(start..end).is_none() {
            return Err(AppError::input("图片地址在原文中重叠，请重新扫描"));
        }
        let first = eols.partition_point(|&offset| offset < start);
        let last = eols.partition_point(|&offset| offset < end);
        let line_start = first.checked_sub(1).map_or(0, |index| eols[index] + 1);
        let line_end = eols.get(last).copied().unwrap_or(text.len());
        updated.push_str(&text[position..start]);
        let after_start = updated.len();
        updated.push_str(&replacement);
        let after_end = updated.len() + line_end - end;
        if let Some((_, _, previous_end, _, output_end)) =
            lines.last_mut().filter(|line| line.2 >= line_start)
        {
            *previous_end = line_end;
            *output_end = after_end;
        } else {
            lines.push((
                first + 1,
                line_start,
                line_end,
                after_start - (start - line_start),
                after_end,
            ));
        }
        position = end;
    }
    updated.push_str(&text[position..]);
    let changes = lines
        .into_iter()
        .map(|(line, start, end, after_start, after_end)| TextChange {
            line,
            before: text[start..end].trim_end_matches('\r').into(),
            after: updated[after_start..after_end]
                .trim_end_matches('\r')
                .into(),
        })
        .collect();
    Ok((updated, changes))
}

fn collision() -> AppError {
    AppError::new("collision", "预览中的目标图片文件已存在，请重新预览")
}

fn new_target(root: &Path, name: &str) -> Result<PathBuf> {
    let target = confined(root, name)?;
    match fs::symlink_metadata(&target) {
        Ok(_) => Err(collision()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(target),
        Err(error) => Err(error.into()),
    }
}

struct Created {
    destination: String,
    handle: Handle,
    revision: String,
}

fn rollback(root: &Path, created: Vec<Created>, error: AppError) -> AppError {
    let mut remaining = Vec::new();
    for file in created.into_iter().rev() {
        let Ok(path) = confined(root, &file.destination) else {
            continue;
        };
        let identity = File::open(&path).and_then(Handle::from_file);
        if identity.is_ok_and(|handle| handle == file.handle)
            && content::file_revision(&path).is_ok_and(|current| current == file.revision)
        {
            drop(file.handle);
            if fs::remove_file(&path).is_err() {
                remaining.push(file.destination);
            }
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
}
