use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::process::Command;
use tempfile::TempDir;
use url::Url;

fn png() -> Vec<u8> {
    STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nfcAAAAASUVORK5CYII=").unwrap()
}

struct Fixture {
    _temp: TempDir,
    root: PathBuf,
    outside: PathBuf,
    profile: Profile,
}

impl Fixture {
    fn new(base: &str) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("site");
        let outside = temp.path().join("实验 资料");
        fs::create_dir_all(&outside).unwrap();
        for dir in ["blog/fixture", "docs", "static/img/site"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(
            root.join("docusaurus.config.ts"),
            format!("const siteUrl = 'https://public.example.org';\nconst baseUrl = '{base}';\n"),
        )
        .unwrap();
        fs::write(outside.join("图 一.PNG"), png()).unwrap();
        fs::write(outside.join("two.png"), png()).unwrap();
        fs::write(root.join("static/img/site/anchor.png"), png()).unwrap();
        fs::write(root.join("blog/fixture/near.png"), png()).unwrap();
        let root = root.canonicalize().unwrap();
        let profile = Profile::load(&root).unwrap();
        Self {
            _temp: temp,
            root,
            outside,
            profile,
        }
    }

    fn scan(&self, kind: Kind, name: &str, text: &str, references: Vec<Reference>) -> Session {
        fs::write(self.root.join(name), text).unwrap();
        let document = read(&self.root, &self.profile, kind, name).unwrap();
        Session::scan(
            &self.root,
            &self.profile,
            kind,
            name.into(),
            &document.revision,
            references,
        )
        .unwrap()
    }
}

fn references(text: &str, sources: &[(&str, Style)]) -> Vec<Reference> {
    let mut previous = 0;
    sources
        .iter()
        .map(|&(source, style)| {
            let start = previous + text[previous..].find(source).unwrap();
            let end = start + source.len();
            previous = end;
            Reference {
                at: start,
                source: source.into(),
                edit: Some(Edit { start, end, style }),
                issue: None,
            }
        })
        .collect()
}

#[test]
fn sources_resolve_relative_static_local_encoded_file_and_site_images() {
    let fixture = Fixture::new("/project/");
    let root = &fixture.root;
    let article = root.join("blog/fixture/test.md");
    let site = Site::load(root, &fixture.profile).unwrap();
    let resolve = |path: &str, style| source::classify(root, &article, &site, path, style);
    for reference in [
        "./near.png",
        "/img/site/anchor.png",
        "@site/static/img/site/anchor.png",
    ] {
        assert!(matches!(
            resolve(reference, Style::Markdown).unwrap().0,
            Source::Repository(_)
        ));
    }
    assert!(matches!(
        resolve("/project/img/site/anchor.png", Style::Markdown)
            .unwrap()
            .0,
        Source::Site(_)
    ));
    let url = Url::from_file_path(fixture.outside.join("图 一.PNG")).unwrap();
    let (photo, _) = resolve(url.as_str(), Style::Markdown).unwrap();
    assert!(matches!(photo, Source::Local(_)));
    #[cfg(windows)]
    {
        let windows_path = config::display(&fixture.outside.join("图 一.PNG"));
        assert_eq!(photo, resolve(&windows_path, Style::Markdown).unwrap().0);
        assert_eq!(
            photo,
            resolve(&windows_path.replace(' ', "%20"), Style::Markdown)
                .unwrap()
                .0
        );
    }
    let (mapped, fragment) = resolve(
        "https://public.example.org/project/img/site/anchor.png#part",
        Style::Markdown,
    )
    .unwrap();
    assert!(matches!(mapped, Source::Site(_)));
    assert_eq!(fragment, "#part");
    for url in [
        "https://public.example.org/project/img/site/missing.png",
        "http://example.org/image",
        "https://example.net/p.png",
    ] {
        assert!(matches!(
            resolve(url, Style::Markdown).unwrap().0,
            Source::Remote(_)
        ));
    }
    assert!(resolve("./missing.png", Style::Markdown).is_err());
    assert!(resolve("file://server/share/image.png", Style::Markdown).is_err());
    assert!(resolve("data:image/png,raw", Style::Markdown).is_err());
    assert!(resolve("http://127.1/image", Style::Markdown).is_err());
    assert!(resolve("/project/img/site/anchor.png", Style::Markup).is_ok());
    assert_eq!(
        site.target(
            Path::new("docs/note/chemistry/test.md"),
            "static/img/docs/图 一.png",
            Style::Markdown
        )
        .unwrap(),
        "../../../static/img/docs/%E5%9B%BE%20%E4%B8%80.png"
    );
    assert_eq!(
        site.target(
            Path::new("docs/note/chemistry/test.md"),
            "static/img/docs/图 一.png",
            Style::Reference
        )
        .unwrap(),
        "/project/img/docs/%E5%9B%BE%20%E4%B8%80.png"
    );
}

