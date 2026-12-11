use super::{check_hash, image, ConflictKind, Operation, Repo};
use crate::{
    config,
    process::{AppError, Result},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path};

const LIMIT: u64 = 2_000_000;

#[derive(Clone, PartialEq, Eq)]
struct Entry {
    mode: String,
    object: String,
}

impl Entry {
    fn file(&self) -> bool {
        matches!(self.mode.as_str(), "100644" | "100755")
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Side {
    present: bool,
    text: Option<String>,
    image: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictView {
    kind: ConflictKind,
    version: String,
    base: Side,
    current: Side,
    incoming: Side,
    document: Option<Document>,
    can_choose_file: bool,
    can_stage: bool,
    notice: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    blocks: Vec<Block>,
    tail: String,
}

#[derive(Serialize)]
struct Block {
    before: String,
    raw: String,
    current: String,
    incoming: String,
    base: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Resolution {
    Text { content: String },
    Current,
    Incoming,
    Stage,
}

struct Snapshot {
    version: String,
    kind: ConflictKind,
    entries: [Option<Entry>; 3],
    working: Option<Vec<u8>>,
    marker_size: usize,
    binary_attribute: bool,
    can_resolve: bool,
    notice: Option<&'static str>,
}

impl Repo<'_> {
    fn conflict_snapshot(&self, path: &str) -> Result<Snapshot> {
        let index = self.bytes(&["ls-files", "--unmerged", "-z", "--", path])?;
        let entries = unmerged(&index, path)?;
        let kind = match entries.each_ref().map(Option::is_some) {
            [true, false, false] => ConflictKind::DD,
            [false, true, false] => ConflictKind::AU,
            [true, true, false] => ConflictKind::UD,
            [false, false, true] => ConflictKind::UA,
            [true, false, true] => ConflictKind::DU,
            [false, true, true] => ConflictKind::AA,
            [true, true, true] => ConflictKind::UU,
            _ => return Err(changed()),
        };
        let mut digest = Sha256::new();
        digest.update(&index);
        let operation = self.operation()?;
        let notice = if operation != Operation::Merge {
            Some("请在外部 Git 客户端处理此操作的冲突。")
        } else {
            let (version, parents, _) = self.merge_metadata()?;
            digest.update(version.as_bytes());
            if entries.iter().flatten().any(|entry| !entry.file()) {
                Some("链接、子模块或文件类型冲突请在外部 Git 客户端处理。")
            } else if parents.len() != 1
                || !matches!(
                    kind,
                    ConflictKind::UU | ConflictKind::AA | ConflictKind::UD | ConflictKind::DU
                )
                || !self.simple_merge_path(path, &parents[0], &entries)?
            {
                Some("涉及路径变化、多个合并源或复杂索引状态，请在外部 Git 客户端处理。")
            } else {
                None
            }
        };
        let mut snapshot = Snapshot {
            version: String::new(),
            kind,
            entries,
            working: None,
            marker_size: 7,
            binary_attribute: false,
            can_resolve: false,
            notice,
        };
        if snapshot.notice.is_some() {
            return Ok(snapshot);
        }
        let Ok(full) = config::confined(self.root, path) else {
            snapshot.notice = Some("路径包括链接或无法安全访问，请在外部编辑器处理。");
            return Ok(snapshot);
        };
        let attrs = self.bytes(&[
            "check-attr",
            "-z",
            "conflict-marker-size",
            "working-tree-encoding",
            "diff",
            "merge",
            "--",
            path,
        ])?;
        let values = std::str::from_utf8(&attrs)
            .unwrap_or_default()
            .split_terminator('\0')
            .collect::<Vec<_>>();
        let marker = values.get(2).copied();
        snapshot.binary_attribute = values.get(8) == Some(&"unset")
            || matches!(values.get(11).copied(), Some("unset" | "binary"));
        snapshot.marker_size = match marker {
            Some("unspecified" | "set" | "unset") => 7,
            Some(value) => match value.parse::<usize>() {
                Ok(size @ 1..=1024) => size,
                _ => {
                    snapshot.notice = Some("无法识别 Git 冲突标记长度，请在外部编辑器处理。");
                    return Ok(snapshot);
                }
            },
            None => return Err(AppError::new("conflict", "无法读取冲突文件的 Git 属性。")),
        };
        if !matches!(
            values.get(5).copied(),
            Some("unspecified" | "unset" | "UTF-8" | "utf-8")
        ) {
            snapshot.notice = Some("此文件使用自定义工作区编码，请在外部编辑器处理。");
            return Ok(snapshot);
        }
        let working = match read_file(&full) {
            Ok(data) => data,
            Err(error) if error.code == "unsupported" => {
                snapshot.notice = Some("文件过大或类型特殊，请在外部编辑器处理。");
                return Ok(snapshot);
            }
            Err(error) => return Err(error),
        };
        digest.update(attrs);
        if let Some(data) = &working {
            digest.update([1]);
            digest.update(data);
        } else {
            digest.update([0]);
        }
        snapshot.working = working;
        snapshot.version = format!("{:x}", digest.finalize());
        snapshot.can_resolve = true;
        Ok(snapshot)
    }

    fn simple_merge_path(
        &self,
        path: &str,
        parent: &str,
        entries: &[Option<Entry>; 3],
    ) -> Result<bool> {
        let base = self.run(&["merge-base", "--all", "HEAD", parent])?;
        if check_hash(&base).is_err() {
            return Ok(false);
        }
        for (tree, expected) in [base.as_str(), "HEAD", parent].into_iter().zip(entries) {
            let listing = self.bytes(&["ls-tree", "-z", tree, "--", path])?;
            let entry = std::str::from_utf8(&listing)
                .ok()
                .and_then(|line| line.split_once('\t'))
                .filter(|(_, filename)| filename.strip_suffix('\0') == Some(path))
                .and_then(|(header, _)| {
                    let mut fields = header.split_whitespace();
                    let mode = fields.next()?;
                    fields.next()?;
                    Some(Entry {
                        mode: mode.into(),
                        object: fields.next()?.into(),
                    })
                });
            if &entry != expected {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn side(&self, entry: Option<&Entry>) -> Result<Side> {
        let Some(entry) = entry else {
            return Ok(Side::default());
        };
        let mut side = Side {
            present: true,
            ..Side::default()
        };
        if entry.file()
            && self
                .run(&["cat-file", "-s", &entry.object])?
                .parse::<u64>()
                .is_ok_and(|size| size <= LIMIT)
        {
            let data = self.bytes(&["cat-file", "blob", &entry.object])?;
            if let Some(value) = as_text(&data) {
                side.text = Some(value.into());
            } else {
                side.image = image(data);
            }
        }
        Ok(side)
    }

    pub fn conflict(&self, path: &str) -> Result<ConflictView> {
        let snapshot = self.conflict_snapshot(path)?;
        let [base, current, incoming] = snapshot.entries.each_ref().map(Option::as_ref);
        let (base, current, incoming) =
            (self.side(base)?, self.side(current)?, self.side(incoming)?);
        let working = snapshot.working.as_deref().and_then(as_text);
        let document = working
            .filter(|_| !snapshot.binary_attribute)
            .and_then(|text| parse_document(text, snapshot.marker_size).ok());
        let can_stage =
            snapshot.can_resolve && document.as_ref().is_some_and(|doc| doc.blocks.is_empty());
        let binary = snapshot.binary_attribute
            || [&current, &incoming]
                .iter()
                .any(|side| side.image.is_some())
            || snapshot.working.as_ref().is_some_and(|data| {
                data.contains(&0)
                    && !data.starts_with(&[0xFF, 0xFE])
                    && !data.starts_with(&[0xFE, 0xFF])
            });
        let can_choose_file = snapshot.can_resolve
            && (binary || matches!(snapshot.kind, ConflictKind::DU | ConflictKind::UD));
        let notice = snapshot.notice.or_else(|| {
            (document.is_none() && !can_choose_file)
                .then_some("工作区文件缺失、编码不受支持或冲突标记无法识别，请在外部编辑器处理。")
        });
        Ok(ConflictView {
            kind: snapshot.kind,
            version: snapshot.version,
            base,
            current,
            incoming,
            document,
            can_choose_file,
            can_stage,
            notice,
        })
    }

    pub fn resolve_conflict(
        &self,
        path: &str,
        version: &str,
        resolution: Resolution,
    ) -> Result<()> {
        let view = self.conflict(path)?;
        if !view.version.eq(version) || version.is_empty() {
            return Err(changed());
        }
        match resolution {
            Resolution::Text { content } => {
                if view.document.is_none()
                    || content.len() as u64 > LIMIT
                    || as_text(content.as_bytes()).is_none()
                {
                    return Err(AppError::input("合并结果必须是 2 MB 以内的 UTF-8 文本。"));
                }
                let snapshot = self.conflict_snapshot(path)?;
                if snapshot.version != version {
                    return Err(changed());
                }
                if !parse_document(&content, snapshot.marker_size)
                    .is_ok_and(|doc| doc.blocks.is_empty())
                {
                    return Err(AppError::input("合并结果仍有疑似冲突标记，请先处理。"));
                }
                config::atomic_write(&config::confined(self.root, path)?, content.as_bytes())?;
            }
            Resolution::Current | Resolution::Incoming => {
                if !view.can_choose_file {
                    return Err(AppError::input("此冲突请逐块处理，或使用外部编辑器。"));
                }
                let current = matches!(resolution, Resolution::Current);
                let present = if current {
                    view.current.present
                } else {
                    view.incoming.present
                };
                if self.conflict_snapshot(path)?.version != version {
                    return Err(changed());
                }
                if !present {
                    self.run(&["rm", "-f", "--", path])?;
                    return Ok(());
                }
                let choice = if current { "--ours" } else { "--theirs" };
                self.run(&["restore", choice, "--worktree", "--", path])?;
            }
            Resolution::Stage => {
                if !view.can_stage {
                    return Err(AppError::input(
                        "文件仍有冲突标记或需要在外部 Git 客户端标记为已解决。",
                    ));
                }
                if self.conflict_snapshot(path)?.version != version {
                    return Err(changed());
                }
            }
        }
        // A failed add leaves the saved worktree result available for a retry.
        self.run(&["add", "--", path])?;
        Ok(())
    }
}

fn changed() -> AppError {
    AppError::new(
        "changed",
        "合并状态、暂存区或文件已在外部变化。请检查最新内容后重试。",
    )
}

fn unmerged(raw: &[u8], path: &str) -> Result<[Option<Entry>; 3]> {
    let bad = || AppError::new("conflict", "无法读取冲突文件的 Git 索引。");
    let mut entries = [None, None, None];
    for row in std::str::from_utf8(raw)
        .map_err(|_| bad())?
        .split_terminator('\0')
    {
        let (header, listed) = row.split_once('\t').ok_or_else(bad)?;
        let mut fields = header.split_whitespace();
        let mode = fields.next().ok_or_else(bad)?;
        let object = fields.next().ok_or_else(bad)?;
        let stage: usize = fields
            .next()
            .and_then(|value| value.parse().ok())
            .ok_or_else(bad)?;
        check_hash(object)?;
        if listed != path || !(1..=3).contains(&stage) || entries[stage - 1].is_some() {
            return Err(bad());
        }
        entries[stage - 1] = Some(Entry {
            mode: mode.into(),
            object: object.into(),
        });
    }
    Ok(entries)
}

fn read_file(path: &Path) -> Result<Option<Vec<u8>>> {
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let too_large = || AppError::new("unsupported", "冲突文件过大或类型不受支持。");
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(too_large());
    }
    let mut data = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > LIMIT {
        return Err(too_large());
    }
    Ok(Some(data))
}

fn as_text(data: &[u8]) -> Option<&str> {
    if data.contains(&0) {
        return None;
    }
    std::str::from_utf8(data).ok()
}

// Only parse ranges produced by Git. Each replacement retains the original bytes outside its range.
fn parse_document(text: &str, size: usize) -> std::result::Result<Document, ()> {
    let mut offset = usize::from(text.starts_with('\u{feff}')) * '\u{feff}'.len_utf8();
    let mut blocks = Vec::new();
    let mut tail = 0;
    let mut start = None;
    let mut ancestor = None;
    let mut separator = None;
    for line in text[offset..].split_inclusive('\n') {
        let end = offset + line.len();
        let marker = line.trim_end_matches(['\r', '\n']);
        let first = marker.as_bytes().first().copied().unwrap_or_default();
        if matches!(first, b'<' | b'|' | b'=' | b'>') {
            let n = marker.bytes().take_while(|byte| *byte == first).count();
            let label = &marker[n..];
            let shaped = if first == b'=' {
                label.is_empty()
            } else {
                label.is_empty() || label.starts_with(' ')
            };
            if shaped && n >= size.min(7) && (first != b'=' || start.is_some()) {
                if n != size {
                    return Err(());
                }
                match (first, start, ancestor, separator) {
                    (b'<', None, _, _) => start = Some((offset, end)),
                    (b'|', Some(_), None, None) => ancestor = Some((offset, end)),
                    (b'=', Some(_), _, None) => separator = Some((offset, end)),
                    (b'>', Some((begin, current_start)), base, Some((middle, incoming_start))) => {
                        blocks.push(Block {
                            before: text[tail..begin].into(),
                            raw: text[begin..end].into(),
                            current: text[current_start..base.map_or(middle, |(start, _)| start)]
                                .into(),
                            incoming: text[incoming_start..offset].into(),
                            base: base.map(|(_, start)| text[start..middle].into()),
                        });
                        tail = end;
                        start = None;
                        ancestor = None;
                        separator = None;
                    }
                    _ => return Err(()),
                }
            }
        }
        offset = end;
    }
    if start.is_some() {
        return Err(());
    }
    Ok(Document {
        blocks,
        tail: text[tail..].into(),
    })
}
