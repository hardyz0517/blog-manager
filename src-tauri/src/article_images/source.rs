use super::Style;
use crate::{
    config::{self, confined, relative, Profile},
    content::{read_small, MAX_IMAGE_BYTES},
    git,
    process::{AppError, Result},
};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
    sync::LazyLock,
};
use url::Url;

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub enum Source {
    Repository(PathBuf),
    Local(PathBuf),
    Site(PathBuf),
    Remote(Url),
}

#[derive(Debug, PartialEq)]
pub struct Site {
    pub base: Option<String>,
    origins: Vec<Url>,
    default_static: bool,
}

static SITE_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)^\s*(?:const\s+siteUrl\s*=|url\s*:)\s*['"]([^'"\r\n]+)['"]\s*[,;]?\s*$"#)
        .unwrap()
});
static BASE_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)^\s*(?:const\s+baseUrl\s*=|baseUrl\s*:)\s*['"](/[^'"\r\n]*)['"]\s*[,;]?\s*$"#)
        .unwrap()
});

impl Site {
    pub fn load(root: &Path, profile: &Profile) -> Result<Self> {
        let mut configuration = String::new();
        for name in [
            "docusaurus.config.ts",
            "docusaurus.config.js",
            "docusaurus.config.mjs",
            "docusaurus.config.cjs",
            "docusaurus.config.mts",
            "docusaurus.config.cts",
        ] {
            let path = confined(root, name)?;
            if path.is_file() {
                configuration = read_small(&path, 512_000)?;
                break;
            }
        }
        let origins = SITE_URL
            .captures_iter(&configuration)
            .map(|capture| capture[1].to_owned())
            .chain(std::iter::once(profile.website.clone()))
            .filter_map(|value| Url::parse(&value).ok())
            .filter(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some())
            .collect();
        let base = if configuration.is_empty() {
            Some("/".into())
        } else {
            BASE_URL
                .captures(&configuration)
                .and_then(|capture| safe_base(&capture[1]))
        };
        Ok(Self {
            base,
            origins,
            default_static: !configuration.contains("staticDirectories"),
        })
    }

    pub fn target(&self, article: &Path, location: &str, style: Style) -> Result<String> {
        match style {
            Style::Module => Ok(format!("@site/{location}")),
            Style::Markdown => Ok(relative_markdown_path(article, Path::new(location))),
            Style::Markup | Style::Reference => self.public_target(location),
        }
    }

    fn public_target(&self, location: &str) -> Result<String> {
        if !self.default_static {
            return Err(AppError::input("站点使用自定义静态目录，已保留图片引用"));
        }
        self.base
            .as_ref()
            .zip(location.strip_prefix("static/"))
            .map(|(base, path)| format!("{base}{}", encode_path(path)))
            .ok_or_else(|| AppError::input("无法确定图片的站点地址，已保留图片引用"))
    }

    fn public_path<'a>(&self, path: &'a str) -> Option<&'a str> {
        self.base.as_ref().and_then(|base| path.strip_prefix(base))
    }
}

fn relative_markdown_path(article: &Path, image: &Path) -> String {
    let parent = article.parent().unwrap_or_else(|| Path::new(""));
    let shared = parent
        .components()
        .zip(image.components())
        .take_while(|(left, right)| left == right)
        .count();
    let levels = parent.components().count() - shared;
    let prefix = if levels == 0 {
        "./".into()
    } else {
        "../".repeat(levels)
    };
    let image: PathBuf = image.components().skip(shared).collect();
    prefix + &encode_path(&image.to_string_lossy().replace('\\', "/"))
}

fn managed_image_path(path: &str) -> bool {
    path.starts_with("static/img/blog/") || path.starts_with("static/img/docs/")
}

fn safe_base(base: &str) -> Option<String> {
    if !base.ends_with('/')
        || base.starts_with("//")
        || base.split('/').any(|part| {
            matches!(part, "." | "..")
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        })
    {
        return None;
    }
    Some(base.to_owned())
}

pub fn decode(value: &str) -> Result<String> {
    percent_decode_str(value)
        .decode_utf8()
        .map(|text| text.into_owned())
        .map_err(|_| AppError::input("图片路径的 URL 编码无效"))
}