#[test]
fn existing_managed_site_paths_become_relative_without_copying_images() {
    let fixture = Fixture::new("/project/");
    let article = "docs/note/chemistry/article.md";
    let article_path = fixture.root.join(article);
    let asset = fixture.root.join("static/img/docs/图 一.png");
    fs::create_dir_all(article_path.parent().unwrap()).unwrap();
    fs::create_dir_all(asset.parent().unwrap()).unwrap();
    fs::write(&asset, png()).unwrap();

    let original = "/img/docs/%E5%9B%BE%20%E4%B8%80.png";
    let updated_path = "../../../static/img/docs/%E5%9B%BE%20%E4%B8%80.png";
    let definition = "/project/img/docs/%E5%9B%BE%20%E4%B8%80.png";
    let public = "/img/site/anchor.png";
    let before = format!("![配图]({original} \"标题\")\r\n![已有]({updated_path})\r\n![站点]({public})\r\n![引用][pic]\r\n\r\n[pic]: {definition}\r\n");
    let refs = references(
        &before,
        &[
            (original, Style::Markdown),
            (updated_path, Style::Markdown),
            (public, Style::Markdown),
            (definition, Style::Reference),
        ],
    );
    let mut session = fixture.scan(Kind::Docs, article, &before, refs);
    let plan = session.prepare(&fixture.profile, vec![]).unwrap();
    assert!(plan.files.is_empty());
    assert_eq!(plan.changes.len(), 1);
    let id = plan.id.clone();
    assert_eq!(session.apply(&fixture.profile, &id).unwrap().changes, 1);
    let updated = fs::read_to_string(&article_path).unwrap();
    assert_eq!(updated, before.replacen(original, updated_path, 1));
    let file_url = Url::from_file_path(&article_path).unwrap();
    let resolved = file_url.join(updated_path).unwrap().to_file_path().unwrap();
    assert_eq!(
        resolved.canonicalize().unwrap(),
        asset.canonicalize().unwrap()
    );
    assert_eq!(fs::read(&asset).unwrap(), png());
    assert_eq!(fs::read_dir(asset.parent().unwrap()).unwrap().count(), 1);

    let refs = references(
        &updated,
        &[
            (updated_path, Style::Markdown),
            (updated_path, Style::Markdown),
            (public, Style::Markdown),
            (definition, Style::Reference),
        ],
    );
    let mut rescanned = fixture.scan(Kind::Docs, article, &updated, refs);
    assert!(rescanned
        .prepare(&fixture.profile, vec![])
        .unwrap()
        .changes
        .is_empty());
}

#[test]
fn remote_identifiers_use_the_domain_and_a_short_download_name() {
    use source::Format;

    let fixture = Fixture::new("/");
    let identifier = "gKm0CpW71K_lfED3TQuEty5DRi4byFvU2RPNojM1mRLgVftRhZ8CyplNA3U8KkFi";
    let address = format!("https://images.example.com/static/{identifier}?purpose=inline");
    let text = format!("![配图]({address})\n");
    let mut session = fixture.scan(
        Kind::Docs,
        "docs/remote-name.md",
        &text,
        references(&text, &[(&address, Style::Markdown)]),
    );
    let scan = session.summary();
    assert_eq!(scan.images[0].name, "images.example.com");
    assert_eq!(scan.images[0].references[0].source, address);
    assert!(session
        .prepare(&fixture.profile, vec![])
        .unwrap()
        .changes
        .is_empty());

    let url = Url::parse(&address).unwrap();
    assert_eq!(
        source::remote_name(&url, Format::Png).unwrap(),
        ("image".into(), "png".into())
    );
    let declared = Url::parse(&format!("https://images.example.com/{identifier}.PNG")).unwrap();
    assert_eq!(
        source::remote_name(&declared, Format::Png).unwrap(),
        ("image".into(), "PNG".into())
    );
    assert!(source::remote_name(&declared, Format::Jpeg).is_err());

    let named = Url::parse(
        "https://images.example.com/2026-illustrated-reference-diagram-for-molecular-geometry.png",
    )
    .unwrap();
    assert_eq!(
        source::remote_display_name(&named),
        "2026-illustrated-reference-diagram-for-molecular-geometry.png"
    );
    assert_eq!(
        source::remote_name(&named, Format::Png).unwrap(),
        (
            "2026-illustrated-reference-diagram-for-molecular-geometry".into(),
            "png".into()
        )
    );
}

