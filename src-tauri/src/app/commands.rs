use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{Emitter, Manager};
use tracing::info;

use crate::{
    capture_coordinator::CaptureCoordinator,
    capture_session::CaptureSession,
    clipboard_service::{CLIPBOARD_METHOD, ClipboardService},
    credential_store::CredentialStore,
    explanation::{ExplanationContent, until_cancelled},
    latest_capture_store::LatestCaptureStore,
    llama_runtime::{LlamaRuntime, LlamaRuntimeSnapshot, LlamaServerInfo, detect_llama_server},
    model_config::{
        ApiKeyStatus, LocalLlamaConfig, ModelBackend, ModelConfigStore, ModelConfigView,
        SaveModelConfig, UiLanguage,
    },
    models, native_dialog,
    overlay_manager::OverlayManager,
    selection_button::SelectionButtonManager,
    translation::TranslationMode,
    translation_service::{ConnectionTestResult, TranslationService},
};
use translay_core::gguf::{
    GgufDirectoryScan, GgufModelInfo, inspect_gguf_file, scan_gguf_directory,
};

use super::{local_model_detection, model_backend, windows};

static OVERLAY_FRONTEND_READY: AtomicBool = AtomicBool::new(false);

#[cfg(test)]
use translay_core::portals::PROVIDER_API_PORTALS;
use translay_core::portals::provider_api_portal_url;

#[tauri::command]
pub(super) fn open_provider_api_portal(provider: String) -> Result<(), String> {
    let url = provider_api_portal_url(&provider)
        .ok_or_else(|| "未知的模型服务，无法打开官方页面".to_owned())?;
    open_external_url(url)
}

fn open_external_url(url: &str) -> Result<(), String> {
    use ::windows::{
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        core::PCWSTR,
    };

    let operation = "open\0".encode_utf16().collect::<Vec<_>>();
    let target = url
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(operation.as_ptr()),
            PCWSTR(target.as_ptr()),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("无法调用默认浏览器打开模型服务官方页面".to_owned());
    }
    Ok(())
}

#[tauri::command]
pub(super) fn overlay_frontend_ready() {
    if !OVERLAY_FRONTEND_READY.swap(true, Ordering::AcqRel) {
        info!(
            application = "Translay",
            capture_method = "overlay-ipc",
            text_length = 0,
            elapsed_ms = 0,
            error_code = "",
            "overlay frontend IPC is ready"
        );
    }
}

#[tauri::command]
pub(super) fn get_latest_capture(
    store: tauri::State<'_, LatestCaptureStore>,
) -> Option<models::CapturePayload> {
    store.get()
}

#[tauri::command]
pub(super) fn ack_capture(
    app: tauri::AppHandle,
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
) -> bool {
    overlay.acknowledge(&app, request_id)
}

#[tauri::command]
pub(super) fn dismiss_overlay(
    app: tauri::AppHandle,
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
) -> bool {
    overlay.dismiss_request(&app, request_id)
}

#[tauri::command]
pub(super) fn set_overlay_hovered(
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
    hovered: bool,
) -> bool {
    overlay.set_hovered(request_id, hovered)
}

#[tauri::command]
pub(super) fn fit_overlay_height(
    app: tauri::AppHandle,
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
    logical_height: i32,
    preserve_position: bool,
) -> bool {
    overlay.fit_height(&app, request_id, logical_height, preserve_position)
}

#[tauri::command]
pub(super) fn retry_capture(
    app: tauri::AppHandle,
    request_id: u64,
    coordinator: tauri::State<'_, CaptureCoordinator>,
) -> Result<bool, String> {
    coordinator.retry(app, request_id)
}

#[tauri::command]
pub(super) fn retranslate_with_mode(
    app: tauri::AppHandle,
    request_id: u64,
    mode: TranslationMode,
    coordinator: tauri::State<'_, CaptureCoordinator>,
) -> Result<bool, String> {
    coordinator.retranslate_with_mode(app, request_id, mode)
}

#[tauri::command]
pub(super) fn begin_overlay_drag(
    app: tauri::AppHandle,
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
) -> bool {
    overlay.begin_drag(&app, request_id)
}

#[tauri::command]
pub(super) fn update_overlay_drag(
    app: tauri::AppHandle,
    overlay: tauri::State<'_, OverlayManager>,
    request_id: u64,
) -> bool {
    overlay.update_drag(&app, request_id)
}

#[tauri::command]
pub(super) fn end_overlay_drag(overlay: tauri::State<'_, OverlayManager>, request_id: u64) -> bool {
    overlay.end_drag(request_id)
}

