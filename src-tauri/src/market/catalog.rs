//! The two public catalogs Nexum browses itself: the Gemini CLI extension
//! gallery and npm's search for OpenCode plugins. They are fetched by the
//! backend (the web view has no network access), cached in the data folder
//! and refreshed at most once a day or when the user asks. No images or
//! other remote content are ever loaded from them.

use super::{Item, Kinds, MarketError, Popularity, Verb};
use async_trait::async_trait;
use chrono::{DateTime, Duration as Age, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Time limit for one catalog request.
pub const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// The Gemini CLI extension gallery.
pub const GEMINI_URL: &str = "https://geminicli.com/extensions.json";
/// npm search for OpenCode plugins; `from` is appended per page.
pub const NPM_URL: &str =
    "https://registry.npmjs.org/-/v1/search?text=keywords:opencode-plugin&size=250&from=";
/// npm pages fetched at most (250 each).
const NPM_MAX_PAGES: usize = 20;
/// How old a cache may get before it is fetched again.
const MAX_AGE_HOURS: i64 = 24;

/// Which public catalog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogId {
    Gemini,
    Npm,
}

impl CatalogId {
    /// File name of its cache and the source shown on screen.
    fn names(self) -> (&'static str, &'static str) {
        match self {
            Self::Gemini => ("gemini.json", "geminicli.com"),
            Self::Npm => ("npm.json", "npmjs.com"),
        }
    }
}

/// Where a list came from and how fresh it is, for the screen's source line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogInfo {
    pub source: String,
    pub fetched_at: Option<DateTime<Utc>>,
    /// The refresh failed and this is the older cached copy.
    pub stale: bool,
    pub error: Option<String>,
}

/// Downloads a URL. Real code uses `HttpFetcher`; tests use a fake.
#[async_trait]
pub trait Fetcher: Send + Sync {
    async fn get(&self, url: &str) -> Result<Vec<u8>, String>;
}

/// The real fetcher: reqwest with rustls (aws-lc-rs, which negotiates
/// post-quantum hybrid key exchange), a time limit and Nexum's user agent.
pub struct HttpFetcher(reqwest::Client);

impl HttpFetcher {
    /// Builds the client.
    pub fn new() -> Result<Self, String> {
        reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(concat!("Nexum/", env!("CARGO_PKG_VERSION")))
            .build()
            .map(Self)
            .map_err(|e| e.to_string())
    }
}

#[async_trait]
impl Fetcher for HttpFetcher {
    async fn get(&self, url: &str) -> Result<Vec<u8>, String> {
        let resp = self.0.get(url).send().await.map_err(|e| e.to_string())?;
        let resp = resp.error_for_status().map_err(|e| e.to_string())?;
        Ok(resp.bytes().await.map_err(|e| e.to_string())?.to_vec())
    }
}

/// The cache file's content.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cache {
    fetched_at: DateTime<Utc>,
    items: Vec<Item>,
}

/// The catalog's items: from the cache when it is under a day old (and not
/// `force`), else fetched again. A failed fetch falls back to the cache,
/// marked stale with the error; with no cache it is a `Catalog` error.
pub async fn load(
    id: CatalogId,
    cache_dir: &Path,
    fetcher: &dyn Fetcher,
    force: bool,
    now: DateTime<Utc>,
) -> Result<(Vec<Item>, CatalogInfo), MarketError> {
    let (file, source) = id.names();
    let path = cache_dir.join("catalogs").join(file);
    // A cache that can't be read or parsed counts as missing.
    let cached: Option<Cache> = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok());
    let info = |fetched_at, stale, error| CatalogInfo {
        source: source.into(),
        fetched_at,
        stale,
        error,
    };
    if let Some(c) = &cached
        && !force
        && now - c.fetched_at < Age::hours(MAX_AGE_HOURS)
    {
        let c = cached.unwrap();
        return Ok((c.items, info(Some(c.fetched_at), false, None)));
    }
    match fetch(id, fetcher).await {
        Ok(items) => {
            let cache = Cache {
                fetched_at: now,
                items,
            };
            write_cache(&path, &cache);
            Ok((cache.items, info(Some(now), false, None)))
        }
        Err(e) => match cached {
            Some(c) => Ok((c.items, info(Some(c.fetched_at), true, Some(e)))),
            None => Err(MarketError::Catalog(e)),
        },
    }
}

