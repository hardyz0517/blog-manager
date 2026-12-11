use crate::{
    config::{Kind, Profile},
    content::markdown_metadata,
    git::{Change, FileState::*},
};
use chrono::NaiveDate;
use serde_yaml_ng::Value;
use std::{collections::HashSet, path::Path};

pub(crate) fn suggest<'a>(
    profile: &Profile,
    files: impl IntoIterator<Item = &'a Change>,
    read: impl Fn(&Change) -> Option<String>,
) -> Option<String> {
    let files: Vec<_> = files.into_iter().collect();
    let first = *files.first()?;
    if files.len() == 1 {
        return Some(single(profile, first, &read));
    }

    if let Some(kind) = content_kind(profile, first) {
        if files.iter().all(|file| {
            matches!(file.index, Added | Modified) && content_kind(profile, file) == Some(kind)
        }) {
            let all_added = files.iter().all(|file| file.index == Added);
            let (verb, unit) = match (kind, all_added) {
                (Kind::Blog, true) => ("新增", "篇博客文章"),
                (Kind::Docs, true) => ("新增", "篇知识笔记"),
                (Kind::Moments, true) => ("发布", "条动态"),
                (Kind::Blog, false) => ("更新", "篇博客文章"),
                (Kind::Docs, false) => ("更新", "篇知识笔记"),
                (Kind::Moments, false) => ("更新", "条动态"),
            };
            return Some(format!("{verb} {} {unit}", files.len()));
        }
    }

    let article = files
        .iter()
        .copied()
        .find(|file| file.index == Added && content_kind(profile, file) == Some(Kind::Blog));
    if let Some(article) = article {
        let images = files
            .iter()
            .copied()
            .filter(|file| file.path != article.path);
        if images
            .clone()
            .all(|file| matches!(file.index, Added | Modified) && is_image(file))
        {
            if let Some(raw) = read(article) {
                let (body, metadata) = markdown_metadata(&raw);
                let links = image_links(body);
                if images
                    .clone()
                    .all(|file| references_image(&links, article, file))
                {
                    let title = title(article, Some(Kind::Blog), body, metadata.as_ref());
                    return Some(format!("新增文章：{title}（含相关资源）"));
                }
            }
        }
    }

    Some(format!("更新博客内容（{} 个文件）", files.len()))
}

fn single(profile: &Profile, file: &Change, read: impl Fn(&Change) -> Option<String>) -> String {
    let name = filename(&file.path);
    match file.index {
        Deleted => return format!("删除：{name}"),
        Renamed => {
            if let Some(old) = &file.old_path {
                return format!("重命名：{} → {name}", filename(old));
            }
        }
        _ => {}
    }

    let kind = content_kind(profile, file);
    let added = file.index == Added;
    let prefix = match (kind, added) {
        (Some(Kind::Blog), true) => "新增文章",
        (Some(Kind::Blog), false) => "更新文章",
        (Some(Kind::Docs), true) => "新增笔记",
        (Some(Kind::Docs), false) => "更新笔记",
        (Some(Kind::Moments), true) => "发布动态",
        (Some(Kind::Moments), false) => "更新动态",
        (None, true) if is_image(file) => "新增图片",
        (None, false) if is_image(file) => "更新图片",
        (None, true) => "新增",
        (None, false) => "更新",
    };
    let subject = if is_markdown(file) {
        let raw = read(file).unwrap_or_default();
        let (body, metadata) = markdown_metadata(&raw);
        title(file, kind, body, metadata.as_ref())
    } else {
        name
    };
    format!("{prefix}：{subject}")
}

fn filename(path: &str) -> String {
    label(path.rsplit('/').next().unwrap_or(path)).unwrap_or_else(|| "文件".into())
}

