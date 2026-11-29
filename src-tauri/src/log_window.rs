use broqr_core::diagnostics::{SessionLog, Snapshot};
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind, Submenu},
    AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder,
};

pub fn setup(app: &AppHandle, logs: &SessionLog) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let item = MenuItem::with_id(app, "show_log", "Log", true, Some("CmdOrCtrl+Shift+L"))?;
    let view = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) if submenu.text().ok().as_deref() == Some("View") => {
            Some(submenu)
        }
        _ => None,
    });
    if let Some(view) = view {
        view.append(&item)?;
    } else {
        menu.append(&Submenu::with_items(app, "View", true, &[&item])?)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == "show_log" {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = open(&app) {
                    log::error!("Could not open Log window: {error}");
                }
            });
        }
    });
    let mut context = vec![
        format!("BroQR {}", env!("CARGO_PKG_VERSION")),
        format!(
            "OS: {}; architecture: {}",
            std::env::consts::OS,
            std::env::consts::ARCH
        ),
        format!("Application identifier: {}", app.config().identifier),
        "Session-only diagnostics; includes local network addresses and device names.".into(),
        "Image pixels, clipboard contents, image filenames, and browser URLs are not logged."
            .into(),
    ];
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
        {
            context[1] = format!(
                "OS: macOS {}; architecture: {}",
                String::from_utf8_lossy(&output.stdout).trim(),
                std::env::consts::ARCH
            );
        }
        if let Ok(exe) = std::env::current_exe() {
            let path = exe.to_string_lossy();
            let location = if path.contains("AppTranslocation") {
                "App Translocation"
            } else if path.starts_with("/Volumes/") {
                "mounted disk image"
            } else if path.contains("/Applications/") {
                "Applications folder"
            } else {
                "development or custom location"
            };
            context.push(format!("Application location: {location}"));
            if let Ok(output) = std::process::Command::new("/usr/bin/codesign")
                .args(["-dv", "--verbose=2"])
                .arg(exe)
                .output()
            {
                let signing: Vec<_> = String::from_utf8_lossy(&output.stderr)
                    .lines()
                    .filter(|line| {
                        ["Identifier=", "Signature=", "TeamIdentifier="]
                            .iter()
                            .any(|prefix| line.starts_with(prefix))
                    })
                    .map(str::to_owned)
                    .collect();
                context.push(if signing.is_empty() {
                    "Code signature: unsigned or unavailable".into()
                } else {
                    format!("Code signature: {}", signing.join("; "))
                });
                if let Some(identifier) = signing
                    .iter()
                    .find_map(|line| line.strip_prefix("Identifier="))
                {
                    let matches = identifier == app.config().identifier;
                    context.push(format!("Code-signing identifier matches bundle: {matches}"));
                    if !matches {
                        log::warn!("macOS executable signing identifier {identifier} differs from bundle identifier {}", app.config().identifier);
                    }
                }
                if signing.iter().any(|line| line == "Signature=adhoc") {
                    context.push("Ad-hoc signing: not Developer ID/notarized; macOS local-network permission identity may be unreliable.".into());
                }
            }
        }
    }
    context.push(format!(
        "History limit: {} entries",
        broqr_core::diagnostics::MAX_ENTRIES
    ));
    logs.set_context(context);
    log::info!("Application started; session diagnostics enabled");
    Ok(())
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("log") {
        window.show()?;
        window.unminimize()?;
        window.set_focus()?;
    } else {
        WebviewWindowBuilder::new(app, "log", WebviewUrl::App("log.html".into()))
            .title("BroQR Log")
            .inner_size(900.0, 520.0)
            .min_inner_size(480.0, 300.0)
            .disable_drag_drop_handler()
            .build()?;
    }
    log::debug!("Log window opened");
    Ok(())
}

#[tauri::command]
pub fn get_logs(
    logs: State<'_, Arc<SessionLog>>,
    after_id: Option<u64>,
    generation: Option<u64>,
) -> Snapshot {
    logs.snapshot(after_id.unwrap_or(0), generation)
}

#[tauri::command]
pub fn clear_logs(logs: State<'_, Arc<SessionLog>>) {
    logs.clear();
}

#[tauri::command]
pub fn copy_logs(logs: State<'_, Arc<SessionLog>>) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(logs.text()).map_err(|e| e.to_string())
}