#[test]
fn naming_retries_disk_and_preview_collisions_and_preserves_unicode() {
    let fixture = Fixture::new("/");
    let assets = "static/img/site";
    let occupied = format!("{assets}/图 一-aaaaaa.PNG");
    fs::write(fixture.root.join(&occupied), png()).unwrap();
    let reserved = HashSet::from([format!("{assets}/图 一-bbbbbb.png")]);
    let mut candidates = ["aaaaaa", "bbbbbb", "cccccc"].into_iter();
    let name = unique_target(
        &fixture.root,
        assets,
        &source::safe_stem("图 一"),
        "PNG",
        &reserved,
        || Ok(candidates.next().unwrap().into()),
    )
    .unwrap();
    assert_eq!(name, format!("{assets}/图 一-cccccc.PNG"));
    assert_eq!(source::safe_stem("这:张?图"), "这-张-图");
    for _ in 0..20 {
        let next = suffix().unwrap();
        assert_eq!(next.len(), 6);
        assert!(next
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()));
    }
}

#[test]
fn cancel_collision_and_external_edit_preserve_originals() {
    let fixture = Fixture::new("/");
    let name = "blog/fixture/article.md";
    let file = fixture.root.join(name);
    let source = Url::from_file_path(fixture.outside.join("two.png")).unwrap();
    let text = format!("![配图]({source})\r\n");
    let scan = || {
        fixture.scan(
            Kind::Blog,
            name,
            &text,
            references(&text, &[(source.as_str(), Style::Markdown)]),
        )
    };

    let mut cancelled = scan();
    cancelled.prepare(&fixture.profile, vec![]).unwrap();
    drop(cancelled);
    assert_eq!(fs::read_to_string(&file).unwrap(), text);
    assert!(!fixture.root.join("static/img/blog").exists());

    let mut collision = scan();
    let preview = collision.prepare(&fixture.profile, vec![]).unwrap();
    let id = preview.id.clone();
    let target = fixture.root.join(&preview.files[0].destination);
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(&target, b"another writer").unwrap();
    assert_eq!(
        collision.apply(&fixture.profile, &id).err().unwrap().code,
        "collision"
    );
    assert_eq!(fs::read(&target).unwrap(), b"another writer");
    assert_eq!(fs::read_to_string(&file).unwrap(), text);

    let mut external = scan();
    let id = external
        .prepare(&fixture.profile, vec![])
        .unwrap()
        .id
        .clone();
    fs::write(&file, "externally saved").unwrap();
    assert_eq!(
        external.apply(&fixture.profile, &id).err().unwrap().code,
        "changed"
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "externally saved");
}

