//! Showstopper on the PC: a tray icon, the screens in a window, and the lights driven whether or not it's open.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use showstopper_pc::player::{lock, App};
use showstopper_pc::store::Store;
use showstopper_pc::{govee, house, web};
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem};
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
        let _ = WebviewWindowBuilder::new(handle, "main", WebviewUrl::External(url)).initialization_script(include_str!("../ui/hook.js")).title("Showstopper").inner_size(1280.0, 860.0).build();
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(appdata) = std::env::var_os("APPDATA") else { return };
    let Ok(store) = Store::open(std::path::PathBuf::from(appdata).join("Showstopper")) else { return };
    let app = Arc::new(App { store: Mutex::new(store), state: Default::default(), show_window: Default::default() });
    if web::serve(app.clone(), web::PORT).is_err() {
        // already running: have that one show its window
        let _ = ureq::post(&format!("http://127.0.0.1:{}/api/pc/show", web::PORT)).call();
        return;
    }
    app.clone().run();
    govee::run(app.clone());
    house::run(app.clone());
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
                let _ = handle.run_on_main_thread(move || open(&h, "/setup"));
            }));
            let item = |id: &str, text: &str| MenuItem::with_id(t, id, text, true, None::<&str>);
            let menu = Menu::with_items(t, &[&item("open", "Gaming")?, &item("house", "House")?, &item("quit", "Quit")?])?;
            TrayIconBuilder::new()
                .icon(t.default_window_icon().cloned().expect("icon"))
                .tooltip("Showstopper")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|h, e| match e.id().as_ref() {
                    "open" => open(h, "/setup"),
                    "house" => open(h, "/pc/house"),
                    "quit" => {
                        govee::stop();
                        h.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        open(tray.app_handle(), "/setup");
                    }
                })
                .build(t)?;
            if !hidden {
                open(t.handle(), "/setup");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Showstopper couldn't start")
        .run(|_, event| {
            // closing the window leaves the lights running in the tray
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}
