use crate::{
    commit_message,
    config::{self, FetchRecord, Profile, Proxy},
    process::{self, git, text, AppError, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

mod conflict;
pub use conflict::Resolution;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) enum FileState {
    #[serde(rename = ".")]
    Clean,
    #[serde(rename = "A")]
    Added,
    #[serde(rename = "M")]
    Modified,
    #[serde(rename = "D")]
    Deleted,
    #[serde(rename = "R")]
    Renamed,
    #[serde(rename = "C")]
    Copied,
    #[serde(rename = "T")]
    TypeChanged,
    #[serde(rename = "?")]
    Untracked,
    #[serde(rename = "!")]
    Ignored,
    #[serde(rename = "unknown")]
    Unknown,
}

impl FileState {
    fn from_code(code: u8) -> Self {
        match code {
            b'.' => Self::Clean,
            b'A' => Self::Added,
            b'M' => Self::Modified,
            b'D' => Self::Deleted,
            b'R' => Self::Renamed,
            b'C' => Self::Copied,
            b'T' => Self::TypeChanged,
            b'?' => Self::Untracked,
            b'!' => Self::Ignored,
            _ => Self::Unknown,
        }
    }

    fn tracked_change(self) -> bool {
        !matches!(self, Self::Clean | Self::Untracked | Self::Ignored)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ConflictKind {
    DD,
    AU,
    UD,
    UA,
    DU,
    AA,
    UU,
    #[serde(rename = "unknown")]
    Unknown,
}

impl ConflictKind {
    fn from_xy(xy: &str) -> Self {
        match xy {
            "DD" => Self::DD,
            "AU" => Self::AU,
            "UD" => Self::UD,
            "UA" => Self::UA,
            "DU" => Self::DU,
            "AA" => Self::AA,
            "UU" => Self::UU,
            _ => Self::Unknown,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Submodule {
    commit_changed: bool,
    modified: bool,
    untracked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub(crate) path: String,
    pub(crate) old_path: Option<String>,
    pub(crate) index: FileState,
    worktree: FileState,
    conflict: Option<ConflictKind>,
    submodule: Option<Submodule>,
    symlink: bool,
    staged: Option<Stats>,
    unstaged: Option<Stats>,
    index_revision: Option<String>,
    #[serde(skip)]
    index_blob: Option<String>,
}
#[derive(Clone, Serialize)]
pub struct Stats {
    added: Option<u64>,
    deleted: Option<u64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    branch: String,
    head: Option<String>,
    upstream: Option<String>,
    remote_url: Option<String>,
    publish_branch: String,
    ahead: Option<u64>,
    behind: Option<u64>,
    remote_tip: Option<String>,
    last_fetch: Option<String>,
    operation: Operation,
    merge: Option<MergeState>,
    relation: RemoteRelation,
    fetch_unavailable: bool,
    default_commit_message: Option<String>,
    changes: Vec<Change>,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Normal,
    Merge,
    Rebase,
    CherryPick,
    Revert,
    Am,
    Sequencer,
    Bisect,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RemoteRelation {
    Unknown,
    Synced,
    Ahead,
    Behind,
    Diverged,
    NoUpstream,
    Unavailable,
}

#[derive(Serialize)]
struct MergeState {
    version: String,
    message: String,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    branch: String,
    head: Option<String>,
    tree: String,
}
#[derive(Serialize)]
pub struct ReviewFiles {
    review: Review,
    files: Vec<Change>,
}
#[derive(Serialize)]
pub struct Patch {
    text: String,
    notice: Option<&'static str>,
    before: Option<String>,
    after: Option<String>,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layer {
    Index,
    Worktree,
    Untracked,
}
#[derive(Clone, Serialize)]
pub struct Commit {
    hash: String,
    author: String,
    date: String,
    subject: String,
}
#[derive(Serialize)]
pub struct History {
    local: Vec<Commit>,
    outgoing: Vec<Commit>,
    incoming: Vec<Commit>,
}

pub struct Repo<'a> {
    pub root: &'a Path,
    pub tools: &'a Path,
}

impl Repo<'_> {
    pub fn run(&self, args: &[&str]) -> Result<String> {
        Ok(text(self.bytes(args)?))
    }
    fn bytes(&self, args: &[&str]) -> Result<Vec<u8>> {
        git(self.tools, self.root, args, None)
    }
    pub fn network(&self, args: &[&str], proxy: &Proxy) -> Result<String> {
        Ok(text(git(self.tools, self.root, args, Some(proxy))?))
    }

    fn head(&self) -> Option<String> {
        self.run(&["rev-parse", "--verify", "HEAD"]).ok()
    }
    fn ahead_behind(&self, head: &str, tip: &str) -> Result<(u64, u64)> {
        let counts = self.run(&[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{head}...{tip}"),
        ])?;
        counts
            .split_once('\t')
            .and_then(|(ahead, behind)| Some((ahead.parse().ok()?, behind.parse().ok()?)))
            .ok_or_else(|| AppError::new("git", "无法读取本地与远端的提交差异"))
    }
    fn branch_ref(&self) -> Result<String> {
        self.run(&["symbolic-ref", "-q", "HEAD"])
    }
    fn git_paths<const N: usize>(&self, names: [&str; N]) -> Result<[PathBuf; N]> {
        let mut args = vec!["rev-parse", "--path-format=absolute"];
        for name in names {
            args.extend(["--git-path", name]);
        }
        self.run(&args)?
            .lines()
            .map(PathBuf::from)
            .collect::<Vec<_>>()
            .try_into()
            .map_err(|_| AppError::new("git", "无法定位 Git 操作元数据"))
    }

    fn operation(&self) -> Result<Operation> {
        // A rebase using --rebase-merges can itself leave MERGE_HEAD.
        let markers = [
            ("rebase-merge", Operation::Rebase),
            ("rebase-apply/applying", Operation::Am),
            ("rebase-apply", Operation::Rebase),
            ("CHERRY_PICK_HEAD", Operation::CherryPick),
            ("REVERT_HEAD", Operation::Revert),
            ("MERGE_HEAD", Operation::Merge),
            ("sequencer", Operation::Sequencer),
            ("BISECT_START", Operation::Bisect),
        ];
        Ok(self
            .git_paths(markers.map(|(name, _)| name))?
            .into_iter()
            .zip(markers)
            .find(|(path, _)| path.exists())
            .map_or(Operation::Normal, |(_, (_, operation))| operation))
    }
    pub fn ready(&self) -> Result<()> {
        if self.operation()? != Operation::Normal {
            return Err(AppError::new(
                "gitOperation",
                "仓库有 Git 操作正在进行，请先处理当前操作。",
            ));
        }
        if !self.bytes(&["ls-files", "--unmerged", "-z"])?.is_empty() {
            return Err(AppError::new(
                "conflict",
                "暂存区存在合并冲突，请先解决冲突",
            ));
        }
        Ok(())
    }

    fn normal_merge_options(profile: &Profile) -> String {
        format!("branch.{}.mergeOptions=", profile.branch)
    }
    pub fn remote_url(&self, remote: &str) -> Option<String> {
        self.run(&["remote", "get-url", "--", remote])
            .ok()
            .map(|url| match url::Url::parse(&url) {
                Ok(mut parsed) if matches!(parsed.scheme(), "http" | "https") => {
                    let _ = parsed.set_username("");
                    let _ = parsed.set_password(None);
                    parsed.set_query(None);
                    parsed.set_fragment(None);
                    parsed.into()
                }
                _ => url,
            })
    }

    pub fn remote_tip(&self, profile: &Profile) -> Option<String> {
        self.run(&[
            "show-ref",
            "--verify",
            "--hash",
            "--",
            &tracking_ref(profile),
        ])
        .ok()
    }

    pub fn status(&self, profile: &Profile, fetched: Option<&FetchRecord>) -> Result<Status> {
        let raw = self.bytes(&[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ])?;
        let mut changes = parse_status(&raw)?;
        changes.retain(|file| file.worktree != FileState::Ignored);
        let diff = [
            "--numstat",
            "-z",
            "-C",
            "--diff-filter=u",
            "--no-ext-diff",
            "--no-textconv",
        ];
        if changes.iter().any(|c| c.index.tracked_change()) {
            let staged = numstat(
                &self.bytes(&[&["--no-optional-locks", "diff", "--cached"][..], &diff].concat())?,
            );
            for change in &mut changes {
                if change.index.tracked_change() {
                    change.staged = staged.get(&change.path).cloned();
                }
            }
        }
        if changes.iter().any(|c| c.worktree.tracked_change()) {
            let unstaged =
                numstat(&self.bytes(&[&["--no-optional-locks", "diff"][..], &diff].concat())?);
            for change in &mut changes {
                if change.worktree.tracked_change() {
                    change.unstaged = unstaged.get(&change.path).cloned();
                }
            }
        }
        let local = self.branch_ref().ok();
        let branch = local
            .as_deref()
            .and_then(|v| v.strip_prefix("refs/heads/"))
            .unwrap_or("游离 HEAD")
            .to_owned();
        let upstream = self
            .run(&[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{upstream}",
            ])
            .ok();
        let head = self.head();
        let record = fetched.filter(|record| record.remote == profile.remote);
        let remote_tip = self.remote_tip(profile);
        let (ahead, behind) = match (head.as_deref(), remote_tip.as_deref()) {
            (Some(head), Some(tip)) if head == tip => (Some(0), Some(0)),
            (Some(head), Some(tip)) => {
                let (ahead, behind) = self.ahead_behind(head, tip)?;
                (Some(ahead), Some(behind))
            }
            (Some(_), None) if record.is_some() => (
                Some(
                    self.run(&["rev-list", "--count", "HEAD"])?
                        .parse()
                        .unwrap_or_default(),
                ),
                Some(0),
            ),
            (None, Some(tip)) => (
                Some(0),
                self.run(&["rev-list", "--count", tip])?.parse().ok(),
            ),
            _ => (None, None),
        };
        let operation = self.operation()?;
        let merge = if operation == Operation::Merge {
            let (version, _, message) = self.merge_metadata()?;
            Some(MergeState { version, message })
        } else {
            None
        };
        let default_commit_message =
            if operation == Operation::Normal && !changes.iter().any(|c| c.conflict.is_some()) {
                commit_message::suggest(
                    profile,
                    changes.iter().filter(|c| c.index.tracked_change()),
                    |file| self.markdown_blob(file.index_blob.as_deref()?),
                )
            } else {
                None
            };
        let remote_url = self.remote_url(&profile.remote);
        let relation = match (remote_url.is_some(), remote_tip.is_some(), ahead, behind) {
            (false, _, _, _) => RemoteRelation::Unavailable,
            (_, false, _, _) if record.is_some() => RemoteRelation::NoUpstream,
            (_, true, Some(0), Some(0)) => RemoteRelation::Synced,
            (_, true, Some(_), Some(0)) => RemoteRelation::Ahead,
            (_, true, Some(0), Some(_)) => RemoteRelation::Behind,
            (_, true, Some(_), Some(_)) => RemoteRelation::Diverged,
            _ => RemoteRelation::Unknown,
        };
        Ok(Status {
            branch,
            head,
            upstream,
            remote_url,
            publish_branch: format!("{}/{}", profile.remote, profile.branch),
            ahead,
            behind,
            remote_tip,
            last_fetch: record.map(|record| record.timestamp.clone()),
            operation,
            merge,
            relation,
            fetch_unavailable: false,
            default_commit_message,
            changes,
        })
    }

    pub fn status_with_fetch_error(
        &self,
        profile: &Profile,
        fetched: Option<&FetchRecord>,
        unavailable: bool,
    ) -> Result<Status> {
        let mut status = self.status(profile, fetched)?;
        status.fetch_unavailable = unavailable;
        Ok(status)
    }

    pub fn fetch(&self, profile: &Profile, proxy: &Proxy) -> Result<FetchRecord> {
        let prefix = format!("refs/remotes/{}/", profile.remote);
        self.network(
            &[
                "fetch",
                "--prune",
                "--no-tags",
                "--no-recurse-submodules",
                "--",
                &profile.remote,
                &format!("+refs/heads/*:{prefix}*"),
            ],
            proxy,
        )?;
        let refs = self.run(&[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(symref)",
            &prefix,
        ])?;
        let tips = refs
            .lines()
            .filter_map(|line| {
                let mut parts = line.split('\t');
                let branch = parts.next()?.strip_prefix(&prefix)?;
                let sha = parts.next()?;
                if parts.next().is_some_and(|value| !value.is_empty()) {
                    return None;
                }
                Some((branch.into(), sha.into()))
            })
            .collect();
        Ok(FetchRecord {
            timestamp: chrono::Utc::now().to_rfc3339(),
            remote: profile.remote.clone(),
            tips,
        })
    }

    fn publish_branch(&self, profile: &Profile) -> Result<String> {
        let expected = format!("refs/heads/{}", profile.branch);
        self.run(&["check-ref-format", &expected])?;
        if self.branch_ref()? != expected {
            return Err(AppError::new(
                "branch",
                format!("请切换到发布分支 {}", profile.branch),
            ));
        }
        Ok(expected)
    }

    pub fn fast_forward(&self, profile: &Profile, fetched: &FetchRecord) -> Result<()> {
        self.ready()?;
        self.publish_branch(profile)?;
        let tip = fetched_tip(profile, fetched)?;
        if let Some(head) = self.head() {
            let (ahead, behind) = self.ahead_behind(&head, tip)?;
            if ahead > 0 && behind > 0 {
                return Err(AppError::new(
                    "diverged",
                    "本地与远端各有提交，请在工作台选择「合并分叉」。",
                ));
            }
        }
        self.run(&[
            "-c",
            &Self::normal_merge_options(profile),
            "merge",
            "--ff-only",
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            tip,
        ])?;
        Ok(())
    }

    pub fn merge_diverged(
        &self,
        profile: &Profile,
        fetched: &FetchRecord,
        expected_head: &str,
        expected_tip: &str,
    ) -> Result<()> {
        self.ready()?;
        self.publish_branch(profile)?;
        let tip = fetched_tip(profile, fetched)?;
        let head = self
            .head()
            .ok_or_else(|| AppError::new("git", "当前分支还没有提交"))?;
        if head != expected_head || tip != expected_tip {
            return Err(AppError::new(
                "changed",
                "本地或远端提交已变化，请查看最新状态后重试。",
            ));
        }
        let (ahead, behind) = self.ahead_behind(&head, tip)?;
        if ahead == 0 || behind == 0 {
            return Err(AppError::new(
                "git",
                "本地与远端已没有分叉，请查看最新同步状态。",
            ));
        }
        if !self
            .bytes(&[
                "--no-optional-locks",
                "status",
                "--porcelain",
                "-z",
                "--untracked-files=normal",
                "--ignore-submodules=none",
            ])?
            .is_empty()
        {
            return Err(AppError::new(
                "dirty",
                "请先提交或妥善保存暂存区和工作区的更改，再合并分叉。",
            ));
        }

        let merged = self.run(&[
            "-c",
            &Self::normal_merge_options(profile),
            "merge",
            "--no-ff",
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            "-m",
            &format!("合并远端 {}/{}", profile.remote, profile.branch),
            tip,
        ]);
        if merged.is_err() && !self.bytes(&["ls-files", "--unmerged", "-z"])?.is_empty() {
            return Err(AppError::new(
                "conflict",
                "合并遇到冲突，请在「更改」中处理。",
            ));
        }
        merged.map(|_| ())
    }

    fn merge_metadata(&self) -> Result<(String, Vec<String>, String)> {
        let [head_path, message_path] = self.git_paths(["MERGE_HEAD", "MERGE_MSG"])?;
        let heads = fs::read_to_string(head_path)?;
        let parents = heads.lines().map(str::to_owned).collect::<Vec<_>>();
        for parent in &parents {
            check_hash(parent)?;
        }
        let head = self
            .head()
            .ok_or_else(|| AppError::new("merge", "找不到合并前的本地提交"))?;
        let mut digest = Sha256::new();
        digest.update(head.as_bytes());
        digest.update(heads.as_bytes());
        let message = match fs::read(message_path) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error.into()),
        };
        // Include message edits in confirmations for both Continue and Abort.
        digest.update(message.as_bytes());
        Ok((format!("{:x}", digest.finalize()), parents, message))
    }

    pub fn finish_merge(&self, expected: &str, abort: bool) -> Result<()> {
        if self.operation()? != Operation::Merge || self.merge_metadata()?.0 != expected {
            return Err(AppError::new("changed", "合并状态已变化，请刷新后重试。"));
        }
        if !abort && !self.bytes(&["ls-files", "--unmerged", "-z"])?.is_empty() {
            return Err(AppError::new("conflict", "请先解决所有冲突文件。"));
        }
        let option = if abort { "--abort" } else { "--continue" };
        let mut command = process::git_command(self.tools, self.root, None)?;
        process::output(
            command.env("GIT_EDITOR", "true").args(["merge", option]),
            "Git",
        )?;
        Ok(())
    }

    pub fn push(
        &self,
        profile: &Profile,
        proxy: &Proxy,
        fetched: &FetchRecord,
        expected: Option<&str>,
    ) -> Result<String> {
        self.ready()?;
        let destination = self.publish_branch(profile)?;
        let head = self
            .head()
            .ok_or_else(|| AppError::new("git", "当前分支还没有提交"))?;
        if expected.is_some_and(|sha| sha != head) {
            return Err(AppError::new(
                "changed",
                "发布分支在审核后发生变化，请检查待推送提交",
            ));
        }
        if let Some(tip) = fetched.tips.get(&profile.branch) {
            self.run(&["merge-base", "--is-ancestor", tip, &head])
                .map_err(|_| {
                    AppError::new(
                        "behind",
                        "远端有尚未同步的提交，请先在工作台拉取或合并分叉。",
                    )
                })?;
        }
        self.network(
            &[
                "push",
                "--porcelain",
                "--recurse-submodules=no",
                "--",
                &profile.remote,
                &format!("{head}:{destination}"),
            ],
            proxy,
        )?;
        // Git updates the tracking ref when the configured fetch refspec maps it.
        // Cover custom refspecs, leaving any concurrent update to the ref intact.
        let reference = tracking_ref(profile);
        if self.remote_tip(profile).as_deref() != Some(&head) {
            let previous = fetched.tips.get(&profile.branch).map_or("", String::as_str);
            let _ = self.run(&["update-ref", &reference, &head, previous]);
        }
        // Configure tracking only when absent. Preserve any tracking already set.
        if self.run(&["rev-parse", "--verify", "@{upstream}"]).is_err() {
            let _ = self.run(&[
                "branch",
                "--set-upstream-to",
                &format!("{}/{}", profile.remote, profile.branch),
                "--",
                &profile.branch,
            ]);
        }
        Ok(head)
    }

    pub fn stage(&self, paths: &[String], staged: bool) -> Result<()> {
        self.ready()?;
        if paths.is_empty() {
            return Err(AppError::input("请选择文件"));
        }
        for path in paths {
            config::file_component(path.rsplit('/').next().unwrap_or(""))?;
            config::confined(self.root, path)?;
        }
        let mut args = if staged {
            vec!["add", "-A", "--"]
        } else if self.head().is_some() {
            vec!["restore", "--staged", "--"]
        } else {
            vec!["rm", "--cached", "-f", "--"]
        };
        // Refuse directory pathspecs to preserve file-level selection.
        if paths.iter().any(|p| self.root.join(p).is_dir()) {
            return Err(AppError::input("请选择单个文件"));
        }
        args.extend(paths.iter().map(String::as_str));
        self.run(&args)?;
        Ok(())
    }

    pub fn review(&self, profile: &Profile) -> Result<Review> {
        self.ready()?;
        let branch = self.publish_branch(profile)?;
        let head = self.head();
        let tree = self.run(&["write-tree"])?;
        let review = Review { branch, head, tree };
        if self.review_base(&review)? == review.tree {
            return Err(AppError::new("empty", "暂存区没有更改"));
        }
        Ok(review)
    }

    pub fn commit(&self, profile: &Profile, approved: &Review, message: &str) -> Result<String> {
        let message = message.trim();
        if message.len() > 8192 || message.contains('\0') {
            return Err(AppError::input("提交说明最多 8192 字节，且不能包含空字符"));
        }
        if &self.review(profile)? != approved {
            return Err(AppError::new(
                "changed",
                "审核后分支、HEAD 或暂存区发生变化，请重新检查",
            ));
        }
        let suggested;
        let message = if message.is_empty() {
            suggested = self.review_changes(approved).ok().and_then(|files| {
                commit_message::suggest(profile, &files, |file| {
                    self.markdown_blob(&format!("{}:{}", approved.tree, file.path))
                })
            });
            suggested.as_deref().unwrap_or("更新博客内容")
        } else {
            message
        };
        let mut args = vec!["commit-tree", &approved.tree, "-m", message];
        if let Some(parent) = &approved.head {
            args.extend(["-p", parent]);
        }
        // Create the exact reviewed tree. Update the checked-out ref with a compare-and-swap.
        let hash = self.run(&args)?;
        if &self.review(profile)? != approved {
            return Err(AppError::new(
                "changed",
                "提交期间暂存区发生变化，请重新检查",
            ));
        }
        let format = self.run(&["rev-parse", "--show-object-format"])?;
        let absent = "0".repeat(if format == "sha256" { 64 } else { 40 });
        self.run(&[
            "update-ref",
            "-m",
            "commit (BlogManager)",
            &approved.branch,
            &hash,
            approved.head.as_deref().unwrap_or(&absent),
        ])?;
        Ok(hash)
    }

    fn review_base(&self, review: &Review) -> Result<String> {
        check_hash(&review.tree)?;
        if let Some(head) = &review.head {
            check_hash(head)?;
            self.run(&["rev-parse", "--verify", &format!("{head}^{{tree}}")])
        } else {
            self.run(&["mktree"])
        }
    }

    pub fn review_files(&self, profile: &Profile) -> Result<ReviewFiles> {
        let review = self.review(profile)?;
        let files = self.review_changes(&review)?;
        Ok(ReviewFiles { review, files })
    }

    fn review_changes(&self, review: &Review) -> Result<Vec<Change>> {
        let base = self.review_base(review)?;
        let raw = self.bytes(&[
            "diff",
            "-C",
            "--no-ext-diff",
            "--no-textconv",
            "--name-status",
            "-z",
            &base,
            &review.tree,
            "--",
        ])?;
        Ok(parse_name_status(&raw))
    }

    fn markdown_blob(&self, object: &str) -> Option<String> {
        let size = self
            .run(&["cat-file", "-s", object])
            .ok()?
            .parse::<u64>()
            .ok()?;
        if size > 2_000_000 {
            return None;
        }
        String::from_utf8(self.bytes(&["cat-file", "blob", object]).ok()?).ok()
    }

    pub fn diff(
        &self,
        path: &str,
        old_path: Option<&str>,
        layer: Layer,
        commit: Option<&str>,
        review: Option<&Review>,
    ) -> Result<Patch> {
        let full = config::confined(self.root, path)?;
        if let Some(old) = old_path {
            config::confined(self.root, old)?;
        }
        if let Some(hash) = commit {
            check_hash(hash)?;
        } else if review.is_none()
            && !self
                .bytes(&["ls-files", "--unmerged", "-z", "--", path])?
                .is_empty()
        {
            return Err(AppError::new(
                "conflict",
                "此文件尚未合并，请使用冲突视图。",
            ));
        }
        let before_name = old_path.unwrap_or(path);
        let reviewed_base = review.map(|review| self.review_base(review)).transpose()?;
        let refs = if let Some((review, base)) = review.zip(reviewed_base.as_ref()) {
            (
                Some(format!("{base}:{before_name}")),
                Some(format!("{}:{path}", review.tree)),
            )
        } else {
            match (layer, commit) {
                (_, Some(hash)) => (
                    Some(format!("{hash}^:{before_name}")),
                    Some(format!("{hash}:{path}")),
                ),
                (Layer::Index, None) => (
                    Some(format!("HEAD:{before_name}")),
                    Some(format!(":{path}")),
                ),
                (Layer::Worktree, None) => (Some(format!(":{before_name}")), None),
                (Layer::Untracked, None) => (None, None),
            }
        };
        let size = |object: &str| {
            self.run(&["cat-file", "-s", object])
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
        };
        let too_large = |n: u64| n > 2_000_000;
        let big = refs.0.as_deref().and_then(size).is_some_and(too_large)
            || refs.1.as_deref().and_then(size).is_some_and(too_large)
            || refs.1.is_none() && full.metadata().is_ok_and(|m| too_large(m.len()));
        if big {
            return Ok(Patch {
                text: String::new(),
                notice: Some("文件超过 2 MB，已省略详细差异"),
                before: None,
                after: None,
            });
        }
        let mut args = if let Some((review, base)) = review.zip(reviewed_base.as_ref()) {
            vec![
                "diff",
                "-C",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                base,
                &review.tree,
                "--",
            ]
        } else if let Some(hash) = commit {
            vec![
                "show",
                "--format=",
                "--first-parent",
                "--diff-merges=first-parent",
                "-C",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                hash,
                "--",
            ]
        } else {
            match layer {
                Layer::Index => vec![
                    "diff",
                    "--cached",
                    "-C",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                ],
                Layer::Worktree => vec![
                    "diff",
                    "-C",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                ],
                Layer::Untracked => vec![
                    "diff",
                    "--no-index",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--",
                    "/dev/null",
                ],
            }
        };
        args.insert(0, "--no-optional-locks");
        args.push(path);
        if let Some(old) = old_path.filter(|old| *old != path) {
            args.push(old);
        }
        let bytes = if matches!(layer, Layer::Untracked) && commit.is_none() && review.is_none() {
            let out = process::git_command(self.tools, self.root, None)?
                .args(args)
                .output()?;
            if !matches!(out.status.code(), Some(0 | 1)) {
                return Err(AppError::new(
                    "diff",
                    process::redact(&String::from_utf8_lossy(&out.stderr)),
                ));
            }
            out.stdout
        } else {
            self.bytes(&args)?
        };
        let binary = std::str::from_utf8(&bytes).is_err()
            || bytes.windows(13).any(|s| s == b"Binary files ");
        let before = if binary {
            refs.0
                .as_deref()
                .and_then(|spec| self.bytes(&["cat-file", "blob", spec]).ok())
                .and_then(image)
        } else {
            None
        };
        let after = if binary {
            match refs.1.as_deref() {
                Some(spec) => self.bytes(&["cat-file", "blob", spec]).ok(),
                None => fs::read(full).ok(),
            }
            .and_then(image)
        } else {
            None
        };
        let heavy = bytes.len() > 500_000 || bytes.iter().filter(|b| **b == b'\n').count() > 4000;
        let notice = if binary {
            Some("二进制文件")
        } else if heavy {
            Some("差异过大，请在外部编辑器查看")
        } else {
            None
        };
        Ok(Patch {
            text: if notice.is_some() {
                String::new()
            } else {
                String::from_utf8_lossy(&bytes).into()
            },
            notice,
            before,
            after,
        })
    }

    pub fn identity(&self) -> BTreeMap<&str, String> {
        [
            (
                "name",
                self.run(&["config", "--get", "user.name"])
                    .unwrap_or_default(),
            ),
            (
                "email",
                self.run(&["config", "--get", "user.email"])
                    .unwrap_or_default(),
            ),
        ]
        .into()
    }

    pub fn set_identity(&self, name: &str, email: &str) -> Result<()> {
        if name.trim().is_empty()
            || !email.contains('@')
            || [name, email]
                .iter()
                .any(|v| v.chars().any(char::is_control))
        {
            return Err(AppError::input("请输入有效的提交者姓名和邮箱"));
        }
        self.run(&["config", "--local", "user.name", name])?;
        self.run(&["config", "--local", "user.email", email])?;
        Ok(())
    }

    fn log(&self, range: &str) -> Result<Vec<Commit>> {
        let raw = self.bytes(&[
            "log",
            "-z",
            "-n",
            "100",
            "--first-parent",
            "--format=%H%x00%an%x00%aI%x00%s",
            range,
            "--",
        ])?;
        let decoded = String::from_utf8_lossy(&raw);
        let fields: Vec<_> = decoded.split('\0').collect();
        Ok(fields
            .chunks_exact(4)
            .map(|f| Commit {
                hash: f[0].into(),
                author: f[1].into(),
                date: f[2].into(),
                subject: f[3].into(),
            })
            .collect())
    }

    pub fn history(&self, tip: Option<&str>, fetched: bool) -> Result<History> {
        let head = self.head();
        let local = if head.is_some() {
            self.log("HEAD")?
        } else {
            vec![]
        };
        let outgoing = if let (Some(tip), Some(_)) = (tip, &head) {
            self.log(&format!("{tip}..HEAD"))?
        } else if fetched && tip.is_none() {
            local.clone()
        } else {
            vec![]
        };
        let incoming = match (tip, &head) {
            (Some(tip), Some(_)) => self.log(&format!("HEAD..{tip}"))?,
            (Some(tip), None) => self.log(tip)?,
            _ => vec![],
        };
        Ok(History {
            local,
            outgoing,
            incoming,
        })
    }

    pub fn commit_files(&self, hash: &str) -> Result<Vec<Change>> {
        check_hash(hash)?;
        let raw = self.bytes(&[
            "show",
            "--format=",
            "--first-parent",
            "--diff-merges=first-parent",
            "-C",
            "--name-status",
            "-z",
            hash,
            "--",
        ])?;
        Ok(parse_name_status(&raw))
    }
}

fn fetched_tip<'a>(profile: &Profile, fetched: &'a FetchRecord) -> Result<&'a str> {
    fetched
        .tips
        .get(&profile.branch)
        .map(String::as_str)
        .ok_or_else(|| AppError::new("branch", "远端发布分支尚不存在"))
}

fn tracking_ref(profile: &Profile) -> String {
    format!("refs/remotes/{}/{}", profile.remote, profile.branch)
}

fn parse_name_status(raw: &[u8]) -> Vec<Change> {
    let data = String::from_utf8_lossy(raw);
    let mut records = data.split_terminator('\0');
    let mut files = vec![];
    while let Some(status) = records.next() {
        let Some(&code) = status.as_bytes().first() else {
            continue;
        };
        let Some(first) = records.next() else {
            break;
        };
        let (path, old) = if matches!(code, b'R' | b'C') {
            let Some(path) = records.next() else {
                break;
            };
            (path, Some(first))
        } else {
            (first, None)
        };
        files.push(change(
            path,
            old,
            FileState::from_code(code),
            FileState::Clean,
        ));
    }
    files
}

pub fn root(tools: &Path, path: &Path) -> Result<PathBuf> {
    let metadata = path.metadata()?;
    let dir = if metadata.is_file() {
        path.parent().ok_or_else(|| AppError::input("没有父目录"))?
    } else {
        path
    };
    let value = text(git(tools, dir, ["rev-parse", "--show-toplevel"], None)?);
    Ok(PathBuf::from(value).canonicalize()?)
}

pub fn check_remote(url: &str) -> Result<()> {
    let parsed = url::Url::parse(url).map_err(|_| AppError::input("请输入 HTTPS 仓库地址"))?;
    if parsed.scheme() != "https"
        || parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || url.chars().any(char::is_control)
    {
        return Err(AppError::input("请输入不含凭据的 HTTPS 仓库地址"));
    }
    Ok(())
}

pub fn check_hash(value: &str) -> Result<()> {
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::input("无效的完整提交 SHA"));
    }
    Ok(())
}