/// Writes the cache through a temporary file, so a crash never leaves half
/// a file. A failure only costs a refetch next time.
fn write_cache(path: &PathBuf, cache: &Cache) {
    let Some(dir) = path.parent() else { return };
    let tmp = path.with_extension("tmp");
    let ok = std::fs::create_dir_all(dir).is_ok()
        && serde_json::to_vec(cache)
            .ok()
            .is_some_and(|b| std::fs::write(&tmp, b).is_ok());
    if ok {
        let _ = std::fs::rename(&tmp, path);
    }
}

/// Downloads and parses a catalog.
async fn fetch(id: CatalogId, fetcher: &dyn Fetcher) -> Result<Vec<Item>, String> {
    match id {
        CatalogId::Gemini => parse_gemini(&fetcher.get(GEMINI_URL).await?),
        CatalogId::Npm => {
            let mut pages = Vec::new();
            let mut from = 0usize;
            for _ in 0..NPM_MAX_PAGES {
                let page = fetcher.get(&format!("{NPM_URL}{from}")).await?;
                let (count, total) = npm_page_counts(&page)?;
                pages.push(page);
                from += count;
                if count == 0 || from >= total {
                    break;
                }
            }
            parse_npm(&pages)
        }
    }
}

/// One gallery entry: only the fields Nexum shows. Every field may be
/// missing; serde ignores the rest (including `avatarUrl`, never loaded).
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct GeminiEntry {
    url: Option<String>,
    full_name: Option<String>,
    extension_name: Option<String>,
    extension_description: Option<String>,
    repo_description: Option<String>,
    extension_version: Option<String>,
    last_updated: Option<String>,
    stars: Option<u64>,
    rank: Option<u64>,
    has_hooks: bool,
    #[serde(rename = "hasMCP")]
    has_mcp: bool,
    has_skills: bool,
}

/// Reads the Gemini gallery, best ranked first. Entries without a URL (what
/// Gemini installs from) are skipped.
pub fn parse_gemini(bytes: &[u8]) -> Result<Vec<Item>, String> {
    let mut entries: Vec<GeminiEntry> =
        serde_json::from_slice(bytes).map_err(|e| format!("gallery: {e}"))?;
    entries.sort_by_key(|e| e.rank.unwrap_or(u64::MAX));
    Ok(entries
        .into_iter()
        .filter_map(|e| {
            let url = e.url.filter(|u| !u.is_empty())?;
            let description = e
                .extension_description
                .filter(|d| !d.trim().is_empty())
                .or(e.repo_description)
                .unwrap_or_default();
            Some(Item {
                id: url.clone(),
                name: e
                    .extension_name
                    .or_else(|| e.full_name.clone())
                    .unwrap_or_else(|| url.clone()),
                description,
                kinds: Kinds {
                    plugin: true,
                    skill: e.has_skills,
                    connector: e.has_mcp,
                },
                source: "geminicli.com".into(),
                version: e.extension_version,
                author: e
                    .full_name
                    .and_then(|f| f.split('/').next().map(String::from)),
                hooks: e.has_hooks,
                popularity: e.stars.map(Popularity::Stars),
                updated: e.last_updated,
                url: Some(url),
                verbs: vec![Verb::Install],
                ..Item::default()
            })
        })
        .collect())
}

/// One npm search page.
#[derive(Deserialize)]
struct NpmPage {
    #[serde(default)]
    total: usize,
    #[serde(default)]
    objects: Vec<NpmObject>,
}

/// One npm search hit.
#[derive(Deserialize)]
struct NpmObject {
    package: NpmPackage,
    #[serde(default)]
    downloads: Option<NpmDownloads>,
    #[serde(default)]
    updated: Option<String>,
}

/// The package part of a hit (maintainer emails are never read).
#[derive(Deserialize)]
struct NpmPackage {
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    links: Option<NpmLinks>,
}

/// Download counts of a hit.
#[derive(Deserialize)]
struct NpmDownloads {
    #[serde(default)]
    weekly: u64,
}

/// Links of a package.
#[derive(Deserialize)]
struct NpmLinks {
    #[serde(default)]
    homepage: Option<String>,
    #[serde(default)]
    repository: Option<String>,
    #[serde(default)]
    npm: Option<String>,
}

