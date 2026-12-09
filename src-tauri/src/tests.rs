use crate::{
    config::{self, Kind, Profile, Proxy, ProxyMode},
    content, git, preview, process,
};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

struct Fixture {
    _storage: tempfile::TempDir,
    root: PathBuf,
    tools: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let storage = tempfile::tempdir().unwrap();
        let root = storage.path().join("博客 worktree");
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let tools = storage.path().join("tools");
        let fixture = Self {
            _storage: storage,
            root,
            tools,
        };
        fixture.run(&["init", "-b", "main"]);
        fixture.run(&["config", "--local", "core.autocrlf", "false"]);
        fixture.run(&["config", "--local", "user.name", "Fixture"]);
        fixture.run(&["config", "--local", "user.email", "fixture@example.invalid"]);
        fixture
    }
    fn repo(&self) -> git::Repo<'_> {
        git::Repo {
            root: &self.root,
            tools: &self.tools,
        }
    }
    fn run(&self, args: &[&str]) -> String {
        self.repo().run(args).unwrap()
    }
    fn write(&self, path: &str, data: impl AsRef<[u8]>) {
        let file = self.root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, data).unwrap();
    }
}

#[test]
fn empty_index_and_selected_commit_with_rename_and_concurrent_changes() {
    let fixture = Fixture::new();
    let repo = fixture.repo();
    let profile = Profile::default();
    let initial = serde_json::to_value(repo.status(&profile, None).unwrap()).unwrap();
    assert!(initial["head"].is_null());
    assert!(initial["lastFetch"].is_null());
    assert_eq!(
        git::root(&fixture.tools, &fixture.root).unwrap(),
        fixture.root
    );

    fixture.write("动态 甲.md", "标题\r\n内容\r\n");
    fixture.write("未跟踪 [图].md", "新增中文\n");
    let untracked = serde_json::to_value(
        repo.diff("未跟踪 [图].md", None, git::Layer::Untracked, None, None)
            .unwrap(),
    )
    .unwrap();
    assert!(untracked["text"].as_str().unwrap().contains("+新增中文"));
    repo.stage(&["动态 甲.md".into()], true).unwrap();
    let initial_review = repo.review(&profile).unwrap();
    let first = repo.commit(&profile, &initial_review, "first").unwrap();
    assert_eq!(
        fixture.run(&["ls-tree", "-r", "--name-only", &first]),
        "动态 甲.md"
    );

    fixture.write("动态 甲.md", "标题\r\n内容\r\n暂存\r\n");
    repo.stage(&["动态 甲.md".into()], true).unwrap();
    fixture.write("动态 甲.md", "标题\r\n内容\r\n暂存\r\n工作树\r\n");
    let approved = repo.review(&profile).unwrap();
    let index = serde_json::to_value(
        repo.diff("动态 甲.md", None, git::Layer::Index, None, Some(&approved))
            .unwrap(),
    )
    .unwrap();
    let index = index["text"].as_str().unwrap();
    assert!(index.contains("+暂存") && !index.contains("工作树"));
    let working = serde_json::to_value(
        repo.diff("动态 甲.md", None, git::Layer::Worktree, None, None)
            .unwrap(),
    )
    .unwrap();
    assert!(working["text"].as_str().unwrap().contains("+工作树"));

    repo.stage(&["未跟踪 [图].md".into()], true).unwrap();
    assert_eq!(
        repo.commit(&profile, &approved, "reject").unwrap_err().code,
        "changed"
    );
    repo.stage(&["未跟踪 [图].md".into()], false).unwrap();
    let second = repo
        .commit(&profile, &approved, "exact selected index")
        .unwrap();
    assert!(!fixture
        .run(&["show", &format!("{second}:动态 甲.md")])
        .contains("工作树"));
    assert!(fixture.root.join("未跟踪 [图].md").exists());

    fixture.run(&["mv", "--", "动态 甲.md", "改名 & 动态.md"]);
    let status = serde_json::to_value(repo.status(&profile, None).unwrap()).unwrap();
    let rename = status["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["index"] == "R")
        .unwrap();
    assert_eq!(rename["oldPath"], "动态 甲.md");
    assert_eq!(rename["worktree"], "M");
    let historical = serde_json::to_value(repo.commit_files(&second).unwrap()).unwrap();
    assert_eq!(historical[0]["path"], "动态 甲.md");
    assert_eq!(
        serde_json::to_value(repo.history(None, false).unwrap()).unwrap()["local"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn stage_checks_operation_markers_in_separate_git_directory() {
    let fixture = Fixture::new();
    let git_dir = fixture.root.parent().unwrap().join("独立 git 目录");
    fixture.run(&["init", "--separate-git-dir", &config::display(&git_dir)]);
    fixture.write("动态.md", "内容\n");

    // Git resolves operation paths relative to its actual metadata directory.
    fs::write(git_dir.join("BISECT_START"), "main\n").unwrap();
    let repo = fixture.repo();
    let paths = ["动态.md".into()];
    let status = serde_json::to_value(repo.status(&Profile::default(), None).unwrap()).unwrap();
    assert_eq!(status["operation"], "Bisect");
    assert_eq!(repo.stage(&paths, true).unwrap_err().code, "gitOperation");
    assert!(fixture.run(&["ls-files"]).is_empty());

    fs::remove_file(git_dir.join("BISECT_START")).unwrap();
    repo.stage(&paths, true).unwrap();
    assert_eq!(fixture.run(&["ls-files"]), "动态.md");
}

#[test]
fn fetch_pull_divergence_and_push_retry() {
    let fixture = Fixture::new();
    let repo = fixture.repo();
    let parent = fixture.root.parent().unwrap();
    let remote = parent.join("remote.git");
    let mirror = parent.join("mirror");
    let direct = Proxy {
        mode: ProxyMode::Direct,
        host: String::new(),
        port: 0,
    };
    let profile = Profile::default();
    let local_git =
        |dir: &Path, args: &[&str]| process::git(&fixture.tools, dir, args, None).unwrap();
    local_git(
        parent,
        &[
            "init",
            "--bare",
            "-b",
            "main",
            config::display(&remote).as_str(),
        ],
    );
    fixture.run(&["remote", "add", "origin", &config::display(&remote)]);
    fixture.write("start.md", "base\n");
    repo.stage(&["start.md".into()], true).unwrap();
    let commit = repo
        .commit(&profile, &repo.review(&profile).unwrap(), "first")
        .unwrap();
    let fetched = repo.fetch(&profile, &direct).unwrap();
    assert!(fetched.tips.is_empty());
    assert_eq!(
        repo.push(&profile, &direct, &fetched, Some(&"0".repeat(40)))
            .unwrap_err()
            .code,
        "changed"
    );
    assert_eq!(
        repo.push(&profile, &direct, &fetched, Some(&commit))
            .unwrap(),
        commit
    );
    local_git(
        parent,
        &[
            "clone",
            &config::display(&remote),
            &config::display(&mirror),
        ],
    );
    local_git(&mirror, &["config", "user.name", "Fixture"]);
    local_git(
        &mirror,
        &["config", "user.email", "fixture@example.invalid"],
    );
    fs::write(mirror.join("other.md"), "remote\n").unwrap();
    local_git(&mirror, &["add", "--", "other.md"]);
    local_git(&mirror, &["commit", "-m", "remote progress"]);
    local_git(&mirror, &["push", "origin", "main"]);
    let new = repo.fetch(&profile, &direct).unwrap();
    let status = serde_json::to_value(repo.status(&profile, Some(&new)).unwrap()).unwrap();
    assert_eq!(status["behind"], 1);
    let before = fixture.root.join("other.md");
    assert!(!before.exists());
    repo.fast_forward(&profile, &new).unwrap();
    assert!(before.exists());

    fixture.write("start.md", "local change\n");
    repo.stage(&["start.md".into()], true).unwrap();
    let only_local = repo
        .commit(&profile, &repo.review(&profile).unwrap(), "local change")
        .unwrap();
    fs::write(mirror.join("other.md"), "another remote change\n").unwrap();
    local_git(&mirror, &["add", "--", "other.md"]);
    local_git(&mirror, &["commit", "-m", "remote progress again"]);
    local_git(&mirror, &["push", "origin", "main"]);
    let diverged = repo.fetch(&profile, &direct).unwrap();
    let status = serde_json::to_value(repo.status(&profile, Some(&diverged)).unwrap()).unwrap();
    assert_eq!(status["behind"], 1);
    assert_eq!(status["ahead"], 1);
    assert!(repo.fast_forward(&profile, &diverged).is_err());
    assert_eq!(
        repo.push(&profile, &direct, &diverged, None)
            .unwrap_err()
            .code,
        "behind"
    );
    assert_eq!(fixture.run(&["rev-parse", "HEAD"]), only_local);

    let backup = parent.join("renamed-remote.git");
    fs::rename(&remote, &backup).unwrap();
    assert!(repo.fetch(&profile, &direct).is_err());
    assert_eq!(fixture.run(&["rev-parse", "HEAD"]), only_local);
    // Restore a working endpoint whose upstream is already an ancestor of the same local commit.
    fs::rename(&backup, &remote).unwrap();
    fixture.run(&["merge", "--no-edit", "origin/main"]);
    let merged = fixture.run(&["rev-parse", "HEAD"]);
    assert_eq!(
        repo.push(
            &profile,
            &direct,
            &repo.fetch(&profile, &direct).unwrap(),
            Some(&merged)
        )
        .unwrap(),
        merged
    );
    assert_eq!(fixture.run(&["rev-parse", "HEAD"]), merged);
}

#[test]
fn binary_deleted_and_conflict_diffs() {
    let fixture = Fixture::new();
    let repo = fixture.repo();
    let profile = Profile::default();
    fixture.write("file.md", "base\n");
    fixture.write("large.md", vec![b'x'; 2_001_000]);
    fixture.write("图片.png", b"\x89PNG\r\n\x1a\n\0pixels");
    repo.stage(&["file.md".into(), "图片.png".into()], true)
        .unwrap();
    repo.commit(&profile, &repo.review(&profile).unwrap(), "base")
        .unwrap();
    let large = serde_json::to_value(
        repo.diff("large.md", None, git::Layer::Untracked, None, None)
            .unwrap(),
    )
    .unwrap();
    assert!(large["notice"].as_str().unwrap().contains("2 MB"));
    fs::remove_file(fixture.root.join("图片.png")).unwrap();
    repo.stage(&["图片.png".into()], true).unwrap();
    let binary = serde_json::to_value(
        repo.diff("图片.png", None, git::Layer::Index, None, None)
            .unwrap(),
    )
    .unwrap();
    assert!(binary["before"]
        .as_str()
        .unwrap()
        .starts_with("data:image/png"));
    assert!(binary["after"].is_null());
    repo.stage(&["图片.png".into()], false).unwrap();
    fixture.run(&["restore", "--", "图片.png"]);
    fixture.run(&["branch", "other"]);
    fixture.write("file.md", "main\n");
    repo.stage(&["file.md".into()], true).unwrap();
    repo.commit(&profile, &repo.review(&profile).unwrap(), "main")
        .unwrap();
    fixture.run(&["switch", "other"]);
    fixture.write("file.md", "other\n");
    fixture.run(&["add", "--", "file.md"]);
    fixture.run(&["commit", "-m", "other"]);
    fixture.run(&["switch", "main"]);
    assert!(repo.run(&["merge", "other"]).is_err());
    let status = serde_json::to_value(repo.status(&profile, None).unwrap()).unwrap();
    assert_eq!(status["changes"][0]["conflict"], true);
    assert!(repo.review(&profile).is_err());
}

#[test]
fn content_follows_repo_templates_and_keeps_body_and_unknown_metadata() {
    let fixture = Fixture::new();
    let root = &fixture.root;
    let profile = Profile::default();
    fixture.write("blog/tags.yml", "oi:\n  label: 信息学竞赛\n");
    fixture.write(
        "src/presets/profileAuthors.ts",
        "const authors = { author: { name: displayName } };",
    );
    fixture.write(
        "src/data/profile.ts",
        "export const siteProfile = { displayName: 'Fixture' };",
    );
    fixture.write(
        "templates/blog-post.mdx",
        "---\ntitle: template\n---\n\n摘要\n\n{/* truncate */}\n",
    );
    let input = |kind, category, title, stem, authors, tags| {
        serde_json::from_value(serde_json::json!({
        "kind": kind, "category": category, "title": title, "description": "测试：\"引号\"", "stem": stem,
        "date": "2026-12-08T12:00:00+08:00", "authors": authors, "tags": tags, "draft": false, "body": "正文"
    })).unwrap()
    };
    let post = input(
        "blog",
        "题解",
        "标题：\"引号\"",
        "特殊 & 标题",
        vec!["author"],
        vec!["oi"],
    );
    let first = content::create(root, &profile, &post).unwrap();
    assert_eq!(first, "blog/题解/特殊 & 标题.mdx");
    assert_eq!(
        content::create(root, &profile, &post).unwrap(),
        "blog/题解/特殊 & 标题-2.mdx"
    );
    let note = input("docs", "物理", "静电", "", vec![], vec![]);
    assert_eq!(
        content::create(root, &profile, &note).unwrap(),
        "docs/物理/note-2026-12-08.md"
    );
    let moment = input("moments", "", "", "", vec![], vec![]);
    assert_eq!(
        content::create(root, &profile, &moment).unwrap(),
        "moments/2026-12-08.md"
    );
    assert_eq!(
        content::create(root, &profile, &moment).unwrap(),
        "moments/2026-12-08-2.md"
    );
    assert!(fs::read_to_string(root.join(&first))
        .unwrap()
        .contains("{/* truncate */}"));

    fixture.write(
        &first,
        "\u{feff}---\r\ntitle: 旧\r\ncustom: [a, b] # keep\r\n---\r\n\r\n正文\r\n",
    );
    let before = serde_json::to_value(content::metadata(root, &profile, &first).unwrap()).unwrap();
    let revision = before["revision"].as_str().unwrap();
    content::save_metadata(
        root,
        &profile,
        &first,
        revision,
        "title: 新\ncustom: [a, b] # keep\n",
    )
    .unwrap();
    let updated = fs::read_to_string(root.join(&first)).unwrap();
    assert_eq!(
        updated,
        "\u{feff}---\r\ntitle: 新\r\ncustom: [a, b] # keep\r\n---\r\n\r\n正文\r\n"
    );
    assert!(content::save_metadata(root, &profile, &first, revision, "title: overwrite").is_err());

    assert!(config::confined(root, "blog/../notes.md").is_err());
    assert!(config::confined(root, "blog/COM1.txt").is_err());
    assert!(config::confined(root, "blog/data.md:other").is_err());
    let sample = fixture.root.parent().unwrap().join("图 像.png");
    fs::write(&sample, b"\x89PNG\r\n\x1a\n\0pixels").unwrap();
    let image = serde_json::to_value(
        content::import_image(root, &profile, Kind::Moments, &sample).unwrap(),
    )
    .unwrap();
    let duplicate = serde_json::to_value(
        content::import_image(root, &profile, Kind::Moments, &sample).unwrap(),
    )
    .unwrap();
    assert!(image["publicUrl"]
        .as_str()
        .unwrap()
        .starts_with("/img/moments/"));
    assert_ne!(image["path"], duplicate["path"]);
    assert!(root.join(image["path"].as_str().unwrap()).exists());
}

#[test]
fn settings_roundtrip_and_proxy_without_global_changes() {
    let storage = tempfile::tempdir().unwrap();
    let file = storage.path().join("settings.json");
    let mut settings = config::read_settings(&file).unwrap();
    settings.theme = config::Theme::Dark;
    settings.proxy.mode = ProxyMode::Http;
    settings.proxy.host = "127.0.0.1".into();
    settings.proxy.port = 9;
    config::write_settings(&file, &settings).unwrap();
    let next = config::read_settings(&file).unwrap();
    assert!(matches!(next.theme, config::Theme::Dark));
    assert_eq!(
        process::proxy_url(&next.proxy, "gh").unwrap().as_deref(),
        Some("http://127.0.0.1:9")
    );
    settings.proxy.mode = ProxyMode::Socks5;
    config::write_settings(&file, &settings).unwrap();
    assert!(process::proxy_url(&settings.proxy, "gh").is_err());
    assert_eq!(
        process::proxy_url(&settings.proxy, "git")
            .unwrap()
            .as_deref(),
        Some("socks5h://127.0.0.1:9")
    );
}

#[test]
#[ignore = "Requires the development machine's Node.js with npm"]
fn npm_preview_starts_with_busy_port_and_stops() {
    let fixture = Fixture::new();
    fixture.write("package.json", r#"{"name":"test-preview","version":"1.0.0","scripts":{"start":"node serve.cjs"},"engines":{"node":">=20.0"}} "#);
    fixture.write("package-lock.json", r#"{"name":"test-preview","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"test-preview","version":"1.0.0"}}}"#);
    fixture.write("serve.cjs", "const port = +process.argv[process.argv.indexOf('--port') + 1];require('http').createServer((req,res)=>res.end('test')).listen(port,'127.0.0.1',()=>console.log('ready'));");
    let support = fixture.root.parent().unwrap().join("app-data");
    let profile = Profile::default();
    let direct = Proxy {
        mode: ProxyMode::Direct,
        host: String::new(),
        port: 0,
    };
    let runtime = preview::Preview::default();
    let (project, install) =
        preview::Project::load(&fixture.root, &fixture.tools, &support, &profile).unwrap();
    assert!(install.node_version.is_some());
    assert!(!install.dependencies_installed);
    assert!(!install.dependencies_current);
    let installing = runtime.start(project, &direct, true).unwrap();
    assert_eq!(installing.root.as_deref(), Some(fixture.root.as_path()));
    assert_eq!(installing.operation, Some("install"));
    let wait = |expected| {
        let until = Instant::now() + Duration::from_secs(25);
        loop {
            let now = runtime.snapshot().unwrap();
            if now.phase == expected {
                break now;
            }
            assert!(
                now.phase != "failed" && Instant::now() < until,
                "preview phase: {} {}",
                now.phase,
                now.detail.unwrap_or_default()
            );
            std::thread::sleep(Duration::from_millis(150));
        }
    };
    wait("installed");
    let (project, install) =
        preview::Project::load(&fixture.root, &fixture.tools, &support, &profile).unwrap();
    assert!(install.dependencies_installed);
    assert!(install.dependencies_current);
    let busy = std::net::TcpListener::bind("127.0.0.1:3000").ok();
    runtime.start(project, &direct, false).unwrap();
    let state = wait("running");
    assert_eq!(state.root.as_deref(), Some(fixture.root.as_path()));
    assert_eq!(state.operation, Some("serve"));
    assert!(runtime.stop_run(&fixture.root, installing.run_id).is_err());
    assert!(runtime.stop_run(&support, state.run_id).is_err());
    let address = state.url.unwrap().parse::<url::Url>().unwrap();
    if busy.is_some() {
        assert_ne!(address.port(), Some(3000));
    }
    assert_eq!(address.host_str(), Some("127.0.0.1"));
    assert_eq!(state.port, address.port());
    runtime.stop_run(&fixture.root, state.run_id).unwrap();
    let stopped = wait("stopped");
    assert_eq!(stopped.port, state.port);
    assert!(stopped.url.is_none());
    assert!(std::net::TcpStream::connect(("127.0.0.1", address.port().unwrap())).is_err());

    fixture.write(
        "serve.cjs",
        "console.error('fixture startup error'); process.exit(7);",
    );
    let (project, _) =
        preview::Project::load(&fixture.root, &fixture.tools, &support, &profile).unwrap();
    let next = runtime.start(project, &direct, false).unwrap();
    assert!(next.run_id > state.run_id);
    let failed = wait("failed");
    assert_eq!(failed.run_id, next.run_id);
    assert!(failed.url.is_none());
    assert!(failed.detail.unwrap().contains("进程已退出"));
    let retained = serde_json::to_value(runtime.snapshot().unwrap()).unwrap();
    assert!(retained["logCount"].as_u64().unwrap() >= 1);
    assert!(retained["logs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|log| log == "fixture startup error"));
}
