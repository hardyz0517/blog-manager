use crate::{
    article_formulas, article_images, clone,
    config::{self, Kind, Profile, Proxy, Repository, Settings, Theme},
    content, deployment, environment, git,
    preview::{self, Preview},
    process::{self, AppError, Result},
    watch,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

struct Context {
    data: PathBuf,
    tools: PathBuf,
    settings: Mutex<Settings>,
    repository_write: Mutex<()>,
    article_images: Mutex<Option<article_images::Session>>,
    remote_sync: Mutex<()>,
    fetch_unavailable: Mutex<BTreeMap<(PathBuf, String), bool>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    jobs: Mutex<BTreeMap<String, Arc<AtomicBool>>>,
    preview: Preview,
}

impl Context {
    fn new(data: PathBuf, tools: PathBuf) -> Result<Self> {
        fs::create_dir_all(&data)?;
        Ok(Self {
            settings: Mutex::new(config::read_settings(&data.join("settings.json"))?),
            data,
            tools,
            jobs: Mutex::default(),
            repository_write: Mutex::default(),
            article_images: Mutex::default(),
            remote_sync: Mutex::default(),
            fetch_unavailable: Mutex::default(),
            watcher: Mutex::default(),
            preview: Preview::default(),
        })
    }
    fn save(&self, change: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
        let mut current = process::lock(&self.settings)?;
        let mut updated = current.clone();
        change(&mut updated)?;
        config::write_settings(&self.data.join("settings.json"), &updated)?;
        if current.active != updated.active {
            process::lock(&self.watcher)?.take();
        }
        *current = updated.clone();
        Ok(updated)
    }
    fn update_preferences(&self, changes: PreferenceChanges) -> Result<Settings> {
        self.save(|settings| {
            if let Some(theme) = changes.theme {
                settings.theme = theme;
            }
            if let Some(proxy) = changes.proxy {
                process::proxy_url(&proxy, "git")?;
                settings.proxy = proxy;
            }
            if let Some(editor) = changes.editor {
                if !editor.is_empty() {
                    check_editor(Path::new(&editor))?;
                }
                settings.editor = editor;
            }
            if let Some(auto_fetch) = changes.auto_fetch {
                settings.auto_fetch = auto_fetch;
            }
            Ok(())
        })
    }
    fn record(&self, expected: &Path, change: impl FnOnce(&mut Repository)) -> Result<()> {
        self.save(|settings| {
            let repo = settings
                .repositories
                .iter_mut()
                .find(|r| r.root == expected)
                .ok_or_else(|| AppError::new("repository", "仓库已解绑"))?;
            change(repo);
            Ok(())
        })
        .map(|_| ())
    }
    fn workspace(&self, expected: &Path) -> Result<(Repository, Profile)> {
        let repo = process::lock(&self.settings)?
            .repositories
            .iter()
            .find(|r| r.root == expected)
            .cloned()
            .ok_or_else(|| AppError::new("repository", "该仓库尚未绑定，请前往设置"))?;
        if repo.root.canonicalize()? != repo.root {
            return Err(AppError::new("repository", "仓库根目录已变更，请重新绑定"));
        }
        let profile = Profile::load(&repo.root)?;
        Ok((repo, profile))
    }
    fn bind(&self, path: &Path) -> Result<Settings> {
        let root = git::root(&self.tools, path)?;
        let name = root
            .file_name()
            .ok_or_else(|| AppError::input("无法识别仓库名称"))?
            .to_string_lossy()
            .into_owned();
        self.save(|settings| {
            if settings.active.as_ref() != Some(&root) && self.preview.busy()? {
                return Err(AppError::new("busy", "切换仓库前请先停止预览或依赖安装"));
            }
            if !settings.repositories.iter().any(|r| r.root == root) {
                settings.repositories.push(Repository {
                    root: root.clone(),
                    name,
                    fetched: None,
                    published: None,
                    published_at: None,
                    categories: BTreeMap::new(),
                });
            }
            settings.active = Some(root);
            Ok(())
        })
    }
    fn reserve(&self, name: &str) -> Result<Job<'_>> {
        let mut jobs = process::lock(&self.jobs)?;
        if jobs.contains_key(name) {
            return Err(AppError::new("busy", "相同任务正在进行"));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        jobs.insert(name.into(), Arc::clone(&cancel));
        Ok(Job {
            tasks: &self.jobs,
            name: name.into(),
            cancel,
        })
    }
    fn writing(&self) -> Result<MutexGuard<'_, ()>> {
        self.repository_write
            .try_lock()
            .map_err(|_| AppError::new("busy", "另一个仓库写入任务正在执行，请稍后重试"))
    }
}