#[tauri::command]
pub(super) fn translate_detected_selection(
    app: tauri::AppHandle,
    coordinator: tauri::State<'_, CaptureCoordinator>,
    selection_button: tauri::State<'_, SelectionButtonManager>,
) -> bool {
    let Some(selection) = selection_button.take_candidate(&app) else {
        return false;
    };
    let selection = validate_detected_selection_with_clipboard(selection);
    coordinator.trigger_captured(app, selection)
}

fn validate_detected_selection_with_clipboard(
    mut selection: models::CapturedSelection,
) -> models::CapturedSelection {
    let validation_session = CaptureSession::default();
    let request = validation_session.begin();
    if let Ok(capture) = ClipboardService::capture_with_timeout(
        selection.foreground_context.clone(),
        request.cancellation,
    ) {
        selection.text = capture.text;
        selection.source = format!("{CLIPBOARD_METHOD}:SelectionValidation");
        selection.clipboard_restored = Some(capture.restored);
        selection.warning_code = capture.warning_code;
    }
    selection
}

#[tauri::command]
pub(super) fn copy_translation(text: String) -> Result<(), String> {
    ClipboardService::write_text(&text)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExplanationStreamEvent {
    request_id: u64,
    attempt_id: u64,
    content: ExplanationContent,
}

#[tauri::command]
pub(super) async fn explain_translation(
    app: tauri::AppHandle,
    request_id: u64,
    attempt_id: u64,
    store: tauri::State<'_, LatestCaptureStore>,
    service: tauri::State<'_, TranslationService>,
) -> Result<Option<ExplanationContent>, String> {
    let store = store.inner().clone();
    if let Some(cached) = store.cached_explanation(request_id) {
        return Ok(Some(cached));
    }
    let Some((request, cancelled)) = store.begin_explanation(request_id, attempt_id) else {
        return Ok(None);
    };
    let service = service.inner().clone();
    let stream_app = app.clone();
    let mut last_emit: Option<Instant> = None;
    let Some(result) = until_cancelled(
        cancelled,
        service.explain_streaming(&request, |content| {
            let now = Instant::now();
            if last_emit.is_some_and(|prev| now.duration_since(prev) < Duration::from_millis(60)) {
                return;
            }
            last_emit = Some(now);
            if let Some(window) = stream_app.get_webview_window("overlay") {
                let _ = window.emit(
                    "explanation-stream",
                    ExplanationStreamEvent {
                        request_id,
                        attempt_id,
                        content,
                    },
                );
            }
        }),
    )
    .await
    else {
        return Ok(None);
    };
    // Dropping the losing HTTP future stops client-side waiting and reading.
    if !store.finish_explanation(request_id, attempt_id, result.as_ref().ok().cloned()) {
        return Ok(None);
    }
    result.map(Some)
}

#[tauri::command]
pub(super) fn cancel_explanation(
    request_id: u64,
    attempt_id: u64,
    store: tauri::State<'_, LatestCaptureStore>,
) -> bool {
    store.cancel_explanation(request_id, attempt_id)
}

#[tauri::command]
pub(super) fn get_model_config(
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ModelConfigView, String> {
    model_config_view(config.inner(), credentials.inner())
}

pub(super) fn model_config_view(
    config: &ModelConfigStore,
    credentials: &CredentialStore,
) -> Result<ModelConfigView, String> {
    translay_core::settings::model_config_view(config, credentials)
}

#[tauri::command]
pub(super) fn get_model_api_key_status(
    base_url: String,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ApiKeyStatus, String> {
    read_api_key_status(credentials.inner(), &base_url)
}

#[tauri::command]
pub(super) async fn detect_active_local_model(
    provider: String,
    base_url: String,
) -> Option<String> {
    local_model_detection::detect(&provider, &base_url).await
}

#[tauri::command]
pub(super) async fn detect_local_llama_server(
    configured_path: Option<String>,
    config: tauri::State<'_, ModelConfigStore>,
) -> Result<LlamaServerInfo, String> {
    let target = configured_path.unwrap_or_else(|| config.get().local_llama.server_path);
    tauri::async_runtime::spawn_blocking(move || detect_llama_server(&target))
        .await
        .map_err(|error| format!("检测 llama-server 失败：{error}"))
}

#[tauri::command]
pub(super) fn get_llama_runtime_status(
    llama: tauri::State<'_, LlamaRuntime>,
) -> LlamaRuntimeSnapshot {
    llama.snapshot()
}

#[tauri::command]
pub(super) async fn inspect_local_gguf_file(path: String) -> Result<GgufModelInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inspect_gguf_file(std::path::Path::new(path.trim()))
    })
    .await
    .map_err(|error| format!("读取模型文件信息失败：{error}"))?
}

