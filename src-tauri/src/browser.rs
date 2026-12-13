//! The right panel's Browser: one native child webview (label `browser`) in
//! the main window, laid over the panel's content area. It shows any http or
//! https page; no capability reaches it (`tests/guard_browser_capability.rs`),
//! and Nexum injects nothing but back, forward and reload.

use crate::commands::ApiError;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

/// The Browser webview's label. No capability may match it.
pub const LABEL: &str = "browser";

/// Whether the Browser may load `url`: http or https only, never Nexum's own
/// address (`app`, the main webview's) nor a host Tauri serves its own
/// protocols on (`*.localhost`, as `http://tauri.localhost` on Windows), where
/// a page would count as Nexum and could call its commands.
pub fn allowed(url: &Url, app: Option<&Url>) -> bool {
    let web = matches!(url.scheme(), "http" | "https");
    let tauri_host = url.host_str().is_some_and(|h| h.ends_with(".localhost"));
    let own = app.is_some_and(|a| a.origin() == url.origin());
    web && !tauri_host && !own
}

/// Whether a navigation inside the Browser may go on: what `allowed` loads,
/// plus the blank, `data:` and `blob:` frames pages make for themselves
/// (the check sees sub-frames too, and those carry no origin of Nexum's).
pub fn navigable(url: &Url, app: Option<&Url>) -> bool {
    match url.scheme() {
        "about" | "data" => true,
        // `blob:<origin>/<id>` belongs to the origin it was made on.
        "blob" => Url::parse(url.path()).is_ok_and(|inner| allowed(&inner, app)),
        _ => allowed(url, app),
    }
}

/// The event that tells the main webview the page's current address.
const URL_EVENT: &str = "browser://url";

/// The project the Browser's current load was started for. A report is
/// tagged with it when it is sent, so one still in flight after the focused
/// project changed is recognised (and dropped) by the frontend.
#[derive(Default)]
pub struct LoadTag(Mutex<String>);

impl LoadTag {
    /// Marks the loads from now on as `project`'s.
    fn set(&self, project: &str) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = project.to_string();
    }
}

/// The page's address as the main webview receives it.
#[derive(Debug, Clone, Serialize)]
struct Report {
    url: String,
    project: String,
}

/// The report for a page that started loading at `url`; none for a page's
/// own `about:blank` and the like (only web addresses reach the field).
fn report(url: &Url, tag: &LoadTag) -> Option<Report> {
    matches!(url.scheme(), "http" | "https").then(|| Report {
        url: url.to_string(),
        project: tag.0.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    })
}

/// Where the webview goes: the panel's content area in CSS pixels of the main
/// window, which are Tauri's logical pixels (the scale factor is applied for us).
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The main webview's address: Nexum's own, which the Browser never loads.
fn app_url(app: &AppHandle) -> Option<Url> {
    app.get_webview("main")?.url().ok()
}

/// An error a Browser command returns (shown in the error bar).
fn failed(e: impl std::fmt::Display) -> ApiError {
    ApiError::new("browser.failed", e.to_string())
}

/// `url` parsed and checked by `allowed`.
fn checked(app: &AppHandle, url: &str) -> Result<Url, ApiError> {
    Url::parse(url)
        .ok()
        .filter(|u| allowed(u, app_url(app).as_ref()))
        .ok_or_else(|| ApiError::new("browser.refused", "only http and https pages open here"))
}