struct Job<'a> {
    name: String,
    tasks: &'a Mutex<BTreeMap<String, Arc<AtomicBool>>>,
    cancel: Arc<AtomicBool>,
}
impl Drop for Job<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.tasks.lock() {
            jobs.remove(&self.name);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreferenceChanges {
    theme: Option<Theme>,
    proxy: Option<Proxy>,
    editor: Option<String>,
    auto_fetch: Option<bool>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Settings,
    Preferences(PreferenceChanges),
    Bind {
        path: PathBuf,
    },
    Activate {
        root: PathBuf,
    },
    Unbind {
        root: PathBuf,
    },
    Clone {
        remote: String,
        path: PathBuf,
    },
    Tools,
    Install {
        name: String,
        root: Option<PathBuf>,
    },
    Cancel {
        job: String,
    },
    Auth,
    Login,
    Logout,
    Diagnose,
    OpenUrl {
        url: String,
    },
    PreviewSnapshot,
    WatchRepository {
        root: PathBuf,
    },
    PreviewStop {
        root: PathBuf,
        run_id: u64,
    },
    Repository {
        root: PathBuf,
        operation: RepoRequest,
    },
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum RepoRequest {
    Profile,
    Status,
    AutoFetch,
    Fetch,
    Pull,
    MergeDiverged {
        head: String,
        tip: String,
    },
    ContinueMerge {
        version: String,
    },
    AbortMerge {
        version: String,
    },
    Conflict {
        path: String,
    },
    ResolveConflict {
        path: String,
        version: String,
        resolution: git::Resolution,
    },
    Push,
    PushReviewed {
        sha: String,
    },
    Review,
    Commit {
        review: git::Review,
        message: String,
    },
    Stage {
        paths: Vec<String>,
        staged: bool,
    },
    Diff {
        path: String,
        old_path: Option<String>,
        layer: git::Layer,
        commit: Option<String>,
        review: Option<git::Review>,
    },
    History,
    CommitFiles {
        hash: String,
    },
    Identity,
    SetIdentity {
        name: String,
        email: String,
    },
    Catalog {
        kind: Kind,
    },
    PreviewDocumentPath {
        kind: Kind,
        category: String,
        title: String,
        stem: String,
    },
    Create {
        input: content::NewContent,
    },
    CreateMoment {
        body: String,
        photos: Vec<content::MomentPhoto>,
    },
    CreateCategory {
        kind: Kind,
        name: String,
    },
    Metadata {
        path: String,
    },
    SaveMetadata {
        path: String,
        revision: String,
        yaml: String,
    },
    ContentRevision {
        path: String,
    },
    Remove {
        path: String,
        revision: String,
    },
    RemoveDirectory {
        kind: Kind,
        path: String,
    },
    ReadArticleImages {
        kind: Kind,
        path: String,
    },
    ScanArticleImages {
        kind: Kind,
        path: String,
        revision: String,
        references: Vec<article_images::Reference>,
    },
    PreviewArticleImages {
        session: String,
        downloads: Vec<usize>,
    },
    ApplyArticleImages {
        session: String,
        preview: String,
    },
    CloseArticleImages {
        session: String,
    },
    ReadArticleFormulas {
        kind: Kind,
        path: String,
    },
    ApplyArticleFormulas {
        kind: Kind,
        path: String,
        revision: String,
        edits: Vec<article_formulas::Edit>,
    },
    ImportImage {
        kind: Kind,
        source: PathBuf,
    },
    OpenEditor {
        path: Option<String>,
    },
    Reveal {
        path: Option<String>,
    },
    Deployment {
        sha: Option<String>,
    },
    PreviewInfo,
    PreviewInstall,
    PreviewStart,
}

fn encode(value: impl Serialize) -> Result<Value> {
    Ok(serde_json::to_value(value)?)
}

#[tauri::command]
async fn api(request: Request, state: State<'_, Arc<Context>>, app: AppHandle) -> Result<Value> {
    let ctx = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || execute(&ctx, request, &app))
        .await
        .map_err(|error| AppError::new("worker", error.to_string()))?
}

#[tauri::command]
async fn moment_photo_preview(source: PathBuf) -> Result<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        content::moment_photo_preview(&source).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| AppError::new("worker", error.to_string()))?
}