#[test]
fn copy_and_markdown_failures_leave_the_original_article() {
    let fixture = Fixture::new("/");
    let name = "docs/article.md";
    let file = fixture.root.join(name);
    let source_path = fixture.outside.join("two.png");
    let source = Url::from_file_path(&source_path).unwrap();
    let text = format!("![图片]({source} \"标题\")\n");
    let scan = || {
        fixture.scan(
            Kind::Docs,
            name,
            &text,
            references(&text, &[(source.as_str(), Style::Markdown)]),
        )
    };

    let mut missing = scan();
    fs::remove_file(&source_path).unwrap();
    assert!(missing.prepare(&fixture.profile, vec![]).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), text);
    assert!(!fixture.root.join("static/img/docs").exists());
    fs::write(&source_path, png()).unwrap();

    let mut failed_write = scan();
    let plan = failed_write.prepare(&fixture.profile, vec![]).unwrap();
    let id = plan.id.clone();
    let target = fixture.root.join(&plan.files[0].destination);
    let original = target.parent().unwrap().join("original.png");
    fs::create_dir_all(original.parent().unwrap()).unwrap();
    fs::write(&original, png()).unwrap();
    let error = failed_write
        .apply_with(&fixture.profile, &id, |_, _, check| {
            check()?;
            assert_eq!(fs::read(&target).unwrap(), png());
            Err(AppError::new("io", "simulated atomic write failure"))
        })
        .err()
        .unwrap();
    assert_eq!(error.message, "simulated atomic write failure");
    assert!(!target.exists());
    assert_eq!(fs::read(original).unwrap(), png());
    assert_eq!(fs::read(source_path).unwrap(), png());
    assert_eq!(fs::read_to_string(&file).unwrap(), text);
}

