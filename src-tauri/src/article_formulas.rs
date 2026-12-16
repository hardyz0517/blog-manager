use crate::{
    config::{self, Kind, Profile},
    content,
    process::{AppError, Result},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

const DOCUMENT_LIMIT: u64 = 2_000_000;
const SEPARATOR: &str = "&#8203;";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    text: String,
    revision: String,
    body_start: usize,
}

#[derive(Deserialize)]
pub struct Edit {
    start: usize,
    end: usize,
    replacement: String,
    #[serde(default, rename = "doubleEscaped")]
    double_escaped: bool,
}

fn revision(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

pub fn read(root: &Path, profile: &Profile, kind: Kind, path: &str) -> Result<Document> {
    let path = content::article_path(root, profile, kind, path)?;
    let text = content::read_small(&path, DOCUMENT_LIMIT)?;
    let body_start = body_start(&text)?;
    Ok(Document {
        revision: revision(&text),
        body_start: text[..body_start].encode_utf16().count(),
        text,
    })
}

fn valid_replacement(original: &str, edit: &Edit) -> bool {
    let delimiter = |open, close| {
        let body = original.strip_prefix(open)?.strip_suffix(close)?;
        if edit.double_escaped && body.ends_with('\\') {
            return None;
        }
        Some(body)
    };
    let replacement = edit.replacement.as_str();
    let inline = if edit.double_escaped {
        delimiter(r"\\(", r"\\)")
    } else {
        delimiter(r"\(", r"\)")
    };
    if let Some(body) = inline {
        let inner = replacement.strip_prefix(SEPARATOR).unwrap_or(replacement);
        let inner = inner.strip_suffix(SEPARATOR).unwrap_or(inner);
        return !body.trim().is_empty()
            && !body.contains(['\n', '\r'])
            && inner.strip_prefix('$').and_then(|s| s.strip_suffix('$')) == Some(body);
    }
    let block = if edit.double_escaped {
        delimiter(r"\\[", r"\\]")
    } else {
        delimiter(r"\[", r"\]")
    };
    let Some(body) = block else {
        return false;
    };
    let Some((before, rest)) = replacement.split_once("$$") else {
        return false;
    };
    let Some((inner, after)) = rest.rsplit_once("$$") else {
        return false;
    };
    let start = if body.starts_with(['\n', '\r']) {
        Some(inner)
    } else {
        strip_starting_newline(inner)
    };
    let inner = start.and_then(|s| {
        if body.ends_with(['\n', '\r']) {
            Some(s)
        } else {
            strip_ending_newline(s)
        }
    });
    let boundary = |s: &str| {
        s.is_empty()
            || strip_starting_newline(s)
                .is_some_and(|s| s.is_empty() || strip_starting_newline(s) == Some(""))
    };
    !body.trim().is_empty() && inner == Some(body) && boundary(before) && boundary(after)
}

fn strip_starting_newline(text: &str) -> Option<&str> {
    text.strip_prefix("\r\n")
        .or_else(|| text.strip_prefix(['\n', '\r']))
}

fn strip_ending_newline(text: &str) -> Option<&str> {
    text.strip_suffix("\r\n")
        .or_else(|| text.strip_suffix(['\n', '\r']))
}

fn body_start(text: &str) -> Result<usize> {
    let no_bom = text.strip_prefix('\u{feff}').unwrap_or(text);
    if !no_bom.starts_with("---") || no_bom.starts_with("----") {
        return Ok(text.len() - no_bom.len());
    }
    let mut rest = &no_bom[no_bom.find(['\n', '\r']).unwrap_or(no_bom.len())..];
    while let Some(line) = strip_starting_newline(rest) {
        let line_end = line.find(['\n', '\r']).unwrap_or(line.len());
        rest = &line[line_end..];
        if matches!(
            line[..line_end].trim_end_matches([' ', '\t']),
            "---" | "..."
        ) {
            return Ok(text.len() - strip_starting_newline(rest).unwrap_or(rest).len());
        }
    }
    Err(AppError::input("Front Matter 缺少结束分隔符"))
}

fn replace(text: &str, edits: &[Edit]) -> Result<String> {
    if edits.is_empty() {
        return Err(AppError::input("没有可转换的公式"));
    }
    let body_start = body_start(text)?;
    let mut updated = String::with_capacity(text.len());
    let mut cursor = 0;
    for edit in edits {
        let source = text
            .get(edit.start..edit.end)
            .filter(|_| edit.start >= cursor && edit.start >= body_start);
        let escaped = text.as_bytes().get(..edit.start).is_some_and(|prefix| {
            if edit.double_escaped {
                return prefix.ends_with(b"\\");
            }
            prefix
                .iter()
                .rev()
                .take_while(|&&byte| byte == b'\\')
                .count()
                % 2
                != 0
        });
        if escaped || !source.is_some_and(|source| valid_replacement(source, edit)) {
            return Err(AppError::input("公式预览已失效，请重新扫描"));
        }
        updated.push_str(&text[cursor..edit.start]);
        updated.push_str(&edit.replacement);
        cursor = edit.end;
    }
    updated.push_str(&text[cursor..]);
    Ok(updated)
}

pub fn apply(
    root: &Path,
    profile: &Profile,
    kind: Kind,
    name: &str,
    expected: &str,
    edits: &[Edit],
) -> Result<usize> {
    let path = content::article_path(root, profile, kind, name)?;
    let text = content::read_small(&path, DOCUMENT_LIMIT)?;
    let changed = || AppError::new("changed", "文章已在外部修改，请保存并重新扫描");
    if revision(&text) != expected {
        return Err(changed());
    }
    let updated = replace(&text, edits)?;
    config::atomic_write_checked(&path, updated.as_bytes(), || {
        let current = content::article_path(root, profile, kind, name).map_err(|_| changed())?;
        if current != path
            || content::read_small(&current, DOCUMENT_LIMIT).map_err(|_| changed())? != text
        {
            return Err(changed());
        }
        Ok(())
    })?;
    Ok(edits.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf, process::Command};

    fn repository() -> (tempfile::TempDir, PathBuf, Profile) {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        for section in ["blog", "docs", "moments"] {
            fs::create_dir(root.join(section)).unwrap();
        }
        let profile = Profile::load(&root).unwrap();
        (directory, root, profile)
    }

    #[test]
    fn doubled_delimiters_require_the_matching_edit_type_and_preserve_row_breaks() {
        let body = r"\begin{aligned} a &= b \\[2pt] c &= d \\ e &= f \end{aligned}";
        let formula = format!("\\\\[{body}\\\\]");
        let text = format!("钠\r\n{formula}\r\n");
        let replacement = format!("$$\r\n{body}\r\n$$");
        let mut edit = edit(&text, &formula, &replacement);
        assert!(replace(&text, std::slice::from_ref(&edit)).is_err());
        edit.double_escaped = true;
        assert_eq!(
            replace(&text, std::slice::from_ref(&edit)).unwrap(),
            format!("钠\r\n{replacement}\r\n")
        );
        edit.replacement = replacement.replace(r"\\[2pt]", r"\[2pt]");
        assert!(replace(&text, &[edit]).is_err());
    }

    fn edit(text: &str, formula: &str, replacement: &str) -> Edit {
        let start = text.find(formula).unwrap();
        Edit {
            start,
            end: start + formula.len(),
            replacement: replacement.into(),
            double_escaped: false,
        }
    }

    #[test]
    fn only_updates_the_current_article_and_leaves_the_git_index_untouched() {
        let (_directory, root, profile) = repository();
        let git = |args: &[&str]| {
            let result = Command::new("git")
                .current_dir(&root)
                .args(args)
                .output()
                .unwrap();
            assert!(result.status.success());
            String::from_utf8(result.stdout)
                .unwrap()
                .trim_end()
                .to_owned()
        };
        git(&["init", "--quiet"]);
        let name = "docs/fixture.mdx";
        let front = "\u{feff}---\r\ntitle: 数学\r\nexample: '\\(metadata\\)'\r\n---\r\n";
        let original = format!("{front}中文🧪\\(x_1\\)\r\n\\[2n^2\\]\r\n");
        fs::write(root.join(name), &original).unwrap();
        fs::write(root.join("blog/other.md"), r"\(other\)").unwrap();
        git(&["add", "--", name, "blog/other.md"]);
        let index = git(&["ls-files", "--stage"]);
        let saved = read(&root, &profile, Kind::Docs, name).unwrap();
        assert_eq!(saved.body_start, front.encode_utf16().count());
        let edits = [
            edit(&original, r"\(x_1\)", "$x_1$"),
            edit(&original, r"\[2n^2\]", "$$\r\n2n^2\r\n$$"),
        ];
        assert_eq!(
            apply(&root, &profile, Kind::Docs, name, &saved.revision, &edits).unwrap(),
            2
        );
        assert_eq!(
            fs::read_to_string(root.join(name)).unwrap(),
            format!("{front}中文🧪$x_1$\r\n$$\r\n2n^2\r\n$$\r\n")
        );
        assert_eq!(
            fs::read_to_string(root.join("blog/other.md")).unwrap(),
            r"\(other\)"
        );
        assert_eq!(git(&["diff", "--name-only"]), name);
        assert_eq!(git(&["ls-files", "--stage"]), index);
    }

    #[test]
    fn rejects_changed_files_wrong_sections_and_invalid_edits() {
        let (_directory, root, profile) = repository();
        let name = "blog/fixture.md";
        let path = root.join(name);
        let original = "---\nexample: '\\(metadata\\)'\n---\n\\(x\\)";
        fs::write(&path, original).unwrap();
        let saved = read(&root, &profile, Kind::Blog, name).unwrap();
        assert!(read(&root, &profile, Kind::Docs, name).is_err());
        assert!(read(&root, &profile, Kind::Moments, name).is_err());
        assert!(read(&root, &profile, Kind::Docs, "../fixture.md").is_err());
        for edits in [
            vec![],
            vec![edit(original, r"\(metadata\)", "$metadata$")],
            vec![edit(original, r"\(x\)", "$y$")],
        ] {
            assert!(apply(&root, &profile, Kind::Blog, name, &saved.revision, &edits).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
        }
        let changed = format!("{original}\n外部编辑");
        fs::write(&path, &changed).unwrap();
        let error = apply(
            &root,
            &profile,
            Kind::Blog,
            name,
            &saved.revision,
            &[edit(original, r"\(x\)", "$x$")],
        )
        .unwrap_err();
        assert_eq!(error.code, "changed");
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
    }

    #[cfg(windows)]
    #[test]
    fn a_failed_atomic_replacement_keeps_the_original_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_directory, root, profile) = repository();
        let name = "blog/locked.md";
        let path = root.join(name);
        let original = r"\(x\)";
        fs::write(&path, original).unwrap();
        let document = read(&root, &profile, Kind::Blog, name).unwrap();
        let _held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let error = apply(
            &root,
            &profile,
            Kind::Blog,
            name,
            &document.revision,
            &[edit(original, original, "$x$")],
        )
        .unwrap_err();
        assert_eq!(error.code, "io");
        assert_eq!(fs::read_to_string(path).unwrap(), original);
        assert_eq!(fs::read_dir(root.join("blog")).unwrap().count(), 1);
    }
}