fn execute(ctx: &Context, request: Request, app: &AppHandle) -> Result<Value> {
    let proxy = || -> Result<Proxy> { Ok(process::lock(&ctx.settings)?.proxy.clone()) };
    let send = |event: environment::Progress| {
        let _ = app.emit("operation-progress", event);
    };
    match request {
        Request::Settings => encode(process::lock(&ctx.settings)?.clone()),
        Request::Preferences(changes) => encode(ctx.update_preferences(changes)?),
        Request::Bind { path } => {
            if !path.is_absolute() {
                return Err(AppError::input("请选择本机仓库路径"));
            }
            encode(ctx.bind(&path)?)
        }
        Request::Activate { root } => encode(ctx.save(|settings| {
            if !settings.repositories.iter().any(|repo| repo.root == root) {
                return Err(AppError::input("仓库尚未绑定"));
            }
            if settings.active.as_ref() != Some(&root) && ctx.preview.busy()? {
                return Err(AppError::new("busy", "切换仓库前请先停止预览或依赖安装"));
            }
            settings.active = Some(root);
            Ok(())
        })?),
        Request::Unbind { root } => encode(ctx.save(|settings| {
            if settings.active.as_ref() == Some(&root) && ctx.preview.busy()? {
                return Err(AppError::new("busy", "请先停止预览或依赖安装"));
            }
            settings.repositories.retain(|repo| repo.root != root);
            if settings.active.as_ref() == Some(&root) {
                settings.active = settings.repositories.first().map(|repo| repo.root.clone());
            }
            Ok(())
        })?),
        Request::Clone { remote, path } => {
            let _write = ctx.writing()?;
            if ctx.preview.busy()? {
                return Err(AppError::new("busy", "克隆前请先停止预览或依赖安装"));
            }
            let job = ctx.reserve(clone::JOB)?;
            clone::run(
                &ctx.tools,
                &remote,
                &path,
                &proxy()?,
                &job.cancel,
                send,
                || {
                    let mut jobs = process::lock(&ctx.jobs)?;
                    if job.cancel.load(Ordering::Relaxed) {
                        return Err(clone::cancelled());
                    }
                    jobs.remove(clone::JOB);
                    Ok(())
                },
            )?;
            encode(ctx.bind(&path)?)
        }
        Request::Tools => encode(environment::detect(&ctx.tools, &ctx.data)),
        Request::Install { name, root } => {
            let job = ctx.reserve(&name)?;
            let requirement = if name == "node" {
                root.as_ref()
                    .map(|root| {
                        let (repo, profile) = ctx.workspace(root)?;
                        let (project, _) =
                            preview::Project::load(&repo.root, &ctx.tools, &ctx.data, &profile)?;
                        Ok::<_, AppError>(project.requirement().to_owned())
                    })
                    .transpose()?
            } else {
                None
            };
            environment::install(
                &ctx.tools,
                &name,
                &proxy()?,
                requirement.as_deref(),
                send,
                &job.cancel,
            )?;
            encode(environment::detect(&ctx.tools, &ctx.data))
        }
        Request::Cancel { job } => {
            if let Some(cancel) = process::lock(&ctx.jobs)?.get(&job) {
                cancel.store(true, Ordering::Relaxed);
            }
            Ok(Value::Null)
        }
        Request::Auth => encode(environment::auth(&ctx.tools, &ctx.data, &proxy()?)),
        Request::Login => {
            let job = ctx.reserve("auth")?;
            encode(environment::login(
                &ctx.tools,
                &ctx.data,
                &proxy()?,
                send,
                &job.cancel,
            )?)
        }
        Request::Logout => {
            let _job = ctx.reserve("auth")?;
            environment::logout(&ctx.tools, &ctx.data)?;
            Ok(Value::Null)
        }
        Request::Diagnose => encode(environment::diagnostics(&ctx.tools, &ctx.data, &proxy()?)),
        Request::OpenUrl { url } => {
            let url = url::Url::parse(&url).map_err(|_| AppError::input("无效网页地址"))?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err(AppError::input("仅支持 HTTP 和 HTTPS 网页地址"));
            }
            open::that_detached(url.as_str())?;
            Ok(Value::Null)
        }
        Request::PreviewSnapshot => encode(ctx.preview.snapshot()?),
        Request::WatchRepository { root } => {
            let settings = process::lock(&ctx.settings)?;
            if settings.active.as_ref() != Some(&root) || root.canonicalize()? != root {
                return Err(AppError::input("只能监听当前仓库"));
            }
            let mut watcher = process::lock(&ctx.watcher)?;
            if watcher.is_none() {
                let app = app.clone();
                *watcher = Some(watch::start(
                    &git::Repo {
                        root: &root,
                        tools: &ctx.tools,
                    },
                    move |change| {
                        let _ = app.emit("git-change", change);
                    },
                )?);
            }
            Ok(Value::Null)
        }
        Request::PreviewStop { root, run_id } => {
            ctx.preview.stop_run(&root, run_id)?;
            Ok(Value::Null)
        }
        Request::Repository { root, operation } => repository(ctx, &root, operation, send),
    }
}