#[test]
fn docusaurus_articles_keep_structure_and_use_one_copy_per_source() {
    let base = std::env::var("BLOGMANAGER_IMAGE_TEST_BASE").unwrap_or_else(|_| "/".into());
    let fixture = Fixture::new(&base);
    let file = Url::from_file_path(fixture.outside.join("图 一.PNG"))
        .unwrap()
        .to_string();
    let duplicate = Url::from_file_path(fixture.outside.join("two.png"))
        .unwrap()
        .to_string();
    let site = format!("https://public.example.org{base}img/site/anchor.png");
    let blog = format!(
        concat!(
        "---\r\ntitle: BlogManager image fixture\r\nslug: blogmanager-image-fixture\r\n---\r\n\r\n",
        "import diagram from '{file}';\r\n\r\n",
        "![Markdown]({file} \"标题\") ![本机]({duplicate})\r\n\r\n",
        "<img src={{diagram}} alt=\"Imported\" />\r\n\r\n",
        "<img src=\"{file}\" alt=\"Literal\" />\r\n\r\n",
        "![Site]({site})\r\n\r\n",
        "Inline code \x60![example](./keep.png)\x60\r\n"
    ),
        file = file,
        duplicate = duplicate,
        site = site
    );
    let blog_path = "blog/blogmanager-image-fixture.mdx";
    let mut refs = references(
        &blog,
        &[
            (&file, Style::Module),
            (&file, Style::Markdown),
            (&duplicate, Style::Markdown),
            (&file, Style::Markup),
            (&site, Style::Markdown),
        ],
    );
    let imported = blog.find("<img src={diagram}").unwrap();
    refs.insert(
        3,
        Reference {
            at: imported,
            source: file.clone(),
            edit: refs[0].edit,
            issue: None,
        },
    );
    let mut blog_scan = fixture.scan(Kind::Blog, blog_path, &blog, refs);

    let docs = format!(
        concat!(
            "---\ntitle: BlogManager image fixture\n---\n\n",
            "![Docs Markdown]({file})\n\n",
            "![Docs reference][picture]\n\n",
            "[picture]: {file} \"title\"\n\n",
            "<img src=\"{file}\" alt=\"HTML\" />\n"
        ),
        file = file
    );
    let docs_path = "docs/blogmanager-image-fixture.md";
    let mut refs = references(
        &docs,
        &[
            (&file, Style::Markdown),
            (&file, Style::Reference),
            (&file, Style::Markup),
        ],
    );
    refs[1].at = docs.find("![Docs reference]").unwrap();
    let mut docs_scan = fixture.scan(Kind::Docs, docs_path, &docs, refs);

    let command = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(&fixture.root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
    command(&["init", "-q"]);
    command(&["add", "--", blog_path, docs_path]);
    let blog_plan = blog_scan.prepare(&fixture.profile, vec![]).unwrap();
    assert_eq!(blog_plan.files.len(), 2);
    assert_eq!(blog_plan.changes.len(), 4);
    let blog_id = blog_plan.id.clone();
    let blog_asset = blog_plan.files[0].destination.clone();
    let docs_plan = docs_scan.prepare(&fixture.profile, vec![]).unwrap();
    assert_eq!(docs_plan.files.len(), 1);
    let docs_id = docs_plan.id.clone();
    let docs_asset = docs_plan.files[0].destination.clone();
    assert_eq!(
        blog_scan.apply(&fixture.profile, &blog_id).unwrap().files,
        2
    );
    assert_eq!(
        docs_scan.apply(&fixture.profile, &docs_id).unwrap().files,
        1
    );
    let changed_blog = fs::read_to_string(fixture.root.join(blog_path)).unwrap();
    let changed_docs = fs::read_to_string(fixture.root.join(docs_path)).unwrap();
    assert!(changed_blog.contains(&format!("import diagram from '@site/{blog_asset}';")));
    assert!(changed_blog.contains(" \"标题\")"));
    assert!(changed_blog.contains("Inline code \x60![example](./keep.png)\x60\r\n"));
    assert!(changed_blog.contains("![Markdown](../static/img/blog/"));
    assert!(changed_blog.contains("![Site](../static/img/site/anchor.png)"));
    assert!(!changed_blog.replace("\r\n", "").contains('\n'));
    assert!(changed_docs.contains("![Docs reference][picture]"));
    assert!(changed_docs.contains("![Docs Markdown](../static/img/docs/"));
    assert!(changed_docs.contains(&format!("[picture]: {base}img/docs/")));
    assert!(changed_docs.contains(" \"title\""));
    assert_eq!(fs::read(fixture.root.join(&blog_asset)).unwrap(), png());
    assert_eq!(fs::read(fixture.root.join(&docs_asset)).unwrap(), png());
    let status = command(&["status", "--porcelain", "-uall", "-z"]);
    for path in [blog_path, docs_path] {
        assert!(status.contains(&format!("AM {path}")));
    }
    assert!(status.contains("?? static/img/blog/") && status.contains("?? static/img/docs/"));

    if let Some(output) = std::env::var_os("BLOGMANAGER_IMAGE_TEST_OUTPUT") {
        let export = tempfile::tempdir_in(output).unwrap().keep();
        for directory in [
            "blog",
            "docs",
            "static/img/blog",
            "static/img/docs",
            "static/img/site",
        ] {
            fs::create_dir_all(export.join(directory)).unwrap();
        }
        for path in [blog_path, docs_path, "static/img/site/anchor.png"] {
            fs::copy(fixture.root.join(path), export.join(path)).unwrap();
        }
        for file in fs::read_dir(fixture.root.join("static/img/blog")).unwrap() {
            let file = file.unwrap();
            fs::copy(
                file.path(),
                export.join("static/img/blog").join(file.file_name()),
            )
            .unwrap();
        }
        fs::copy(fixture.root.join(&docs_asset), export.join(&docs_asset)).unwrap();
        println!("Generated site fixture at {}", export.display());
    }
}

#[test]
#[ignore = "contacts two public GitHub image endpoints"]
fn live_remote_download_preserves_failed_reference_and_uses_response_mime() {
    let fixture = Fixture::new("/");
    let name = "docs/remote.md";
    let good = "https://avatars.githubusercontent.com/u/583231";
    let missing = "https://raw.githubusercontent.com/github/explore/main/topics/unlikely-blogmanager-fixture/image.png";
    let text = format!("![Good]({good})\n![404]({missing})\n");
    let refs = references(
        &text,
        &[(good, Style::Markdown), (missing, Style::Markdown)],
    );
    let mut session = fixture.scan(Kind::Docs, name, &text, refs);
    let keep = session.prepare(&fixture.profile, vec![]).unwrap();
    assert!(keep.changes.is_empty() && keep.warnings.is_empty());
    let plan = session.prepare(&fixture.profile, vec![0, 1]).unwrap();
    assert_eq!(plan.files.len(), 1);
    assert!(plan.files[0].destination.ends_with(".png"));
    assert_eq!(plan.warnings.len(), 1);
    assert!(plan.warnings[0].message.contains("404"));
    let id = plan.id.clone();
    let result = session.apply(&fixture.profile, &id).unwrap();
    assert_eq!((result.files, result.changes, result.warnings), (1, 1, 1));
    let updated = fs::read_to_string(fixture.root.join(name)).unwrap();
    assert!(updated.contains("![Good](../static/img/docs/583231-"));
    assert!(updated.contains(&format!("![404]({missing})")));
}
