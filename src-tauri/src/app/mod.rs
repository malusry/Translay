#[cfg(debug_assertions)]
mod acceptance;
mod commands;
mod local_model_detection;
mod model_backend;
mod shutdown;
mod startup;
mod tray;
mod tray_feedback;
mod tray_menu;
mod windows;

use std::{io, sync::Arc};

use ::windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext,
};
use tauri::Manager;
use tauri_plugin_global_shortcut::ShortcutState;
use tracing::{error, info, warn};

use crate::{
    capture_coordinator::CaptureCoordinator, credential_store::CredentialStore,
    hotkey_service::HotkeyService, latest_capture_store::LatestCaptureStore,
    model_config::ModelConfigStore, overlay_manager::OverlayManager,
    selection_button::SelectionButtonManager, single_instance::SingleInstanceGuard,
    translation_service::TranslationService,
};

use shutdown::ShutdownCoordinator;
use tray::setup_tray;
use tray_feedback::TrayFeedbackManager;
use windows::{
    create_overlay_window, create_selection_button_window, create_tray_feedback_window,
    request_settings_window,
};

pub fn run() {
    #[cfg(debug_assertions)]
    if std::env::args().any(|arg| arg == "--document-probe" || arg == "--document-probe-once") {
        crate::document_probe::run();
        return;
    }
    #[cfg(debug_assertions)]
    if std::env::args().any(|arg| arg.starts_with("--acceptance=")) {
        acceptance::run();
        return;
    }
    #[cfg(debug_assertions)]
    if std::env::args().any(|arg| {
        matches!(
            arg.as_str(),
            "--tray-menu-smoke" | "--tray-menu-manual" | "--tray-menu-manual-check"
        )
    }) {
        tray_menu::run_native_smoke();
        return;
    }
    #[cfg(debug_assertions)]
    if let Some(process_id) =
        std::env::args().find_map(|arg| arg.strip_prefix("--tray-menu-cleanup=").map(str::to_owned))
    {
        let result = process_id
            .parse::<u32>()
            .map_err(|e| e.to_string())
            .and_then(tray_menu::cleanup_native_credential);
        if let Err(error) = result {
            eprintln!("测试凭据清理失败：{error}");
            std::process::exit(1);
        }
        return;
    }
    let _ = tracing_subscriber::fmt()
        .with_target(false)
        .without_time()
        .try_init();

    let _instance_guard = match SingleInstanceGuard::acquire() {
        Ok(Some(guard)) => guard,
        Ok(None) => {
            if !std::env::args_os().any(|a| a == "--autostart" || a == "--background") {
                crate::single_instance::signal_existing();
            }
            info!(
                application = "Translay",
                capture_method = "startup",
                text_length = 0,
                elapsed_ms = 0,
                error_code = "INSTANCE_ALREADY_RUNNING",
                "a Translay instance is already running"
            );
            return;
        }
        Err(error) => {
            eprintln!("Translay 无法建立单实例保护：{error}");
            return;
        }
    };

    // Tauri also declares DPI awareness in its Windows manifest. Calling this
    // before window creation makes the coordinate contract explicit;
    // ERROR_ACCESS_DENIED simply means the manifest already set it.
    if let Err(error) =
        unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) }
    {
        warn!(
            application = "Translay",
            capture_method = "startup",
            text_length = 0,
            elapsed_ms = 0,
            error_code = %format!("0x{:08X}", error.code().0 as u32),
            "DPI awareness was already set or unavailable"
        );
    }

    let latest_capture = LatestCaptureStore::default();
    let overlay = OverlayManager::new(latest_capture.clone());
    let coordinator = CaptureCoordinator::new(overlay.clone());
    let setup_coordinator = coordinator.clone();
    let handler_coordinator = coordinator.clone();
    let selection_button = SelectionButtonManager::default();
    let setup_selection_button = selection_button.clone();
    let handler_selection_button = selection_button.clone();
    let hotkeys = Arc::new(HotkeyService::default());
    let setup_hotkeys = hotkeys.clone();
    let shutdown = ShutdownCoordinator::new(hotkeys.clone(), coordinator.clone());

    let builder = tauri::Builder::default()
        .manage(startup::Startup::new(
            !std::env::args_os().any(|a| a == "--autostart" || a == "--background"),
        ))
        .manage(latest_capture)
        .manage(overlay)
        .manage(coordinator)
        .manage(selection_button.clone())
        .manage(shutdown)
        .manage(TrayFeedbackManager::default())
        .manage(tray_menu::TrayMenu::default())
        .manage(windows::SettingsWindow::default())
        .invoke_handler(tauri::generate_handler![
            tray_menu::get_tray_menu,
            tray_menu::tray_menu_painted,
            tray_menu::dismiss_tray_menu,
            tray_menu::tray_menu_action,
            startup::startup_status,
            startup::finish_startup,
            commands::overlay_frontend_ready,
            commands::get_latest_capture,
            commands::ack_capture,
            commands::dismiss_overlay,
            commands::set_overlay_hovered,
            commands::fit_overlay_height,
            commands::retry_capture,
            commands::retranslate_with_mode,
            commands::begin_overlay_drag,
            commands::update_overlay_drag,
            commands::end_overlay_drag,
            commands::translate_detected_selection,
            commands::copy_translation,
            commands::explain_translation,
            commands::cancel_explanation,
            commands::detect_active_local_model,
            commands::detect_local_llama_server,
            commands::get_llama_runtime_status,
            commands::inspect_local_gguf_file,
            commands::scan_local_gguf_directory,
            commands::save_local_llama_config,
            commands::start_local_llama,
            commands::stop_local_llama,
            commands::pick_llama_server_file,
            commands::pick_gguf_model_file,
            commands::pick_gguf_model_directory,
            commands::resolve_dropped_local_path,
            commands::get_model_config,
            commands::get_ui_language,
            commands::set_ui_language,
            commands::get_model_api_key_status,
            commands::save_model_provider_config,
            commands::activate_model_backend,
            commands::save_translation_preferences,
            commands::clear_model_api_key,
            commands::test_model_connection,
            commands::open_provider_api_portal,
            commands::start_settings_dragging,
            commands::hide_settings_window,
            commands::minimize_settings_window
        ])
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(selection) = handler_selection_button.take_candidate(app) {
                            if !handler_coordinator.trigger_captured(app.clone(), selection) {
                                handler_coordinator.trigger(app.clone());
                            }
                        } else {
                            handler_selection_button.dismiss(app);
                            handler_coordinator.trigger(app.clone());
                        }
                    }
                })
                .build(),
        );

    let app = builder
        .setup(move |app| {
            if let Err(error) = startup::create(app.handle()) {
                warn!(%error, "Startup presentation unavailable");
            }
            create_overlay_window(app.handle())
                .map_err(|error| io::Error::other(format!("创建翻译浮层失败：{error}")))?;
            create_selection_button_window(app.handle())
                .map_err(|error| io::Error::other(format!("创建划词翻译按钮失败：{error}")))?;
            create_tray_feedback_window(app.handle())
                .map_err(|error| io::Error::other(format!("创建托盘风格切换提示失败：{error}")))?;
            let config_store = crate::model_config::load(app.handle())
                .map_err(|error| io::Error::other(format!("加载模型配置失败：{error}")))?;
            let credential_store = CredentialStore;
            if let Err(error) =
                credential_store.migrate_legacy_api_key(&config_store.get().api.base_url)
            {
                warn!(
                    application = "Translay",
                    capture_method = "credential-migration",
                    text_length = 0,
                    elapsed_ms = 0,
                    error_code = "API_KEY_MIGRATION_FAILED",
                    %error,
                    "legacy API key could not be migrated to its provider scope"
                );
            }
            let llama_runtime = crate::llama_runtime::LlamaRuntime::default();
            llama_runtime.attach_app(app.handle().clone());
            let translation_service = TranslationService::new_with_llama(
                config_store.clone(),
                credential_store.clone(),
                llama_runtime.clone(),
            );
            setup_selection_button.initialize_enabled(config_store.get().selection_icon_enabled);
            app.manage(config_store);
            app.manage(credential_store);
            app.manage(llama_runtime);
            app.manage(translation_service);

            setup_coordinator
                .overlay()
                .configure_native_style(app.handle())
                .map_err(|error| io::Error::other(format!("配置浮层 Win32 样式失败：{error}")))?;

            setup_selection_button
                .configure_native_style(app.handle())
                .map_err(|error| io::Error::other(format!("配置划词按钮窗口失败：{error}")))?;
            setup_selection_button
                .start(app.handle().clone())
                .map_err(|error| io::Error::other(format!("启动划词检测失败：{error}")))?;

            tray_menu::create(app.handle()).map_err(io::Error::other)?;
            setup_tray(app)
                .map_err(|error| io::Error::other(format!("创建系统托盘失败：{error}")))?;
            setup_hotkeys
                .register(app.handle())
                .map_err(|error| io::Error::other(format!("注册全局快捷键失败：{error}")))?;
            let configured = model_backend::model_backend_is_available(
                &app.state::<ModelConfigStore>().get(),
                app.state::<CredentialStore>().inner(),
                app.state::<ModelConfigStore>().get().backend,
            );
            app.state::<startup::Startup>().settle(configured);
            startup::schedule_safety_finish(app.handle());
            let activation_app = app.handle().clone();
            crate::single_instance::listen_for_activation(move || {
                let handle = activation_app.clone();
                let _ = activation_app.run_on_main_thread(move || startup::repeat(&handle));
            });
            if std::env::args_os().any(|argument| argument == "--settings") {
                request_settings_window(app.handle());
            }
            info!(
                application = "Translay",
                capture_method = "startup",
                text_length = 0,
                elapsed_ms = 0,
                error_code = "",
                "Translay is running in the system tray"
            );
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            eprintln!("Translay 启动失败：{error}");
            let text: Vec<u16> = format!("Translay 启动失败：{error}")
                .encode_utf16()
                .chain(Some(0))
                .collect();
            unsafe {
                ::windows::Win32::UI::WindowsAndMessaging::MessageBoxW(
                    None,
                    ::windows::core::PCWSTR(text.as_ptr()),
                    ::windows::core::w!("Translay"),
                    ::windows::Win32::UI::WindowsAndMessaging::MB_OK
                        | ::windows::Win32::UI::WindowsAndMessaging::MB_ICONERROR,
                );
            }
            std::process::exit(1);
        });

    app.run(move |handle, event| match event {
        tauri::RunEvent::Exit => {
            tray::stop_clicks(handle);
            if let Some(llama) = handle.try_state::<crate::llama_runtime::LlamaRuntime>() {
                let _ = llama.stop_now();
            }
            handle.state::<windows::SettingsWindow>().stop();
            handle.state::<tray_menu::TrayMenu>().stop();
            selection_button.stop(handle);
            if hotkeys.unregister(handle).is_err() {
                error!(
                    application = "Translay",
                    capture_method = "shutdown",
                    text_length = 0,
                    elapsed_ms = 0,
                    error_code = "HOTKEY_UNREGISTER_FAILED",
                    "global shortcut unregister failed"
                );
            }
            // Exercise the idempotent path during every clean shutdown.
            let _ = hotkeys.unregister(handle);
        }
        _ => {}
    });
}