fn change(path: &str, old_path: Option<&str>, index: FileState, worktree: FileState) -> Change {
    Change {
        path: path.into(),
        old_path: old_path.map(str::to_owned),
        index,
        worktree,
        conflict: None,
        submodule: None,
        symlink: false,
        staged: None,
        unstaged: None,
        index_revision: None,
        index_blob: None,
    }
}
fn parse_status(raw: &[u8]) -> Result<Vec<Change>> {
    let decoded = std::str::from_utf8(raw).map_err(|_| {
        AppError::new(
            "gitPath",
            "仓库包含无法表示为 UTF-8 的文件名，请在外部 Git 客户端处理。",
        )
    })?;
    let mut entries = decoded.split_terminator('\0');
    let mut changes = vec![];
    while let Some(entry) = entries.next() {
        if let Some((kind, path)) = entry.split_once(' ') {
            if matches!(kind, "?" | "!") {
                changes.push(change(
                    path,
                    None,
                    FileState::Clean,
                    FileState::from_code(kind.as_bytes()[0]),
                ));
                continue;
            }
        }
        let count = match entry.as_bytes().first() {
            Some(b'1') => 9,
            Some(b'2') => 10,
            Some(b'u') => 11,
            _ => continue,
        };
        let fields: Vec<_> = entry.splitn(count, ' ').collect();
        if fields.len() != count || fields[1].len() != 2 {
            continue;
        }
        let old = if count == 10 { entries.next() } else { None };
        let xy = fields[1].as_bytes();
        let unmerged = count == 11;
        let (index, worktree) = if unmerged {
            (FileState::Clean, FileState::Clean)
        } else {
            (FileState::from_code(xy[0]), FileState::from_code(xy[1]))
        };
        let mut file = change(fields[count - 1], old, index, worktree);
        if unmerged {
            file.conflict = Some(ConflictKind::from_xy(fields[1]));
        }
        let modes = &fields[3..if unmerged { 7 } else { 6 }];
        file.symlink = modes.contains(&"120000");
        let sub = fields[2].as_bytes();
        if sub.len() == 4 && (sub[0] == b'S' || modes.contains(&"160000")) {
            file.submodule = Some(Submodule {
                commit_changed: sub[1] == b'C',
                modified: sub[2] == b'M',
                untracked: sub[3] == b'U',
            });
        }
        // Porcelain v2 ordinary and rename records carry the stage-0 blob and mode.
        if count != 11 && matches!(fields[4], "100644" | "100755") {
            file.index_blob = Some(fields[7].into());
        }
        file.index_revision = Some(if count == 11 {
            fields[3..10].join(" ")
        } else {
            format!("{}:{}", fields[4], fields[7])
        });
        changes.push(file);
    }
    Ok(changes)
}
fn numstat(raw: &[u8]) -> BTreeMap<String, Stats> {
    let decoded = String::from_utf8_lossy(raw);
    let mut entries = decoded.split_terminator('\0');
    let mut result = BTreeMap::new();
    while let Some(entry) = entries.next() {
        let fields: Vec<_> = entry.splitn(3, '\t').collect();
        if fields.len() != 3 {
            continue;
        }
        let path = if fields[2].is_empty() {
            entries.next();
            entries.next().unwrap_or("")
        } else {
            fields[2]
        };
        result.insert(
            path.into(),
            Stats {
                added: fields[0].parse().ok(),
                deleted: fields[1].parse().ok(),
            },
        );
    }
    result
}

pub(crate) fn image_type(bytes: &[u8]) -> Option<&'static str> {
    Some(if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "gif"
    } else if bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if bytes.starts_with(b"BM") {
        "bmp"
    } else if bytes.starts_with(b"\x00\x00\x01\x00") {
        "x-icon"
    } else {
        return None;
    })
}

pub fn image(bytes: Vec<u8>) -> Option<String> {
    let kind = image_type(&bytes)?;
    Some(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    ))
}
