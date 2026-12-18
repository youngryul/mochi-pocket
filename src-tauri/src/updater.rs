//! Auto-update from GitHub Releases.
//!
//! On start-up (after a short delay) and then every few hours, ask the
//! `latest.json` of the newest *published* release whether there is a newer
//! version. If there is, download it in the background, let the frontend flush
//! its save, install it and restart. The tray's "업데이트 확인" runs the same check
//! by hand and reports the result in the pet's speech bubble.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// Time the frontend gets to write its pending save before the app goes away.
const SAVE_GRACE: Duration = Duration::from_millis(1500);

/// Only one check/download at a time (the timer and the tray item may overlap).
static BUSY: AtomicBool = AtomicBool::new(false);

/// Start the background check loop. Does nothing in debug builds, where there is
/// no signed release to compare against.
pub fn spawn(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            run(&app, false).await;
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    });
}

/// Check now because the user asked (tray menu).
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { run(&app, true).await });
}

/// Tell the pet what to say; the frontend owns the speech bubble.
fn say(app: &AppHandle, what: &str) {
    let _ = app.emit("tray://action", format!("update:{what}"));
}

async fn run(app: &AppHandle, manual: bool) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = check_and_install(app, manual).await;
    BUSY.store(false, Ordering::SeqCst);
    if let Err(e) = result {
        log::warn!("update check failed: {e}");
        if manual {
            say(app, "error");
        }
    }
}

async fn check_and_install(app: &AppHandle, manual: bool) -> tauri_plugin_updater::Result<()> {
    let Some(update) = app.updater()?.check().await? else {
        if manual {
            say(app, "latest");
        }
        return Ok(());
    };
    log::info!("downloading update {} -> {}", update.current_version, update.version);
    if manual {
        say(app, "downloading");
    }
    let bytes = update.download(|_, _| {}, || {}).await?;

    // Save first: on Windows `install` quits the app to run the installer.
    say(app, "installing");
    tokio::time::sleep(SAVE_GRACE).await;
    update.install(bytes)?;
    app.restart();
}