fn repository(
    ctx: &Context,
    root: &Path,
    op: RepoRequest,
    send: impl Fn(environment::Progress),
) -> Result<Value> {
    let (stored, profile) = ctx.workspace(root)?;
    let repo = git::Repo {
        tools: &ctx.tools,
        root: &stored.root,
    };
    let settings = process::lock(&ctx.settings)?.clone();
    let proxy = &settings.proxy;
    let remote_key = (stored.root.clone(), profile.remote.clone());
    let status = |fetched| {
        let unavailable = process::lock(&ctx.fetch_unavailable)?
            .get(&remote_key)
            .copied()
            .unwrap_or(false);
        encode(repo.status_with_fetch_error(&profile, fetched, unavailable)?)
    };
    let fetch = || {
        let result = repo.fetch(&profile, proxy);
        let mut unavailable = process::lock(&ctx.fetch_unavailable)?;
        if result.is_err() {
            unavailable.insert(remote_key.clone(), true);
        } else {
            unavailable.remove(&remote_key);
        }
        result
    };
    let sync_step = |stage, detail: &str| {
        send(environment::Progress {
            job: "git".into(),
            stage,
            received: 0,
            total: None,
            detail: detail.into(),
        })
    };
    match op {
        RepoRequest::Profile => encode(&profile),
        RepoRequest::Status => status(stored.fetched.as_ref()),
        RepoRequest::AutoFetch => {
            if !settings.auto_fetch || settings.active.as_deref() != Some(root) {
                return Err(AppError::input("当前仓库未启用自动 Fetch"));
            }
            let _sync = ctx
                .remote_sync
                .try_lock()
                .map_err(|_| AppError::new("busy", "仓库正在同步"))?;
            drop(ctx.writing()?);
            let fetched = fetch()?;
            ctx.record(root, |r| r.fetched = Some(fetched))?;
            Ok(Value::Null)
        }
        RepoRequest::Fetch
        | RepoRequest::Pull
        | RepoRequest::MergeDiverged { .. }
        | RepoRequest::Push
        | RepoRequest::PushReviewed { .. } => {
            let _sync = process::lock(&ctx.remote_sync)?;
            let _write = ctx.writing()?;
            if !matches!(op, RepoRequest::Fetch) {
                repo.ready()?;
            }
            sync_step("fetch", "正在获取远端状态");
            let fetched = fetch()?;
            ctx.record(root, |r| r.fetched = Some(fetched.clone()))?;
            match op {
                RepoRequest::Pull => {
                    sync_step("pull", "正在执行快进拉取");
                    repo.fast_forward(&profile, &fetched)?;
                }
                RepoRequest::MergeDiverged { head, tip } => {
                    sync_step("merge", "正在合并本地与远端提交");
                    return match repo.merge_diverged(&profile, &fetched, &head, &tip) {
                        Ok(()) => Ok(json!({ "outcome": "merged" })),
                        Err(error) if error.code == "conflict" => {
                            Ok(json!({ "outcome": "conflict" }))
                        }
                        Err(error) => Err(error),
                    };
                }
                RepoRequest::Push | RepoRequest::PushReviewed { .. } => {
                    sync_step("push", "正在推送已提交内容");
                    let reviewed = if let RepoRequest::PushReviewed { sha } = &op {
                        Some(sha.as_str())
                    } else {
                        None
                    };
                    let hash = repo.push(&profile, proxy, &fetched, reviewed)?;
                    ctx.record(root, |r| {
                        if fetched.tips.get(&profile.branch) != Some(&hash) {
                            r.published_at = Some(chrono::Utc::now());
                        } else if r.published.as_ref() != Some(&hash) {
                            r.published_at = None;
                        }
                        r.published = Some(hash.clone());
                    })?;
                    return Ok(json!({"sha": hash}));
                }
                _ => {}
            }
            status(Some(&fetched))
        }
        ref finish @ (RepoRequest::ContinueMerge { ref version }
        | RepoRequest::AbortMerge { ref version }) => {
            let _write = ctx.writing()?;
            repo.finish_merge(version, matches!(finish, RepoRequest::AbortMerge { .. }))?;
            Ok(Value::Null)
        }
        RepoRequest::Conflict { path } => encode(repo.conflict(&path)?),
        RepoRequest::ResolveConflict {
            path,
            version,
            resolution,
        } => {
            let _write = ctx.writing()?;
            repo.resolve_conflict(&path, &version, resolution)?;
            Ok(Value::Null)
        }
        RepoRequest::Review => {
            let _write = ctx.writing()?;
            encode(repo.review_files(&profile)?)
        }
        RepoRequest::Commit { review, message } => {
            let _write = ctx.writing()?;
            encode(repo.commit(&profile, &review, &message)?)
        }
        RepoRequest::Stage { paths, staged } => {
            let _write = ctx.writing()?;
            repo.stage(&paths, staged)?;
            Ok(Value::Null)
        }
        RepoRequest::Diff {
            path,
            old_path,
            layer,
            commit,
            review,
        } => encode(repo.diff(
            &path,
            old_path.as_deref(),
            layer,
            commit.as_deref(),
            review.as_ref(),
        )?),
        RepoRequest::History => encode(
            repo.history(
                repo.remote_tip(&profile).as_deref(),
                stored
                    .fetched
                    .as_ref()
                    .is_some_and(|record| record.remote == profile.remote),
            )?,
        ),
        RepoRequest::CommitFiles { hash } => encode(repo.commit_files(&hash)?),
        RepoRequest::Identity => encode(repo.identity()),
        RepoRequest::SetIdentity { name, email } => {
            let _write = ctx.writing()?;
            repo.set_identity(&name, &email)?;
            Ok(Value::Null)
        }
        RepoRequest::Catalog { kind } => encode(content::catalog(
            root,
            &profile,
            kind,
            stored.categories.get(kind.label()).cloned(),
        )?),
        RepoRequest::PreviewDocumentPath {
            kind,
            category,
            title,
            stem,
        } => encode(content::preview_document_path(
            root, &profile, kind, &category, &title, &stem,
        )?),
        RepoRequest::Create { input } => {
            let _write = ctx.writing()?;
            let name = content::create(root, &profile, &input)?;
            ctx.record(root, |r| {
                r.categories
                    .insert(input.kind.label().into(), input.category.clone());
            })?;
            encode(name)
        }
        RepoRequest::CreateMoment { body, photos } => {
            let _write = ctx.writing()?;
            encode(content::create_moment(root, &profile, &body, &photos)?)
        }
        RepoRequest::CreateCategory { kind, name } => {
            let _write = ctx.writing()?;
            encode(content::category(root, &profile, kind, &name)?)
        }
        RepoRequest::Metadata { path } => encode(content::metadata(root, &profile, &path)?),
        RepoRequest::SaveMetadata {
            path,
            revision,
            yaml,
        } => {
            let _write = ctx.writing()?;
            content::save_metadata(root, &profile, &path, &revision, &yaml)?;
            encode(content::metadata(root, &profile, &path)?)
        }
        RepoRequest::ContentRevision { path } => encode(content::revision(root, &profile, &path)?),
        RepoRequest::Remove { path, revision } => {
            let _write = ctx.writing()?;
            content::remove(root, &profile, &path, &revision)?;
            Ok(Value::Null)
        }
        RepoRequest::RemoveDirectory { kind, path } => {
            let _write = ctx.writing()?;
            content::remove_directory(root, &profile, kind, &path)?;
            Ok(Value::Null)
        }
        RepoRequest::ReadArticleImages { kind, path } => {
            encode(article_images::read(root, &profile, kind, &path)?)
        }
        RepoRequest::ScanArticleImages { kind, path, revision, references } => {
            let mut current = process::lock(&ctx.article_images)?;
            let session = article_images::Session::scan(root, &profile, kind, path, &revision, references)?;
            let scan = encode(session.summary())?;
            *current = Some(session);
            Ok(scan)
        }
        RepoRequest::PreviewArticleImages { session, downloads } => {
            let mut current = process::lock(&ctx.article_images)?;
            let current = current.as_mut().filter(|state| state.matches(root, &session))
                .ok_or_else(|| AppError::input("请重新扫描当前文章"))?;
            encode(current.prepare(&profile, downloads)?)
        }
        RepoRequest::ApplyArticleImages { session, preview } => {
            let mut current = process::lock(&ctx.article_images)?;
            let _write = ctx.writing()?;
            let active = current.as_mut().filter(|state| state.matches(root, &session))
                .ok_or_else(|| AppError::input("请重新扫描当前文章"))?;
            let result = active.apply(&profile, &preview)?;
            *current = None;
            encode(result)
        }
        RepoRequest::CloseArticleImages { session } => {
            let mut current = process::lock(&ctx.article_images)?;
            if current.as_ref().is_some_and(|state| state.matches(root, &session)) {
                *current = None;
            }
            Ok(Value::Null)
        }
        RepoRequest::ReadArticleFormulas { kind, path } => {
            encode(article_formulas::read(root, &profile, kind, &path)?)
        }
        RepoRequest::ApplyArticleFormulas { kind, path, revision, edits } => {
            let _write = ctx.writing()?;
            encode(article_formulas::apply(root, &profile, kind, &path, &revision, &edits)?)
        }
        RepoRequest::ImportImage { kind, source } => {
            let _write = ctx.writing()?;
            encode(content::import_image(root, &profile, kind, &source)?)
        }
        RepoRequest::OpenEditor { path } => {
            let target = path
                .as_deref()
                .map(|p| config::confined(root, p))
                .transpose()?
                .unwrap_or_else(|| root.to_path_buf());
            if !target.exists() {
                return Err(AppError::input("文件已移动或删除"));
            }
            let editor = if settings.editor.is_empty() {
                vscode()?
            } else {
                PathBuf::from(&settings.editor)
            };
            check_editor(&editor).map_err(|_| {
                AppError::new(
                    "editor",
                    "外部编辑器路径无效。请在「设置 → 常规 → 外部编辑器」中重新选择",
                )
            })?;
            editor_command(&editor, root, &target).spawn().map_err(|err| {
                AppError::new(
                    "editor_launch",
                    format!("无法启动外部编辑器。{}", AppError::from(err)),
                )
            })?;
            Ok(Value::Null)
        }
        RepoRequest::Reveal { path } => {
            let target = path
                .as_deref()
                .map(|p| config::confined(root, p))
                .transpose()?
                .unwrap_or_else(|| root.to_path_buf());
            if !target.exists() {
                return Err(AppError::input("文件已移动或删除"));
            }
            if target.is_dir() {
                open::that_detached(config::display(&target))?;
            } else {
                let explorer = PathBuf::from(
                    std::env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into()),
                )
                .join("explorer.exe");
                let mut command = process::command(&explorer, root);
                let target = config::display(&target);
                // Explorer parses /select, separately from the quoted path.
                #[cfg(windows)]
                command.raw_arg(format!(r#"/select,"{target}""#));
                #[cfg(not(windows))]
                command.arg(format!("/select,{target}"));
                command.spawn()?;
            }
            Ok(Value::Null)
        }
        RepoRequest::Deployment { sha } => {
            let remote = repo
                .remote_url(&profile.remote)
                .ok_or_else(|| AppError::input("没有配置 GitHub 发布远端"))?;
            encode(deployment::query(
                &repo,
                proxy,
                &remote,
                &profile,
                &stored,
                sha.as_deref(),
            )?)
        }
        RepoRequest::PreviewInfo | RepoRequest::PreviewStart | RepoRequest::PreviewInstall => {
            if settings.active.as_deref() != Some(root) {
                return Err(AppError::input("请先切换到该仓库"));
            }
            let (project, info) = preview::Project::load(root, &ctx.tools, &ctx.data, &profile)?;
            match op {
                RepoRequest::PreviewInfo => encode(info),
                _ => {
                    let current = process::lock(&ctx.settings)?;
                    if current.active.as_deref() != Some(root) {
                        return Err(AppError::input("请先切换到该仓库"));
                    }
                    encode(ctx.preview.start(
                        project,
                        &current.proxy,
                        matches!(op, RepoRequest::PreviewInstall),
                    )?)
                }
            }
        }
    }
}

fn check_editor(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || !path.is_file()
        || !path
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case("exe"))
    {
        return Err(AppError::input("请选择外部编辑器的 .exe 文件"));
    }
    Ok(())
}