fn encode_path(value: &str) -> String {
    use percent_encoding::{AsciiSet, CONTROLS};
    const ESCAPE: &AsciiSet = &CONTROLS
        .add(b' ')
        .add(b'"')
        .add(b'#')
        .add(b'%')
        .add(b'&')
        .add(b'\'')
        .add(b'(')
        .add(b')')
        .add(b'<')
        .add(b'>')
        .add(b'?')
        .add(b'\x60')
        .add(b'{')
        .add(b'}')
        .add(b'\\');
    utf8_percent_encode(value, ESCAPE).to_string()
}

pub fn fragment(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    // Encode from the decoded URL, including characters that would end an HTML or JS string.
    let decoded = decode(value).unwrap_or_else(|_| value.to_owned());
    format!("#{}", utf8_percent_encode(&decoded, NON_ALPHANUMERIC))
}

pub fn classify(
    root: &Path,
    article: &Path,
    site: &Site,
    value: &str,
    style: Style,
) -> Result<(Source, String)> {
    if value.is_empty() || value.contains(['\0', '\r', '\n']) {
        return Err(AppError::input("图片地址为空或无效"));
    }
    if value.starts_with(r"\\") {
        return Err(AppError::input("不读取网络共享图片"));
    }
    let windows_drive = value
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphabetic)
        && value.as_bytes().get(1) == Some(&b':');
    if !windows_drive {
        let protocol_relative = value.starts_with("//").then(|| format!("https:{value}"));
        if let Ok(mut url) = Url::parse(protocol_relative.as_deref().unwrap_or(value)) {
            let hash = fragment(url.fragment().unwrap_or(""));
            return match url.scheme() {
                "http" | "https" => {
                    if url.username().is_empty() && url.password().is_none() {
                        if let Some(path) = same_site_file(root, site, &url)? {
                            return Ok((Source::Site(path), hash));
                        }
                    }
                    super::download::check_url(&url)?;
                    url.set_fragment(None);
                    Ok((Source::Remote(url), hash))
                }
                "file" if url.host_str().is_none_or(|host| host == "localhost") => {
                    let path = url
                        .to_file_path()
                        .map_err(|_| AppError::input("无效的 file URL"))?;
                    explicit_local(root, &path, site, style).map(|source| (source, hash))
                }
                "file" => Err(AppError::input("不读取网络共享图片")),
                _ => Err(AppError::input("只支持文件路径和 HTTP/HTTPS 图片")),
            };
        }
    }
    if windows_drive {
        let path = Path::new(value);
        return match explicit_local(root, path, site, style) {
            Err(error) if error.code == "missing" && value.contains('%') => {
                explicit_local(root, Path::new(&decode(value)?), site, style)
            }
            result => result,
        }
        .map(|source| (source, String::new()));
    }

    let (path, hash) = value.split_once('#').unwrap_or((value, ""));
    let (path, query) = path
        .split_once('?')
        .map_or((path, None), |(path, query)| (path, Some(query)));
    let hash = fragment(hash);
    let path = if style == Style::Module {
        path.to_owned()
    } else {
        decode(path)?
    };
    if path.starts_with(r"\\") || path.starts_with("//") {
        return Err(AppError::input("无效的仓库图片路径"));
    }
    if let Some(path) = path.strip_prefix("@site/") {
        let path = confined(root, path)?;
        if matches!(style, Style::Markup | Style::Reference) {
            return explicit_local(root, &path, site, style).map(|source| (source, hash));
        }
        return markdown_repo_image(root, &path, style == Style::Markdown && query.is_none())
            .map(|source| (source, hash));
    }
    if path.starts_with('/') {
        if style == Style::Module || !site.default_static {
            return Err(AppError::input("无法确定此绝对路径对应的站点静态目录"));
        }
        // Markdown supports unprefixed static URLs even on subpath deployments.
        if style == Style::Markdown {
            let plain = confined(root, &format!("static{path}"))?;
            if plain.is_file() {
                return markdown_repo_image(root, &plain, query.is_none())
                    .map(|source| (source, hash));
            }
            if let Some(public) = site
                .public_path(&path)
                .filter(|public| *public != &path[1..])
            {
                let mapped = confined(root, &format!("static/{public}"))?;
                if mapped.is_file() {
                    check_local_format(&mapped)?;
                    return Ok((Source::Site(mapped), hash));
                }
            }
            return Err(AppError::new("missing", "站点静态图片不存在"));
        }
        if let Some(public) = site.public_path(&path) {
            let target = confined(root, &format!("static/{public}"))?;
            return local(root, &target).map(|source| (source, hash));
        }
        let target = confined(root, &format!("static{}", path))?;
        return explicit_local(root, &target, site, style).map(|source| (source, hash));
    }
    if style == Style::Module
        && !path.starts_with("./")
        && !path.starts_with("../")
        && !path.starts_with(r".\")
        && !path.starts_with(r"..\")
    {
        return Err(AppError::input("无法静态定位此 MDX 模块"));
    }
    let parent = article
        .parent()
        .ok_or_else(|| AppError::input("文章没有父目录"))?;
    if Path::new(&path).has_root() || starts_with_prefix(Path::new(&path)) {
        return Err(AppError::input("无效的相对图片路径"));
    }
    local(root, &parent.join(path)).map(|source| (source, hash))
}

fn starts_with_prefix(path: &Path) -> bool {
    matches!(path.components().next(), Some(Component::Prefix(_)))
}

fn markdown_repo_image(root: &Path, path: &Path, update: bool) -> Result<Source> {
    match local(root, path)? {
        Source::Repository(path) if update && managed_image_path(&relative(root, &path)?) => {
            Ok(Source::Site(path))
        }
        source => Ok(source),
    }
}

fn same_site_file(root: &Path, site: &Site, url: &Url) -> Result<Option<PathBuf>> {
    if !site.default_static
        || !site.origins.iter().any(|origin| {
            origin.origin() == url.origin()
                || origin.host() == url.host() && origin.port().is_none() && url.port().is_none()
        })
    {
        return Ok(None);
    }
    let Some(path) = site
        .base
        .as_ref()
        .and_then(|base| url.path().strip_prefix(base))
    else {
        return Ok(None);
    };
    let path = decode(path)?;
    let candidate = confined(root, &format!("static/{path}"))?;
    if candidate.is_file() {
        check_local_format(&candidate)?;
        return Ok(Some(candidate));
    }
    Ok(None)
}

fn explicit_local(root: &Path, path: &Path, site: &Site, style: Style) -> Result<Source> {
    match local(root, path)? {
        Source::Repository(path) => {
            if matches!(style, Style::Markdown | Style::Module)
                || site.public_target(&relative(root, &path)?).is_ok()
            {
                Ok(Source::Site(path))
            } else {
                Ok(Source::Local(path))
            }
        }
        source => Ok(source),
    }
}

fn local(root: &Path, path: &Path) -> Result<Source> {
    if !path.is_absolute() {
        return Err(AppError::input("请选择绝对图片路径"));
    }
    // Check every component in order, including those before a '..'.
    let mut resolved = PathBuf::new();
    for part in path.components() {
        match part {
            Component::Prefix(_) | Component::RootDir => resolved.push(part.as_os_str()),
            Component::Normal(name) => {
                config::file_component(
                    name.to_str()
                        .ok_or_else(|| AppError::input("图片路径不是 UTF-8"))?,
                )?;
                resolved.push(name);
                let info = match fs::symlink_metadata(&resolved) {
                    Ok(info) => info,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        return Err(AppError::new("missing", "本地图片不存在"));
                    }
                    Err(error) => return Err(error.into()),
                };
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if info.file_attributes() & 0x400 != 0 {
                        return Err(AppError::input("图片路径包含重解析点"));
                    }
                }
                if info.is_symlink() {
                    return Err(AppError::input("图片路径包含符号链接"));
                }
            }
            Component::CurDir => (),
            Component::ParentDir if !resolved.pop() => {
                return Err(AppError::input("图片路径超出磁盘范围"))
            }
            Component::ParentDir => (),
        }
    }
    let path = resolved.canonicalize()?;
    if !path.is_file() {
        return Err(AppError::input("本地图片不存在或路径不是文件"));
    }
    check_local_format(&path)?;
    if path.starts_with(root) {
        Ok(Source::Repository(path))
    } else {
        Ok(Source::Local(path))
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum Format {
    Png,
    Jpeg,
    Gif,
    Webp,
    Bmp,
    Ico,
    Svg,
    Avif,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
            Self::Bmp => "bmp",
            Self::Ico => "ico",
            Self::Svg => "svg",
            Self::Avif => "avif",
        }
    }

    pub fn from_extension(extension: &str) -> Option<Self> {
        Some(match extension.to_ascii_lowercase().as_str() {
            "png" => Self::Png,
            "jpg" | "jpeg" => Self::Jpeg,
            "gif" => Self::Gif,
            "webp" => Self::Webp,
            "bmp" => Self::Bmp,
            "ico" => Self::Ico,
            "svg" => Self::Svg,
            "avif" => Self::Avif,
            _ => return None,
        })
    }

    pub fn from_mime(value: &str) -> Result<Self> {
        let value = value
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let format = match value.as_str() {
            "image/jpeg" => Some(Self::Jpeg),
            "image/x-icon" | "image/vnd.microsoft.icon" => Some(Self::Ico),
            "image/svg+xml" => Some(Self::Svg),
            _ => value.strip_prefix("image/").and_then(Self::from_extension),
        };
        format.ok_or_else(|| AppError::input("响应的 MIME 类型不属于支持的图片格式"))
    }

    pub fn validate(self, bytes: &[u8], importing: bool) -> Result<()> {
        let valid = match self {
            Self::Webp => bytes.starts_with(b"RIFF") && git::image_type(bytes) == Some("webp"),
            Self::Ico => git::image_type(bytes) == Some("x-icon"),
            Self::Jpeg => git::image_type(bytes) == Some("jpeg"),
            Self::Avif => {
                bytes.get(4..8) == Some(b"ftyp")
                    && bytes.get(8..).is_some_and(|header| {
                        let length = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
                        header
                            .get(..length.saturating_sub(8))
                            .is_some_and(|brands| {
                                brands.chunks_exact(4).enumerate().any(|(index, flag)| {
                                    index != 1 && matches!(flag, b"avif" | b"avis")
                                })
                            })
                    })
            }
            Self::Svg => static_svg(bytes, importing),
            raster => git::image_type(bytes) == Some(raster.extension()),
        };
        if !valid {
            return Err(AppError::input(
                "图片内容与格式不符、已损坏或包含不支持的 SVG 内容",
            ));
        }
        Ok(())
    }
}

