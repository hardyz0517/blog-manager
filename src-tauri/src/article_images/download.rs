use super::source::{read_limited, remote_name, Format};
use crate::{
    content::MAX_IMAGE_BYTES,
    process::{AppError, Result},
};
use reqwest::{
    blocking::{Client, Response},
    dns::{Addrs, Name, Resolve, Resolving},
    header::{CONTENT_TYPE, LOCATION},
};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::Arc,
    time::{Duration, Instant},
};
use url::{Host, Url};

const MAX_REDIRECTS: usize = 5;

pub fn check_url(url: &Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(AppError::input("只允许无登录信息的 HTTP/HTTPS 图片地址"));
    }
    let allowed = match url.host() {
        Some(Host::Ipv4(ip)) => public_ipv4(ip),
        Some(Host::Ipv6(ip)) => public_ipv6(ip),
        Some(Host::Domain(domain)) => {
            let domain = domain.trim_end_matches('.');
            domain.contains('.')
                && ![
                    ".localhost",
                    ".local",
                    ".internal",
                    ".home.arpa",
                    ".test",
                    ".invalid",
                ]
                .iter()
                .any(|suffix| domain.ends_with(suffix))
        }
        None => false,
    };
    if !allowed {
        return Err(AppError::input("仅允许下载公网图片"));
    }
    Ok(())
}

fn public_ipv4(ip: Ipv4Addr) -> bool {
    !matches!(
        ip.octets(),
        [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
    )
}

fn public_ipv6(ip: Ipv6Addr) -> bool {
    matches!(ip.segments()[0], 0x2000..=0x3fff)
        && !matches!(
            ip.segments(),
            [0x2001, 0..=0x01ff | 0x0db8, ..] | [0x2002, ..] | [0x3fff, ..]
        )
}

struct PublicResolver;

impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses: Vec<_> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if addresses.is_empty()
                || addresses.iter().any(|address| match address.ip() {
                    IpAddr::V4(ip) => !public_ipv4(ip),
                    IpAddr::V6(ip) => !public_ipv6(ip),
                })
            {
                return Err(Box::new(std::io::Error::other("non-public DNS answer")) as _);
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

pub fn client() -> Result<Client> {
    // Connect to the checked DNS results directly. HTTP/SOCKS proxies can resolve
    // the target themselves, bypassing both the address filtering and DNS pinning.
    Client::builder()
        .dns_resolver(Arc::new(PublicResolver))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(network_error)
}

fn network_error(error: reqwest::Error) -> AppError {
    let message = if error.is_timeout() {
        "下载图片超时"
    } else if error.is_connect() {
        "无法连接图片服务器，或 DNS 解析返回非公网地址"
    } else {
        "图片下载失败"
    };
    // The request URL may contain a signed query string.
    AppError::new("network", message)
}

pub fn download(
    client: &Client,
    url: &Url,
    deadline: Instant,
) -> Result<(String, String, Vec<u8>)> {
    let mut current = url.clone();
    for hop in 0..=MAX_REDIRECTS {
        check_url(&current)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::new("network", "本次预览的远程下载已超时"));
        }
        let response = client
            .get(current.clone())
            .timeout(remaining.min(Duration::from_secs(20)))
            .send()
            .map_err(network_error)?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hop == MAX_REDIRECTS {
                break;
            }
            let next = response
                .headers()
                .get(LOCATION)
                .and_then(|header| header.to_str().ok())
                .and_then(|target| current.join(target).ok())
                .ok_or_else(|| AppError::new("network", "图片跳转没有有效的目标地址"))?;
            current = next;
            continue;
        }
        return read_response(response, url);
    }
    Err(AppError::new("network", "图片跳转次数超过限制"))
}

fn read_response(response: Response, original: &Url) -> Result<(String, String, Vec<u8>)> {
    let status = response.status().as_u16();
    if status != 200 {
        return Err(AppError::new(
            "network",
            format!("服务器返回 HTTP {status}"),
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_IMAGE_BYTES)
    {
        return Err(AppError::input("图片超过 40 MB"));
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        .unwrap_or("");
    let format = Format::from_mime(mime)?;
    let (stem, extension) = remote_name(original, format)?;
    let bytes = read_limited(response)?;
    format.validate(&bytes, true)?;
    Ok((stem, extension, bytes))
}
