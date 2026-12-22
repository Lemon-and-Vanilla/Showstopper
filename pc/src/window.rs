//! What the window shows when a page can't be opened: the program's own page, never the built-in Edge one.
use tauri::{Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, NavigationCompletedEventHandler};

/// `instead`: the page to show, one of the program's own
pub fn own_error_page<R: Runtime>(w: &WebviewWindow<R>, instead: tauri::Url) {
    let window = w.clone();
    let _ = w.with_webview(move |view| {
        let failed = NavigationCompletedEventHandler::create(Box::new(move |page, how| {
            let (Some(page), Some(how)) = (page, how) else { return Ok(()) };
            let (mut ok, mut why, mut at) = Default::default();
            unsafe {
                how.IsSuccess(&mut ok)?;
                how.WebErrorStatus(&mut why)?;
                page.Source(&mut at)?;
            }
            // "unknown" is a page that did come, with an error of its own; "canceled" is another page picked meanwhile
            let came = ok.as_bool() || why == COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN || why == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
            if !came && !take_pwstr(at).starts_with(&instead.origin().ascii_serialization()) {
                let _ = window.navigate(instead.clone());
            }
            Ok(())
        }));
        let set = || -> webview2_com::Result<()> {
            unsafe {
                let page = view.controller().CoreWebView2()?;
                page.Settings()?.SetIsBuiltInErrorPageEnabled(false)?;
                page.add_NavigationCompleted(&failed, &mut 0)?;
            }
            Ok(())
        };
        if set().is_err() {
            crate::log::note("window", "Its own page for a missing server couldn't be set up.");
        }
    });
}