fn static_svg(bytes: &[u8], importing: bool) -> bool {
    use quick_xml::{events::Event, Reader};
    let mut xml = Reader::from_reader(bytes);
    let mut seen_root = false;
    let mut depth = 0;
    loop {
        match xml.read_event() {
            Ok(event @ (Event::Start(_) | Event::Empty(_))) => {
                let (tag, opens) = match event {
                    Event::Start(tag) => (tag, true),
                    Event::Empty(tag) => (tag, false),
                    _ => unreachable!(),
                };
                let name = tag.name();
                let local = tag.local_name();
                let name_lower = local.as_ref().to_ascii_lowercase();
                if depth == 0 {
                    if seen_root || name.as_ref() != b"svg" {
                        return false;
                    }
                    seen_root = true;
                }
                if importing
                    && (matches!(
                        name_lower.as_slice(),
                        b"script"
                            | b"foreignobject"
                            | b"style"
                            | b"animate"
                            | b"set"
                            | b"animatemotion"
                            | b"animatetransform"
                            | b"discard"
                            | b"handler"
                            | b"iframe"
                            | b"object"
                            | b"embed"
                            | b"audio"
                            | b"video"
                    ) || tag.attributes().any(|attr| {
                        let Ok(attr) = attr else { return true };
                        let key = attr.key.local_name();
                        let key = key.as_ref().to_ascii_lowercase();
                        let value = attr.value.as_ref();
                        let lower = value.to_ascii_lowercase();
                        key.starts_with(b"on")
                            || matches!(key.as_slice(), b"base" | b"src" | b"style")
                            || key == b"href" && !value.starts_with(b"#")
                            || value.contains(&b'\\')
                            || lower.windows(4).any(|part| part == b"url(")
                                && !lower.starts_with(b"url(#")
                    }))
                {
                    return false;
                }
                if opens {
                    depth += 1;
                }
            }
            Ok(Event::End(_)) if depth != 0 => depth -= 1,
            Ok(Event::Eof) => return seen_root && depth == 0,
            Ok(Event::DocType(_) | Event::PI(_)) if importing => return false,
            Ok(Event::Text(text)) if depth == 0 && !text.iter().all(u8::is_ascii_whitespace) => {
                return false
            }
            Ok(Event::End(_) | Event::CData(_)) if depth == 0 => return false,
            Ok(_) => (),
            Err(_) => return false,
        }
    }
}