#[tauri::command]
pub(super) async fn scan_local_gguf_directory(
    directory: String,
) -> Result<GgufDirectoryScan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scan_gguf_directory(std::path::Path::new(directory.trim()))
    })
    .await
    .map_err(|error| format!("扫描模型目录失败：{error}"))?
}

#[tauri::command]
pub(super) fn save_local_llama_config(
    app: tauri::AppHandle,
    local_llama: LocalLlamaConfig,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
    llama: tauri::State<'_, LlamaRuntime>,
) -> Result<ModelConfigView, String> {
    let saved = config.save_local_llama(local_llama)?;
    llama.update_idle_minutes(saved.local_llama.idle_unload_minutes);
    model_backend::refresh_tray_model_switch(&app, config.inner(), credentials.inner());
    model_config_view(config.inner(), credentials.inner())
}

#[tauri::command]
pub(super) async fn start_local_llama(
    config: tauri::State<'_, ModelConfigStore>,
    llama: tauri::State<'_, LlamaRuntime>,
) -> Result<LlamaRuntimeSnapshot, String> {
    let current = config.get();
    let llama = llama.inner().clone();
    llama
        .ensure_ready(&current.local_llama, current.language)
        .await?;
    Ok(llama.snapshot())
}

#[tauri::command]
pub(super) fn stop_local_llama(llama: tauri::State<'_, LlamaRuntime>) -> LlamaRuntimeSnapshot {
    llama.stop_now()
}

fn settings_owner_hwnd(app: &tauri::AppHandle) -> Option<isize> {
    app.get_webview_window("settings")
        .and_then(|window| window.hwnd().ok())
        .map(|hwnd| hwnd.0 as isize)
}

fn initial_dir_from_path(raw: &str) -> Option<std::path::PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = std::path::PathBuf::from(trimmed);
    if path.is_dir() {
        Some(path)
    } else {
        path.parent()
            .filter(|parent| parent.is_dir())
            .map(std::path::Path::to_path_buf)
    }
}