fn editor_command(editor: &Path, root: &Path, target: &Path) -> std::process::Command {
    let mut command = process::command(editor, root);
    if target.is_file()
        && editor.file_name().is_some_and(|name| {
            name.eq_ignore_ascii_case("Code.exe") || name.eq_ignore_ascii_case("Code - Insiders.exe")
        })
    {
        // Markdown previews can load repository assets when the file belongs to the workspace.
        command.arg(config::display(root));
    }
    command.arg(config::display(target));
    command
}

fn vscode() -> Result<PathBuf> {
    let paths = std::env::var_os("PATH").unwrap_or_default();
    for path in std::env::split_paths(&paths).filter(|p| p.is_absolute()) {
        for candidate in [
            path.join("Code.exe"),
            path.parent().unwrap_or(&path).join("Code.exe"),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    for key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(key) {
            for sub in [
                "Programs/Microsoft VS Code/Code.exe",
                "Microsoft VS Code/Code.exe",
            ] {
                let path = PathBuf::from(&base).join(sub);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }
    }
    Err(AppError::new(
        "editor",
        "未找到可用的外部编辑器。请在「设置 → 常规 → 外部编辑器」中选择",
    ))
}

fn data_locations(app: &AppHandle) -> Result<(PathBuf, PathBuf)> {
    let exe = std::env::current_exe()?;
    if let Some(folder) = exe.parent() {
        if folder.join("portable.flag").is_file() {
            let data = folder.join("BlogManager-data");
            return Ok((data.clone(), data.join("tools")));
        }
    }
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|e| AppError::new("path", e.to_string()))?;
    Ok((data.clone(), data.join("tools")))
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let (data, tools) = data_locations(app.handle())?;
            app.manage(Arc::new(Context::new(data, tools)?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![api, moment_photo_preview])
        .build(tauri::generate_context!())
        .expect("BlogManager failed to initialize");
    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = app.try_state::<Arc<Context>>() {
                state.preview.stop();
                if let Ok(mut watcher) = state.watcher.lock() {
                    watcher.take();
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vscode_opens_an_article_in_the_repository_workspace() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let article = root.join("article.md");
        fs::write(&article, "# Example").unwrap();
        let root_arg = config::display(root);
        let article_arg = config::display(&article);
        let root_arg = std::ffi::OsStr::new(&root_arg);
        let article_arg = std::ffi::OsStr::new(&article_arg);
        for editor in ["Code.exe", "Code - Insiders.exe"] {
            let command = editor_command(Path::new(editor), root, &article);
            assert_eq!(command.get_args().collect::<Vec<_>>(), [root_arg, article_arg]);
        }
        let command = editor_command(Path::new("editor.exe"), root, &article);
        assert_eq!(command.get_args().collect::<Vec<_>>(), [article_arg]);
        let command = editor_command(Path::new("Code.exe"), root, root);
        assert_eq!(command.get_args().collect::<Vec<_>>(), [root_arg]);
    }

    #[test]
    fn partial_preferences_persist_without_overwriting_other_fields() {
        let data = tempfile::tempdir().unwrap();
        let settings_file = data.path().join("settings.json");
        let editor = data.path().join("editor.exe");
        fs::write(&editor, []).unwrap();
        let context = Context::new(data.path().into(), data.path().join("tools")).unwrap();
        assert!(!process::lock(&context.settings).unwrap().auto_fetch);
        let save = |payload| {
            let Request::Preferences(changes) = serde_json::from_value(payload).unwrap() else {
                unreachable!();
            };
            context.update_preferences(changes)
        };

        save(json!({ "action": "preferences", "editor": editor })).unwrap();
        save(json!({
            "action": "preferences",
            "proxy": { "mode": "http", "host": "127.0.0.1", "port": 8080 }
        }))
        .unwrap();
        fs::remove_file(&editor).unwrap();
        save(json!({ "action": "preferences", "theme": "dark" })).unwrap();
        save(json!({ "action": "preferences", "autoFetch": true })).unwrap();
        assert!(save(json!({ "action": "preferences", "editor": "missing.exe" })).is_err());

        let stored = config::read_settings(&settings_file).unwrap();
        assert!(matches!(stored.theme, Theme::Dark));
        assert_eq!(stored.editor, editor.to_str().unwrap());
        assert_eq!(stored.proxy.port, 8080);
        assert!(stored.auto_fetch);

        save(json!({ "action": "preferences", "editor": "" })).unwrap();
        save(json!({ "action": "preferences", "autoFetch": false })).unwrap();
        let stored = config::read_settings(&settings_file).unwrap();
        assert!(stored.editor.is_empty());
        assert!(matches!(stored.theme, Theme::Dark));
        assert_eq!(stored.proxy.port, 8080);
        assert!(!stored.auto_fetch);
    }
}
