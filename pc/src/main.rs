//! Showstopper on the PC: a tray icon, the screens in a window, and the lights driven whether or not it's open.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use showstopper_pc::{desk, govee, hotkeys, house, log, looks, orgb, timer, web, window};
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

/// Show the window at one of the app's own pages, making it if it was closed
fn open(handle: &AppHandle, path: &str) {
    let url: tauri::Url = format!("http://127.0.0.1:{}{path}", web::PORT).parse().expect("own address");
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.navigate(url);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    } else {
        // the script also runs on the house screens, adding the House / Gaming switch there; they get no access to the app
        let made = WebviewWindowBuilder::new(handle, "main", WebviewUrl::External(url)).initialization_script(include_str!("../ui/hook.js")).title("Showstopper").inner_size(1280.0, 860.0)
            .background_color(tauri::window::Color(11, 13, 16, 255)).build(); // no white flash before the first page
        if let Ok(w) = made {
            window::own_error_page(&w, format!("http://127.0.0.1:{}/pc/house", web::PORT).parse().expect("own address"));
        }
    }
}

/// The menu by the clock: the pages, and the looks saved for the whole desk
fn menu(h: &AppHandle, app: &App) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str| MenuItem::with_id(h, id, text, true, None::<&str>);
    let menu = Menu::with_items(h, &[&item("open", "Gaming")?, &item("house", "House")?])?;
    let modes = Submenu::with_items(h, "Mode", true, &[&item("mode:off", "Your colors")?, &item("mode:screen", "Immersive")?, &item("mode:music", "Music")?])?;
    menu.append(&modes)?;
    let saved = looks::names(&lock(&app.store));
    if !saved.is_empty() {
        let sub = Submenu::new(h, "Looks", true)?;
        for (id, name) in saved {
            sub.append(&item(&format!("look:{id}"), &name.replace('&', "&&"))?)?;
        }
        menu.append(&sub)?;
    }
    menu.append(&item("quit", "Quit")?)?;
    Ok(menu)
}

/// Say it on the screen: there is no window yet to say it in
fn cant_start(why: &str) {
    let text = format!("Showstopper can't start: {why}");
    log::note("start", &text);
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(window: isize, text: *const u16, title: *const u16, kind: u32) -> i32;
        }
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        unsafe { MessageBoxW(0, wide(&text).as_ptr(), wide("Showstopper").as_ptr(), 0x30) };
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(appdata) = std::env::var_os("APPDATA") else { return };
    let dir = std::path::PathBuf::from(appdata).join("Showstopper");
    let _ = std::fs::create_dir_all(&dir);
    log::begin(&dir);
    let store = match Store::open(dir) {
        Ok(s) => s,
        Err(e) => return cant_start(&format!("its settings can't be opened: {e}")),
    };
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default(), menu: Default::default() });
    if let Err(e) = web::serve(app.clone(), web::PORT) {
        // already running: have that one show its window
        if ureq::post(&format!("http://127.0.0.1:{}/api/pc/show", web::PORT)).timeout(std::time::Duration::from_secs(5)).call().is_err() {
            cant_start(&format!("another program uses its place (port {}): {e}", web::PORT));
        }
        return;
    }
    log::note("start", concat!("Showstopper ", env!("CARGO_PKG_VERSION"), " started."));
    desk::begin(&mut lock(&app.store)); // only by the one that runs, before any light is found
    lock(&app.store).clear_media();
    app.clone().run(orgb::PORT);
    govee::run(app.clone());
    house::run(app.clone());
    timer::run(app.clone());
    hotkeys::run(app.clone());
    let mode = lock(&app.store).data["settings"]["mode"].as_str().unwrap_or("off").to_string();
    web::set_mode(&app, &mode);
    if args.iter().any(|a| a == "--headless") {
        loop {
            std::thread::park();
        }
    }
    let hidden = args.iter().any(|a| a == "--hidden");
    tauri::Builder::default()
        .setup(move |t| {
            let handle = t.handle().clone();
            let _ = app.show_window.set(Box::new(move || {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || open(&h, "/lights"));
            }));
            let first = menu(t.handle(), &app)?;
            let picked = app.clone();
            let tray = TrayIconBuilder::new()
                .icon(t.default_window_icon().cloned().expect("icon"))
                .tooltip("Showstopper")
                .menu(&first)
                .show_menu_on_left_click(false)
                .on_menu_event(move |h, e| match e.id().as_ref() {
                    "open" => open(h, "/lights"),
                    "house" => open(h, "/pc/house"),
                    "quit" => h.exit(0),
                    id => {
                        lock(&picked.state).touched = Some(std::time::Instant::now());
                        if let Some(look) = id.strip_prefix("look:") {
                            looks::use_look(&picked, look, 0.6);
                        } else if let Some(mode) = id.strip_prefix("mode:") {
                            web::set_mode(&picked, mode);
                        }
                    }
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        open(tray.app_handle(), "/lights");
                    }
                })
                .build(t)?;
            let (h, a) = (t.handle().clone(), Arc::downgrade(&app));
            let _ = app.menu.set(Box::new(move || {
                let (tray, h2, a) = (tray.clone(), h.clone(), a.clone());
                let _ = h.run_on_main_thread(move || {
                    if let Some(m) = a.upgrade().and_then(|a| menu(&h2, &a).ok()) {
                        let _ = tray.set_menu(Some(m));
                    }
                });
            }));
            if !hidden {
                open(t.handle(), "/lights");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Showstopper couldn't start")
        .run(|_, event| match event {
            // closing the window leaves the lights running in the tray
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            RunEvent::Exit => govee::stop(), // Quit, and Windows shutting down
            _ => {}
        });
}