#[tauri::command]
pub(super) async fn pick_llama_server_file(
    app: tauri::AppHandle,
    config: tauri::State<'_, ModelConfigStore>,
) -> Result<Option<String>, String> {
    let current = config.get();
    let title = if current.language.is_english() {
        "Select llama-server.exe"
    } else {
        "选择 llama-server.exe"
    };
    let filter_name = if current.language.is_english() {
        "llama-server executable (*.exe)"
    } else {
        "llama-server 可执行程序 (*.exe)"
    };
    let initial = initial_dir_from_path(&current.local_llama.server_path);
    native_dialog::pick_file(
        settings_owner_hwnd(&app),
        title.to_owned(),
        filter_name.to_owned(),
        "*.exe".to_owned(),
        initial,
    )
    .await
    .map(|opt| opt.map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub(super) async fn pick_gguf_model_file(
    app: tauri::AppHandle,
    config: tauri::State<'_, ModelConfigStore>,
) -> Result<Option<String>, String> {
    let current = config.get();
    let title = if current.language.is_english() {
        "Select GGUF model file"
    } else {
        "选择 GGUF 模型文件"
    };
    let filter_name = if current.language.is_english() {
        "GGUF Models (*.gguf)"
    } else {
        "GGUF 模型文件 (*.gguf)"
    };
    let initial = initial_dir_from_path(&current.local_llama.selected_model_path)
        .or_else(|| initial_dir_from_path(&current.local_llama.source_path));
    native_dialog::pick_file(
        settings_owner_hwnd(&app),
        title.to_owned(),
        filter_name.to_owned(),
        "*.gguf".to_owned(),
        initial,
    )
    .await
    .map(|opt| opt.map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub(super) async fn pick_gguf_model_directory(
    app: tauri::AppHandle,
    config: tauri::State<'_, ModelConfigStore>,
) -> Result<Option<String>, String> {
    let current = config.get();
    let title = if current.language.is_english() {
        "Select GGUF models folder"
    } else {
        "选择模型目录（自动扫描 .gguf）"
    };
    let initial = initial_dir_from_path(&current.local_llama.source_path)
        .or_else(|| initial_dir_from_path(&current.local_llama.selected_model_path));
    native_dialog::pick_directory(settings_owner_hwnd(&app), title.to_owned(), initial)
        .await
        .map(|opt| opt.map(|p| p.to_string_lossy().into_owned()))
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum DroppedLocalPath {
    File { model: GgufModelInfo },
    Directory { scan: GgufDirectoryScan },
}

#[tauri::command]
pub(super) async fn resolve_dropped_local_path(
    path: String,
    config: tauri::State<'_, ModelConfigStore>,
) -> Result<DroppedLocalPath, String> {
    let language = config.get().language;
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = path.trim();
        let p = std::path::Path::new(trimmed);
        if p.is_dir() {
            return Ok(DroppedLocalPath::Directory {
                scan: scan_gguf_directory(p)?,
            });
        }
        if p.is_file() {
            return Ok(DroppedLocalPath::File {
                model: inspect_gguf_file(p)?,
            });
        }
        Err(if language.is_english() {
            "Dropped path does not exist.".to_owned()
        } else {
            "拖入的文件或目录不存在".to_owned()
        })
    })
    .await
    .map_err(|error| format!("解析拖入路径失败：{error}"))?
}

fn read_api_key_status(
    credentials: &CredentialStore,
    base_url: &str,
) -> Result<ApiKeyStatus, String> {
    translay_core::settings::api_key_status(credentials, base_url)
}

#[tauri::command]
pub(super) fn save_model_provider_config(
    app: tauri::AppHandle,
    input: SaveModelConfig,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ModelConfigView, String> {
    translay_core::settings::save_provider_config(config.inner(), credentials.inner(), input)?;
    model_backend::refresh_tray_model_switch(&app, config.inner(), credentials.inner());
    model_config_view(config.inner(), credentials.inner())
}

#[tauri::command]
pub(super) fn activate_model_backend(
    app: tauri::AppHandle,
    backend: ModelBackend,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ModelConfigView, String> {
    model_backend::select_model_backend(config.inner(), backend)?;
    model_backend::sync_model_backend_surfaces(&app, config.inner(), credentials.inner())
}

#[tauri::command]
pub(super) fn get_ui_language(config: tauri::State<'_, ModelConfigStore>) -> UiLanguage {
    config.get().language
}

#[tauri::command]
pub(super) fn set_ui_language(
    app: tauri::AppHandle,
    language: UiLanguage,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ModelConfigView, String> {
    translay_core::settings::save_ui_language(config.inner(), language)?;
    model_backend::sync_model_backend_surfaces(&app, config.inner(), credentials.inner())
}

#[tauri::command]
pub(super) fn save_translation_preferences(
    app: tauri::AppHandle,
    mode: TranslationMode,
    reasoning_enabled: bool,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<(), String> {
    translay_core::settings::save_translation_preferences(config.inner(), mode, reasoning_enabled)?;
    model_backend::refresh_tray_model_switch(&app, config.inner(), credentials.inner());
    let _ = app.emit("translation-mode-changed", mode);
    Ok(())
}

#[tauri::command]
pub(super) fn clear_model_api_key(
    app: tauri::AppHandle,
    base_url: String,
    config: tauri::State<'_, ModelConfigStore>,
    credentials: tauri::State<'_, CredentialStore>,
) -> Result<ApiKeyStatus, String> {
    credentials.clear_api_key(&base_url)?;
    model_backend::refresh_tray_model_switch(&app, config.inner(), credentials.inner());
    read_api_key_status(credentials.inner(), &base_url)
}

#[tauri::command]
pub(super) async fn test_model_connection(
    mut input: SaveModelConfig,
    store: tauri::State<'_, ModelConfigStore>,
    service: tauri::State<'_, TranslationService>,
) -> Result<ConnectionTestResult, String> {
    if input.local_llama.is_none() {
        input.local_llama = Some(store.get().local_llama);
    }
    let config = translay_core::settings::connection_config(&input);
    let service = service.inner().clone();
    Ok(service
        .test_connection_with_config(config, input.api_key)
        .await)
}

#[tauri::command]
pub(super) fn start_settings_dragging(app: tauri::AppHandle) -> Result<(), String> {
    windows::start_settings_dragging(&app)
}

#[tauri::command]
pub(super) fn hide_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    windows::hide_settings_window(&app)
}

#[tauri::command]
pub(super) fn minimize_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    windows::minimize_settings_window(&app)
}

#[cfg(test)]
mod provider_api_portal_tests {
    use super::{PROVIDER_API_PORTALS, provider_api_portal_url};

    #[test]
    fn exposes_the_confirmed_api_and_local_provider_portals() {
        assert_eq!(PROVIDER_API_PORTALS.len(), 11);
        assert_eq!(
            provider_api_portal_url("gemini"),
            Some("https://aistudio.google.com/apikey")
        );
        assert_eq!(
            provider_api_portal_url("ollama"),
            Some("https://docs.ollama.com/api/openai-compatibility")
        );
        assert_eq!(provider_api_portal_url("custom"), None);
        assert_eq!(provider_api_portal_url("https://example.com"), None);
    }
}