/// Loads `url` in the Browser for `project`, creating its webview over `rect`
/// the first time.
// Async: creating a webview from a command running on the main thread deadlocks on Windows.
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    url: String,
    rect: Rect,
    project: String,
) -> Result<(), ApiError> {
    let url = checked(&app, &url)?;
    app.state::<LoadTag>().set(&project);
    if let Some(view) = app.get_webview(LABEL) {
        return view.navigate(url).map_err(failed);
    }
    let window = app
        .get_window("main")
        .ok_or_else(|| failed("no main window"))?;
    let own = app_url(&app);
    let (nav, popup, load) = (own.clone(), own, app.clone());
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        // Every navigation, the first included, is checked again.
        .on_navigation(move |u| navigable(u, nav.as_ref()))
        // A link that opens a new window loads here instead.
        .on_new_window(move |u, _| {
            if allowed(&u, popup.as_ref())
                && let Some(view) = load.get_webview(LABEL)
            {
                let _ = view.navigate(u);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|view, payload| {
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            if let Some(r) = report(payload.url(), &view.state::<LoadTag>()) {
                let _ = view.emit_to("main", URL_EVENT, r);
            }
        });
    window
        .add_child(
            builder,
            LogicalPosition::new(rect.x, rect.y),
            LogicalSize::new(rect.width, rect.height),
        )
        .map_err(failed)?;
    Ok(())
}

/// Shows the Browser over `rect` (after a resize, or when it may show again).
#[tauri::command]
pub async fn browser_bounds(app: AppHandle, rect: Rect) -> Result<(), ApiError> {
    let Some(view) = app.get_webview(LABEL) else {
        return Ok(());
    };
    view.set_position(LogicalPosition::new(rect.x, rect.y))
        .and_then(|_| view.set_size(LogicalSize::new(rect.width, rect.height)))
        .and_then(|_| view.show())
        .map_err(failed)
}

/// Hides the Browser (the panel closed, another item, or something drawn on top).
#[tauri::command]
pub async fn browser_hide(app: AppHandle) -> Result<(), ApiError> {
    match app.get_webview(LABEL) {
        Some(view) => view.hide().map_err(failed),
        None => Ok(()),
    }
}

/// Back, forward or reload in the Browser's page: the only script Nexum runs there.
#[tauri::command]
pub async fn browser_go(app: AppHandle, action: String) -> Result<(), ApiError> {
    let Some(view) = app.get_webview(LABEL) else {
        return Ok(());
    };
    match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        _ => return Err(failed("unknown action")),
    }
    .map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(url: &str, app: &str) -> bool {
        allowed(&Url::parse(url).unwrap(), Some(&Url::parse(app).unwrap()))
    }

    #[test]
    fn loads_http_and_https_pages_anywhere() {
        let app = "tauri://localhost/";
        assert!(ok("https://example.com/a?b=1", app));
        assert!(ok("http://example.com", app));
        assert!(ok("http://localhost:5173/", app));
        assert!(ok("http://127.0.0.1:3000", app));
        assert!(ok("http://[::1]:6006/", app));
    }

    #[test]
    fn refuses_other_schemes_and_nexums_own_address() {
        let dev = "http://localhost:1420/";
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
            "tauri://localhost/",
            "ipc://localhost/x",
            "asset://localhost/x",
            "about:blank",
            "vscode://file/x",
            "http://localhost:1420/",
            "http://localhost:1420/settings",
            "http://tauri.localhost/",
            "http://ipc.localhost/cmd",
            "https://asset.localhost/x",
        ] {
            assert!(!ok(url, dev), "{url}");
        }
        assert!(!allowed(&Url::parse("tauri://localhost/").unwrap(), None));
    }

    #[test]
    fn a_page_may_still_make_its_own_blank_data_and_blob_frames() {
        let app = Url::parse("tauri://localhost/").unwrap();
        let nav = |u: &str| navigable(&Url::parse(u).unwrap(), Some(&app));
        // The navigation check sees sub-frames too; these carry no origin of Nexum's.
        assert!(nav("about:blank"));
        assert!(nav("about:srcdoc"));
        assert!(nav("data:text/html,hi"));
        assert!(nav("blob:https://example.com/0b6e"));
        assert!(nav("https://example.com/"));
        assert!(!nav("tauri://localhost/"));
        assert!(!nav("file:///etc/passwd"));
        assert!(!nav("http://tauri.localhost/"));
        // A blob takes the origin it was made on: never Nexum's.
        assert!(!nav("blob:tauri://localhost/0b6e"));
        assert!(!nav("blob:http://tauri.localhost/0b6e"));
    }

    #[test]
    fn a_report_carries_the_project_its_load_was_started_for() {
        let tag = LoadTag::default();
        tag.set("p1");
        let page = Url::parse("http://localhost:5173/pricing").unwrap();
        let r = report(&page, &tag).unwrap();
        assert_eq!(
            serde_json::to_value(&r).unwrap(),
            serde_json::json!({ "url": "http://localhost:5173/pricing", "project": "p1" })
        );
        tag.set("p2");
        assert_eq!(report(&page, &tag).unwrap().project, "p2");
        // A page's own `about:blank` never reaches the field.
        assert!(report(&Url::parse("about:blank").unwrap(), &tag).is_none());
    }
}