fn extension(file: &Change) -> String {
    Path::new(&file.path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn is_markdown(file: &Change) -> bool {
    matches!(extension(file).as_str(), "md" | "mdx")
}

fn is_image(file: &Change) -> bool {
    matches!(
        extension(file).as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg" | "avif"
    )
}

fn content_kind(profile: &Profile, file: &Change) -> Option<Kind> {
    if !is_markdown(file) {
        return None;
    }
    [Kind::Blog, Kind::Docs, Kind::Moments]
        .into_iter()
        .find(|kind| {
            let directory = Path::new(&profile.section(*kind).directory);
            Path::new(&file.path)
                .parent()
                .is_some_and(|parent| parent.starts_with(directory))
        })
}

fn label(text: &str) -> Option<String> {
    let text = text
        .split(|ch: char| ch.is_whitespace() || ch.is_control())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = text.char_indices();
    if let Some((end, _)) = chars.nth(160) {
        return Some(format!("{}…", &text[..end]));
    }
    (!text.is_empty()).then_some(text)
}

fn title(file: &Change, kind: Option<Kind>, body: &str, metadata: Option<&Value>) -> String {
    let field = |name| metadata?.get(name)?.as_str();
    field("title")
        .and_then(label)
        .or_else(|| level_one_heading(body))
        .or_else(|| {
            if kind != Some(Kind::Moments) {
                return None;
            }
            let date = field("date")?.trim().get(..10)?;
            NaiveDate::parse_from_str(date, "%Y-%m-%d")
                .ok()
                .map(|day| day.to_string())
        })
        .unwrap_or_else(|| filename(&file.path))
}

fn markdown_lines(body: &str) -> impl Iterator<Item = Option<&str>> {
    let mut fence = None;
    body.lines().map(move |line| {
        let trimmed = line.trim_start_matches(' ');
        let marker = trimmed.as_bytes().first().copied().unwrap_or_default();
        let run = trimmed.bytes().take_while(|byte| *byte == marker).count();
        let indented = line.len() - trimmed.len() > 3 || trimmed.starts_with('\t');
        let delimiter = !indented && matches!(marker, b'`' | b'~') && run >= 3;
        if let Some((opening, length)) = fence {
            if delimiter && marker == opening && run >= length && trimmed[run..].trim().is_empty() {
                fence = None;
            }
            return None;
        }
        if delimiter {
            fence = Some((marker, run));
        }
        (!indented && !delimiter).then_some(trimmed)
    })
}

fn level_one_heading(body: &str) -> Option<String> {
    let mut lines = markdown_lines(body).peekable();
    while let Some(line) = lines.next() {
        let Some(line) = line else { continue };
        if let Some(heading) = line
            .strip_prefix('#')
            .filter(|text| text.starts_with([' ', '\t']))
        {
            let heading = heading.trim_end();
            let suffix = heading.trim_end_matches('#');
            if let Some(title) = label(if suffix.ends_with([' ', '\t']) {
                suffix
            } else {
                heading
            }) {
                return Some(title);
            }
        }
        if !line.starts_with(['#', '>', '<'])
            && lines.peek().is_some_and(|next| {
                next.is_some_and(|next| {
                    let next = next.trim_end();
                    !next.is_empty() && next.bytes().all(|byte| byte == b'=')
                })
            })
        {
            if let Some(title) = label(line) {
                return Some(title);
            }
        }
    }
    None
}

fn references_image(links: &HashSet<String>, article: &Change, image: &Change) -> bool {
    let local = article
        .path
        .rsplit_once('/')
        .and_then(|(dir, _)| image.path.strip_prefix(dir)?.strip_prefix('/'));
    local.is_some_and(|path| links.contains(path) || links.contains(&format!("./{path}")))
        || image
            .path
            .strip_prefix("static/")
            .is_some_and(|path| links.contains(&format!("/{path}")))
}

fn image_links(body: &str) -> HashSet<String> {
    markdown_lines(body)
        .flatten()
        .filter_map(|line| {
            line.strip_prefix("![")?
                .split_once("](")?
                .1
                .trim_end()
                .strip_suffix(')')
        })
        .filter_map(|target| {
            let target = target.trim();
            if let Some(target) = target.strip_prefix('<') {
                target.strip_suffix('>')
            } else {
                (!target.contains(char::is_whitespace)).then_some(target)
            }
        })
        .map(|target| target.replace("%20", " "))
        .collect()
}
