// The Silas Portals desktop shell (ADR-0001, ADR-0010). It owns the tray, the hotkey, autostart,
// single-instance, the windows and core's lifetime, and nothing else: all behaviour and data live
// in core, which it starts and keeps running. Even the windows' pages come from core (ui.rs).
//
//   silas-portals [--selftest <report.json>]
//   silas-portals --quit          asks the shell running on this home to quit; starts nothing
//   silas-portals --restart-core  asks it to restart core (the tray's "Restart core"); starts
//                                 nothing either
//
// Environment (everything is also passed on to core; see apps/core/src/config.ts):
//   SILAS_HOME             data home (default %LOCALAPPDATA%\SilasPortals)
//   SILAS_NODE             node.exe (default: next to this exe, else on the PATH)
//   SILAS_CORE             core's entry file (default core\core.mjs next to this exe)
//   SILAS_SHARED_RENDERER  "0" gives each window its own renderer process
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bar;
mod config;
mod core_api;
mod core_proc;
mod finding;
mod grid;
mod held;
mod layout;
mod legacy_home;
mod log;
mod motion;
mod owner_hub;
mod scene;
mod selftest;
mod shortcuts;
mod tray;
mod ui;
mod win;
mod windows;

use std::time::Instant;

use tauri::{Manager, RunEvent};

use crate::config::Config;
use crate::log::{error, info};

/// The exit code of a `--quit` or `--restart-core` the running shell doesn't answer (#1425):
/// `cli install` reads it (apps/core/src/ops/install-run.ts).
const NO_ANSWER: i32 = 3;
/// How long the running shell gets to answer, as the single-instance plugin gives it.
const ASK_MS: u32 = 10_000;

fn main() {
    let started = Instant::now();
    // The app the user is in, so the self-test can check widgets don't take its focus.
    let user_app = win::focus::foreground();
    // --quit and --restart-core hand a request to the shell that runs on this home, and start
    // nothing themselves. A script waits for them (`cli install`), so they show no dialog, move
    // no home and open no log.
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let quit = config::hands_over(&args);
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(e) => {
            if !quit {
                win::error_box("Silas Portals can't start", &e);
            }
            std::process::exit(1);
        }
    };
    if !quit {
        open_home(&config);
    }

    let mut context = tauri::generate_context!();
    let identifier = config.identifier(&context.config().identifier);
    // The single-instance plugin's window in the running shell, which --quit and --restart-core go
    // through: one that takes no message would lose the request, and this exit code says so.
    if quit
        && !win::answers(
            &format!("{identifier}-sic"),
            &format!("{identifier}-siw"),
            ASK_MS,
        )
    {
        std::process::exit(NO_ANSWER);
    }
    context.config_mut().identifier = identifier;
    let selftest = config.selftest.clone();

    let app = tauri::Builder::default()
        // First, so a second launch hands over before anything else starts. It ends in this
        // plugin once the running shell has its arguments, --quit included.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // The arguments start with the second launch's own path.
            if config::asks_to_quit(args.iter().skip(1)) {
                info!("a second launch asked to quit");
                tray::quit(app);
            } else if config::asks_to_restart_core(args.iter().skip(1)) {
                info!("a second launch asked to restart core");
                core_proc::restart(app);
            } else {
                info!("a second launch: opening the hub");
                windows::open_hub(app);
            }
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Silas Portals")
                .build(),
        )
        .plugin(shortcuts::plugin())
        // The app's own pages: from core, or the fallback page while core is down (ui.rs).
        .register_asynchronous_uri_scheme_protocol(ui::SCHEME, ui::protocol)
        .manage(config)
        .manage(core_proc::CoreProc::default())
        .manage(windows::Windows::default())
        .manage(scene::Scene::default())
        .invoke_handler(tauri::generate_handler![
            windows::widget_fit,
            windows::widget_page,
            windows::widget_keep,
            windows::widget_lock,
            windows::widget_drag,
            windows::widget_unplace,
            scene::scene_rects,
            scene::scene_ready,
            scene::scene_focus,
            scene::scene_pointer,
            scene::scene_collection,
            scene::scene_enter,
            scene::scene_console,
            scene::scene_bar,
            scene::hub_leave,
            scene::slot_expand,
            shortcuts::hotkeys_changed,
            finding::finding_save
        ])
        .setup(move |app| {
            if quit {
                // No shell runs on this home: one would have taken the request in the
                // single-instance plugin, which ends this process. Leave before anything starts.
                app.handle().exit(0);
                return Ok(());
            }
            legacy_home::adopt_autostart(app);
            tray::create(app)?;
            shortcuts::register(app.handle());
            windows::watch(app.handle());
            core_proc::start(app.handle());
            if let Some(report) = selftest {
                selftest::run(app.handle().clone(), report, user_app, started);
            }
            Ok(())
        })
        .build(context);
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            error!("the shell could not start: {e}");
            if !quit {
                win::error_box("Silas Portals can't start", &e.to_string());
            }
            std::process::exit(1);
        }
    };

    app.run(|app, event| match event {
        // The tray keeps the app alive with no window open: only Quit (or the self-test) exits.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        RunEvent::Exit => {
            info!("shell exiting");
            // Usually done by Quit already; otherwise core gets its clean shutdown here.
            if app.state::<core_proc::CoreProc>().pid() != 0 {
                core_proc::stop(app);
            }
        }
        _ => {}
    });
}

/// What a starting shell does to its data home before anything else: a home from before the
/// rename moves first, then the log opens a file in it.
fn open_home(config: &Config) {
    let moved = match legacy_home::adopt_home(config) {
        Ok(moved) => moved,
        Err(e) => {
            win::error_box("Silas Portals can't start", &e);
            std::process::exit(1);
        }
    };
    log::init(&config.logs_dir());
    if moved {
        info!("rename migration: data home folder moved");
    }
    info!(
        "shell {} starting: home {}, core {}",
        env!("CARGO_PKG_VERSION"),
        if config.default_home {
            "default"
        } else {
            "custom"
        },
        config.core.display()
    );
}
