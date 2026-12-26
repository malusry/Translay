import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ApiKeyStatus,
  ConnectionTestResult,
  DroppedLocalPath,
  GgufDirectoryScan,
  GgufModelInfo,
  LlamaRuntimeSnapshot,
  LlamaServerInfo,
  LocalLlamaConfig,
  ModelBackend,
  ModelConfigView,
  SaveModelConfigInput,
  TranslationMode,
  UiLanguage,
} from "./modelSettings";
import type {
  LocalProviderPreset,
  ProviderPortalPreset,
} from "./settingsState";

const commands = {
  activateModelBackend: "activate_model_backend",
  clearModelApiKey: "clear_model_api_key",
  detectActiveLocalModel: "detect_active_local_model",
  detectLocalLlamaServer: "detect_local_llama_server",
  getLlamaRuntimeStatus: "get_llama_runtime_status",
  getModelApiKeyStatus: "get_model_api_key_status",
  getModelConfig: "get_model_config",
  hideSettingsWindow: "hide_settings_window",
  inspectLocalGgufFile: "inspect_local_gguf_file",
  minimizeSettingsWindow: "minimize_settings_window",
  openProviderApiPortal: "open_provider_api_portal",
  pickGgufModelDirectory: "pick_gguf_model_directory",
  pickGgufModelFile: "pick_gguf_model_file",
  pickLlamaServerFile: "pick_llama_server_file",
  resolveDroppedLocalPath: "resolve_dropped_local_path",
  saveLocalLlamaConfig: "save_local_llama_config",
  saveModelProviderConfig: "save_model_provider_config",
  saveTranslationPreferences: "save_translation_preferences",
  scanLocalGgufDirectory: "scan_local_gguf_directory",
  setUiLanguage: "set_ui_language",
  startLocalLlama: "start_local_llama",
  startSettingsDragging: "start_settings_dragging",
  stopLocalLlama: "stop_local_llama",
  testModelConnection: "test_model_connection",
} as const;

const events = {
  llamaRuntimeStatus: "llama-runtime-status",
  modelBackendChanged: "model-backend-changed",
  settingsDragState: "settings-drag-state",
  settingsPathDropped: "settings-path-dropped",
} as const;

export function getModelConfig(): Promise<ModelConfigView> {
  return invoke<ModelConfigView>(commands.getModelConfig);
}

export function getModelApiKeyStatus(
  baseUrl: string,
): Promise<ApiKeyStatus> {
  return invoke<ApiKeyStatus>(commands.getModelApiKeyStatus, { baseUrl });
}

export function detectActiveLocalModel(
  provider: LocalProviderPreset,
  baseUrl: string,
): Promise<string | null> {
  return invoke<string | null>(commands.detectActiveLocalModel, {
    provider,
    baseUrl,
  });
}

export function detectLocalLlamaServer(
  configuredPath?: string,
): Promise<LlamaServerInfo> {
  return invoke<LlamaServerInfo>(commands.detectLocalLlamaServer, {
    configuredPath,
  });
}

export function getLlamaRuntimeStatus(): Promise<LlamaRuntimeSnapshot> {
  return invoke<LlamaRuntimeSnapshot>(commands.getLlamaRuntimeStatus);
}

export function inspectLocalGgufFile(path: string): Promise<GgufModelInfo> {
  return invoke<GgufModelInfo>(commands.inspectLocalGgufFile, { path });
}

export function scanLocalGgufDirectory(
  directory: string,
): Promise<GgufDirectoryScan> {
  return invoke<GgufDirectoryScan>(commands.scanLocalGgufDirectory, {
    directory,
  });
}

export function saveLocalLlamaConfig(
  localLlama: LocalLlamaConfig,
): Promise<ModelConfigView> {
  return invoke<ModelConfigView>(commands.saveLocalLlamaConfig, { localLlama });
}

export function startLocalLlama(): Promise<LlamaRuntimeSnapshot> {
  return invoke<LlamaRuntimeSnapshot>(commands.startLocalLlama);
}

export function stopLocalLlama(): Promise<LlamaRuntimeSnapshot> {
  return invoke<LlamaRuntimeSnapshot>(commands.stopLocalLlama);
}

export function pickLlamaServerFile(): Promise<string | null> {
  return invoke<string | null>(commands.pickLlamaServerFile);
}

export function pickGgufModelFile(): Promise<string | null> {
  return invoke<string | null>(commands.pickGgufModelFile);
}

export function pickGgufModelDirectory(): Promise<string | null> {
  return invoke<string | null>(commands.pickGgufModelDirectory);
}

export function resolveDroppedLocalPath(
  path: string,
): Promise<DroppedLocalPath> {
  return invoke<DroppedLocalPath>(commands.resolveDroppedLocalPath, { path });
}

export function saveTranslationPreferences(
  mode: TranslationMode,
  reasoningEnabled: boolean,
): Promise<void> {
  return invoke(commands.saveTranslationPreferences, {
    mode,
    reasoningEnabled,
  });
}

export function setUiLanguage(
  language: UiLanguage,
): Promise<ModelConfigView> {
  return invoke<ModelConfigView>(commands.setUiLanguage, { language });
}

export function saveModelProviderConfig(
  input: SaveModelConfigInput,
): Promise<ModelConfigView> {
  return invoke<ModelConfigView>(commands.saveModelProviderConfig, { input });
}

export function testModelConnection(
  input: SaveModelConfigInput,
): Promise<ConnectionTestResult> {
  return invoke<ConnectionTestResult>(commands.testModelConnection, { input });
}

export function clearModelApiKey(baseUrl: string): Promise<ApiKeyStatus> {
  return invoke<ApiKeyStatus>(commands.clearModelApiKey, { baseUrl });
}

export function activateModelBackend(
  backend: ModelBackend,
): Promise<ModelConfigView> {
  return invoke<ModelConfigView>(commands.activateModelBackend, { backend });
}

export function hideSettingsWindow(): Promise<void> {
  return invoke(commands.hideSettingsWindow);
}

export function minimizeSettingsWindow(): Promise<void> {
  return invoke(commands.minimizeSettingsWindow);
}

export function openProviderApiPortal(
  provider: ProviderPortalPreset,
): Promise<void> {
  return invoke(commands.openProviderApiPortal, { provider });
}

export function startSettingsDragging(): Promise<void> {
  return invoke(commands.startSettingsDragging);
}

export function onModelBackendChanged(
  handler: (config: ModelConfigView) => void,
): Promise<UnlistenFn> {
  return listen<ModelConfigView>(
    events.modelBackendChanged,
    ({ payload }) => handler(payload),
  );
}

export function onLlamaRuntimeStatus(
  handler: (snapshot: LlamaRuntimeSnapshot) => void,
): Promise<UnlistenFn> {
  return listen<LlamaRuntimeSnapshot>(
    events.llamaRuntimeStatus,
    ({ payload }) => handler(payload),
  );
}

export function onSettingsDragState(
  handler: (dragging: boolean) => void,
): Promise<UnlistenFn> {
  return listen<boolean>(events.settingsDragState, ({ payload }) =>
    handler(Boolean(payload)),
  );
}

export function onSettingsPathDropped(
  handler: (path: string) => void,
): Promise<UnlistenFn> {
  return listen<string>(events.settingsPathDropped, ({ payload }) =>
    handler(payload),
  );
}
