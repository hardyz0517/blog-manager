use crate::{
    config,
    git::Repo,
    process::{self, AppError, Result},
};
use notify::{
    event::{MetadataKind, ModifyKind},
    Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    io::{Seek, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

const MAX_PATHS: usize = 512;

#[derive(Default)]
struct Pending {
    paths: BTreeSet<String>,
    all: bool,
    git: bool,
}

#[derive(Clone, Serialize)]
pub struct GitChange {
    root: PathBuf,
    paths: Vec<String>,
    all: bool,
}

struct Directories {
    root: PathBuf,
    git: PathBuf,
    common: PathBuf,
}

impl Directories {
    fn record(&self, event: notify::Result<Event>, pending: &mut Pending) {
        let Ok(event) = event else {
            pending.all = true;
            return;
        };
        if event.need_rescan() {
            pending.all = true;
        }
        if matches!(
            event.kind,
            EventKind::Access(_)
                | EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime))
        ) {
            return;
        }
        for path in event.paths {
            if let Ok(relative) = path.strip_prefix(&self.git) {
                pending.git |= relevant_metadata(relative);
            } else if let Ok(relative) = path.strip_prefix(&self.common) {
                pending.git |= relevant_metadata(relative);
            } else if path == self.root || path == self.root.join(".git") {
                pending.all = true;
            } else if !pending.all {
                if let Ok(relative) = config::relative(&self.root, &path) {
                    pending.paths.insert(relative);
                    if pending.paths.len() > MAX_PATHS {
                        pending.paths.clear();
                        pending.all = true;
                    }
                }
            }
        }
    }
}

fn relevant_metadata(path: &Path) -> bool {
    let top = path
        .components()
        .next()
        .and_then(|part| part.as_os_str().to_str());
    if path.extension().is_some_and(|ext| ext == "lock") {
        return false;
    }
    matches!(
        top,
        None | Some(
            "HEAD"
                | "refs"
                | "packed-refs"
                | "reftable"
                | "config"
                | "config.worktree"
                | "index"
                | "MERGE_HEAD"
                | "MERGE_MSG"
                | "MERGE_AUTOSTASH"
                | "REBASE_HEAD"
                | "CHERRY_PICK_HEAD"
                | "REVERT_HEAD"
                | "rebase-merge"
                | "rebase-apply"
                | "sequencer"
                | "BISECT_START"
        )
    ) || path == Path::new("info/exclude")
}

fn watch_error(error: notify::Error) -> AppError {
    AppError::new("watch", error.to_string())
}

pub fn start(
    repo: &Repo<'_>,
    emit: impl Fn(GitChange) + Send + 'static,
) -> Result<RecommendedWatcher> {
    let paths = repo.run(&[
        "rev-parse",
        "--path-format=absolute",
        "--git-dir",
        "--git-common-dir",
    ])?;
    let mut paths = paths.lines().map(|path| Path::new(path).canonicalize());
    let missing = || AppError::new("watch", "无法识别 Git 元数据目录");
    let directories = Arc::new(Directories {
        root: repo.root.to_owned(),
        git: paths.next().ok_or_else(missing)??,
        common: paths.next().ok_or_else(missing)??,
    });
    let pending = Arc::new(Mutex::new(Pending::default()));
    let (wake, events) = mpsc::sync_channel(1);
    let mut watcher = RecommendedWatcher::new(
        {
            let directories = Arc::clone(&directories);
            let pending = Arc::clone(&pending);
            move |event| {
                if let Ok(mut pending) = pending.lock() {
                    directories.record(event, &mut pending);
                    if pending.all || pending.git || !pending.paths.is_empty() {
                        let _ = wake.try_send(());
                    }
                }
            }
        },
        Config::default().with_follow_symlinks(false),
    )
    .map_err(watch_error)?;
    watcher
        .watch(&directories.root, RecursiveMode::Recursive)
        .map_err(watch_error)?;
    // A linked worktree can place the index and HEAD outside the worktree root.
    for path in BTreeSet::from([&directories.git, &directories.common]) {
        if !path.starts_with(&directories.root) {
            watcher
                .watch(path, RecursiveMode::NonRecursive)
                .map_err(watch_error)?;
            for name in ["refs", "reftable"] {
                let refs = path.join(name);
                if refs.is_dir() {
                    watcher
                        .watch(&refs, RecursiveMode::Recursive)
                        .map_err(watch_error)?;
                }
            }
        }
    }
    let tools = repo.tools.to_owned();
    thread::Builder::new()
        .name("blogmanager-git-watch".into())
        .spawn(move || {
            while events.recv().is_ok() {
                thread::sleep(Duration::from_millis(450));
                let Ok(mut pending) = pending.lock() else {
                    break;
                };
                while events.try_recv().is_ok() {}
                let changes = std::mem::take(&mut *pending);
                drop(pending);
                let paths = if changes.all {
                    Vec::new()
                } else {
                    watched_paths(&tools, &directories.root, changes.paths)
                };
                if changes.all || changes.git || !paths.is_empty() {
                    emit(GitChange {
                        root: directories.root.clone(),
                        paths,
                        all: changes.all,
                    });
                }
            }
        })?;
    Ok(watcher)
}

fn watched_paths(tools: &Path, root: &Path, paths: BTreeSet<String>) -> Vec<String> {
    let ignored = ignored_paths(tools, root, &paths).unwrap_or_default();
    paths
        .into_iter()
        .filter(|path| !ignored.contains(path))
        .collect()
}

fn ignored_paths(tools: &Path, root: &Path, paths: &BTreeSet<String>) -> Result<BTreeSet<String>> {
    if paths.is_empty() {
        return Ok(BTreeSet::new());
    }
    // Git honors the index here, including tracked paths matched by ignore rules.
    let mut input = tempfile::tempfile()?;
    for path in paths {
        input.write_all(b"./")?;
        input.write_all(path.as_bytes())?;
        input.write_all(&[0])?;
    }
    input.rewind()?;
    let output = process::git_command(tools, root, None)?
        .env_remove("GIT_LITERAL_PATHSPECS")
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::from(input))
        .output()?;
    Ok(String::from_utf8_lossy(&output.stdout)
        .split_terminator('\0')
        .filter_map(|path| path.strip_prefix("./"))
        .map(str::to_owned)
        .collect())
}