fn check_local_format(path: &Path) -> Result<Format> {
    path.extension()
        .and_then(|text| text.to_str())
        .and_then(Format::from_extension)
        .ok_or_else(|| AppError::input("支持 PNG、JPEG、GIF、WebP、BMP、ICO、SVG、AVIF"))
}

pub fn read_image(path: &Path, importing: bool) -> Result<Vec<u8>> {
    let format = check_local_format(path)?;
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return Err(AppError::input("图片不是普通文件或超过 40 MB"));
    }
    let bytes = read_limited(file)?;
    format.validate(&bytes, importing)?;
    Ok(bytes)
}

pub fn read_limited(read: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    read.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(AppError::input("图片超过 40 MB"));
    }
    Ok(bytes)
}

fn remote_path_name(url: &Url) -> &str {
    url.path_segments()
        .and_then(|mut parts| parts.next_back())
        .unwrap_or("")
}

fn image_name_parts(name: &str) -> (&str, Option<(&str, Format)>) {
    if let Some((stem, extension)) = name.rsplit_once('.') {
        if let Some(format) = Format::from_extension(extension).filter(|_| !stem.is_empty()) {
            return (stem, Some((extension, format)));
        }
    }
    (name, None)
}

fn looks_like_identifier(stem: &str) -> bool {
    stem.len() >= 48
        && (stem.bytes().all(|byte| byte.is_ascii_hexdigit())
            || (stem
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                && stem.bytes().any(|byte| byte.is_ascii_uppercase())
                && stem.bytes().any(|byte| byte.is_ascii_digit())))
}