/// How many hits a page holds and the search's total.
fn npm_page_counts(page: &[u8]) -> Result<(usize, usize), String> {
    let p: NpmPage = serde_json::from_slice(page).map_err(|e| format!("npm: {e}"))?;
    Ok((p.objects.len(), p.total))
}

/// Reads npm search pages, most downloaded first, without duplicates.
pub fn parse_npm(pages: &[Vec<u8>]) -> Result<Vec<Item>, String> {
    let mut items: Vec<Item> = Vec::new();
    for page in pages {
        let p: NpmPage = serde_json::from_slice(page).map_err(|e| format!("npm: {e}"))?;
        for o in p.objects {
            if items.iter().any(|i| i.id == o.package.name) {
                continue;
            }
            let links = o.package.links;
            items.push(Item {
                id: o.package.name.clone(),
                name: o.package.name,
                description: o.package.description.unwrap_or_default(),
                kinds: Kinds {
                    plugin: true,
                    ..Kinds::default()
                },
                source: "npm".into(),
                version: o.package.version,
                popularity: o.downloads.map(|d| Popularity::WeeklyDownloads(d.weekly)),
                updated: o.updated.or(o.package.date),
                url: links.and_then(|l| l.homepage.or(l.repository).or(l.npm)),
                verbs: vec![Verb::Install],
                ..Item::default()
            });
        }
    }
    let downloads = |i: &Item| match i.popularity {
        Some(Popularity::WeeklyDownloads(n)) => n,
        _ => 0,
    };
    items.sort_by_key(|i| std::cmp::Reverse(downloads(i)));
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// What a fake serves for a URL.
    type Serve = Box<dyn Fn(&str) -> Vec<u8> + Send + Sync>;

    /// A fetcher that serves canned bytes per URL, counts calls and can fail.
    struct Fake {
        calls: AtomicUsize,
        fail: bool,
        serve: Serve,
        urls: Mutex<Vec<String>>,
    }

    #[async_trait]
    impl Fetcher for Fake {
        async fn get(&self, url: &str) -> Result<Vec<u8>, String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.urls.lock().unwrap().push(url.into());
            if self.fail {
                return Err("offline".into());
            }
            Ok((self.serve)(url))
        }
    }

    /// A fake serving `serve`, failing when `fail`.
    fn fake(fail: bool, serve: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> Fake {
        Fake {
            calls: AtomicUsize::new(0),
            fail,
            serve: Box::new(serve),
            urls: Mutex::new(Vec::new()),
        }
    }

    const GALLERY: &[u8] = include_bytes!("../../tests/fixtures/gemini/market/extensions.json");
    const NPM1: &[u8] =
        include_bytes!("../../tests/fixtures/opencode/market/npm_search_page1.json");
    const NPM2: &[u8] =
        include_bytes!("../../tests/fixtures/opencode/market/npm_search_page2.json");

    /// Writes a cache `age_hours` old holding one item.
    fn write_old_cache(dir: &Path, file: &str, age_hours: i64) {
        let cache = Cache {
            fetched_at: Utc::now() - Age::hours(age_hours),
            items: vec![Item {
                id: "cached".into(),
                ..Item::default()
            }],
        };
        std::fs::create_dir_all(dir.join("catalogs")).unwrap();
        std::fs::write(
            dir.join("catalogs").join(file),
            serde_json::to_vec(&cache).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn gemini_fixture_parses_flags_and_stars() {
        let items = parse_gemini(GALLERY).unwrap();
        assert_eq!(items.len(), 16);
        assert!(items.iter().any(|i| i.hooks));
        assert!(items.iter().any(|i| i.kinds.connector));
        assert!(items.iter().any(|i| i.kinds.skill));
        assert!(
            items
                .iter()
                .all(|i| matches!(i.popularity, Some(Popularity::Stars(_))))
        );
        // Sorted by rank: the fixture is stored out of order.
        let raw: Vec<serde_json::Value> = serde_json::from_slice(GALLERY).unwrap();
        let best = raw
            .iter()
            .min_by_key(|e| e["rank"].as_u64().unwrap())
            .unwrap();
        assert_eq!(items[0].id, best["url"].as_str().unwrap());
        assert!(items.iter().all(|i| i.verbs == vec![Verb::Install]));
    }

    #[test]
    fn npm_pages_are_joined_and_sorted_by_downloads() {
        let items = parse_npm(&[NPM1.to_vec(), NPM2.to_vec()]).unwrap();
        assert_eq!(items.len(), 20);
        let d: Vec<u64> = items
            .iter()
            .map(|i| match i.popularity {
                Some(Popularity::WeeklyDownloads(n)) => n,
                _ => 0,
            })
            .collect();
        assert!(d.windows(2).all(|w| w[0] >= w[1]), "{d:?}");
        assert!(
            !serde_json::to_string(&items)
                .unwrap()
                .contains("example.com")
        );
    }

    #[tokio::test]
    async fn npm_fetch_follows_pages() {
        let d = tempfile::tempdir().unwrap();
        let f = fake(false, |u| {
            if u.ends_with("from=0") {
                NPM1.to_vec()
            } else {
                NPM2.to_vec()
            }
        });
        let (items, _) = load(CatalogId::Npm, d.path(), &f, false, Utc::now())
            .await
            .unwrap();
        assert_eq!(items.len(), 20);
        assert_eq!(f.urls.lock().unwrap()[1], format!("{NPM_URL}10"));
    }

    #[tokio::test]
    async fn fresh_cache_is_used_without_fetching() {
        let d = tempfile::tempdir().unwrap();
        write_old_cache(d.path(), "gemini.json", 1);
        let f = fake(false, |_| GALLERY.to_vec());
        let (items, info) = load(CatalogId::Gemini, d.path(), &f, false, Utc::now())
            .await
            .unwrap();
        assert_eq!(f.calls.load(Ordering::SeqCst), 0);
        assert_eq!(items[0].id, "cached");
        assert!(!info.stale);
    }

    #[tokio::test]
    async fn old_cache_is_refetched() {
        let d = tempfile::tempdir().unwrap();
        write_old_cache(d.path(), "gemini.json", 25);
        let f = fake(false, |_| GALLERY.to_vec());
        let (items, _) = load(CatalogId::Gemini, d.path(), &f, false, Utc::now())
            .await
            .unwrap();
        assert_eq!(f.calls.load(Ordering::SeqCst), 1);
        assert_eq!(items.len(), 16);
        // And the new copy is cached.
        let f2 = fake(true, |_| Vec::new());
        let (again, _) = load(CatalogId::Gemini, d.path(), &f2, false, Utc::now())
            .await
            .unwrap();
        assert_eq!((again.len(), f2.calls.load(Ordering::SeqCst)), (16, 0));
    }

    #[tokio::test]
    async fn force_refetches() {
        let d = tempfile::tempdir().unwrap();
        write_old_cache(d.path(), "gemini.json", 1);
        let f = fake(false, |_| GALLERY.to_vec());
        load(CatalogId::Gemini, d.path(), &f, true, Utc::now())
            .await
            .unwrap();
        assert_eq!(f.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn failed_fetch_falls_back_to_stale_cache() {
        let d = tempfile::tempdir().unwrap();
        write_old_cache(d.path(), "npm.json", 30);
        let f = fake(true, |_| Vec::new());
        let (items, info) = load(CatalogId::Npm, d.path(), &f, false, Utc::now())
            .await
            .unwrap();
        assert_eq!(items[0].id, "cached");
        assert!(info.stale);
        assert_eq!(info.error.as_deref(), Some("offline"));
    }

    #[tokio::test]
    async fn failed_fetch_without_cache_is_catalog_error() {
        let d = tempfile::tempdir().unwrap();
        let f = fake(true, |_| Vec::new());
        let err = load(CatalogId::Gemini, d.path(), &f, false, Utc::now())
            .await
            .unwrap_err();
        assert!(matches!(err, MarketError::Catalog(ref m) if m == "offline"));
    }

    #[tokio::test]
    async fn npm_paging_stops_at_twenty_pages() {
        let d = tempfile::tempdir().unwrap();
        let f = fake(false, |u| {
            let from = u.rsplit('=').next().unwrap();
            format!(r#"{{"total":100000,"objects":[{{"package":{{"name":"p{from}"}}}}]}}"#)
                .into_bytes()
        });
        let (items, _) = load(CatalogId::Npm, d.path(), &f, false, Utc::now())
            .await
            .unwrap();
        assert_eq!(f.calls.load(Ordering::SeqCst), 20);
        assert_eq!(items.len(), 20);
    }
}