pub fn remote_display_name(url: &Url) -> String {
    let part = remote_path_name(url);
    let name = decode(part).unwrap_or_else(|_| part.to_owned());
    let (stem, _) = image_name_parts(&name);
    if name.is_empty() || looks_like_identifier(stem) {
        url.host_str().unwrap_or("远程图片").to_owned()
    } else {
        name
    }
}

pub fn remote_name(url: &Url, format: Format) -> Result<(String, String)> {
    let name = decode(remote_path_name(url))?.replace(['/', '\\'], "_");
    let (stem, declared) = image_name_parts(&name);
    let extension = match declared {
        Some((extension, declared)) if declared == format => extension,
        Some(_) => return Err(AppError::input("URL 的图片扩展名与响应格式不符")),
        None => format.extension(),
    };
    let stem = if looks_like_identifier(stem) {
        "image"
    } else {
        stem
    };
    Ok((stem.to_owned(), extension.to_owned()))
}

pub fn safe_stem(raw: &str) -> String {
    let stem: String = raw
        .chars()
        .take(72)
        .map(|value| {
            if value.is_control() || "<>:\"/\\|?*%#&\x60'{}[]!".contains(value) {
                '-'
            } else {
                value
            }
        })
        .collect();
    let stem = stem.trim_matches([' ', '.', '-']);
    if stem.is_empty() {
        "image".into()
    } else if config::file_component(&format!("{stem}-abcdef.png")).is_err() {
        format!("_{stem}")
    } else {
        stem.into()
    }
}
