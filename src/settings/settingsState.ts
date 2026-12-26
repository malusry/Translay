// Pure settings state helpers, kept separate from Tauri commands and React.
import type {
  ConnectionTestResult,
  GgufModelInfo,
  GgufReasoningProfile,
  LlamaRuntimeSnapshot,
  LlamaServerInfo,
  LocalLlamaConfig,
  ModelConfigView,
  SaveModelConfigInput,
  UiLanguage,
} from "./modelSettings";
import { uiCopy } from "../shared/i18n";

export type ConnectionHealth = "idle" | "working" | "success" | "error";

export function defaultLocalLlamaConfig(): LocalLlamaConfig {
  return {
    serverPath: "",
    sourceKind: "none",
    sourcePath: "",
    selectedModelPath: "",
    gpuLayers: -1,
    ctxSize: 4096,
    idleUnloadMinutes: 0,
    extraArgs: "",
  };
}

export function defaultLlamaRuntimeSnapshot(): LlamaRuntimeSnapshot {
  return {
    phase: "stopped",
    port: null,
    activeModelPath: null,
    activeModelName: null,
    activeLaunchSignature: null,
    accelerator: "",
    errorKind: "none",
    errorMessage: null,
    logTail: [],
  };
}

export function normalizeLocalPathKey(raw: string): string {
  return raw.trim().replace(/\//g, "\\").toLowerCase();
}

export function localLlamaLaunchSignature(
  server: LlamaServerInfo | null,
  llama: LocalLlamaConfig,
): string | null {
  const serverPath = server?.path?.trim();
  const modelPath = llama.selectedModelPath.trim();
  if (!serverPath || !modelPath) return null;
  return `${normalizeLocalPathKey(serverPath)}|${normalizeLocalPathKey(modelPath)}|${llama.gpuLayers}|${llama.ctxSize}|${llama.extraArgs.trim()}`;
}

export function isLlamaPendingRestart(
  runtime: LlamaRuntimeSnapshot,
  server: LlamaServerInfo | null,
  llama: LocalLlamaConfig,
): boolean {
  if (runtime.phase !== "running" || !runtime.activeLaunchSignature) {
    return false;
  }
  const next = localLlamaLaunchSignature(server, llama);
  if (!next) return false;
  return next !== runtime.activeLaunchSignature;
}

export function isLlamaModelChanged(
  runtime: LlamaRuntimeSnapshot,
  llama: LocalLlamaConfig,
): boolean {
  if (runtime.phase !== "running" || !runtime.activeModelPath) return false;
  const selected = llama.selectedModelPath.trim();
  if (!selected) return false;
  return normalizeLocalPathKey(runtime.activeModelPath) !== normalizeLocalPathKey(selected);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 1)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${Math.round(mb)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function fileBasename(rawPath: string): string {
  const normalized = rawPath.trim().replace(/[\\/]+$/, "");
  if (!normalized) return "";
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] ?? normalized;
}

export function resolveSelectedGgufModel(
  llama: LocalLlamaConfig,
  singleModel: GgufModelInfo | null,
  scannedModels: GgufModelInfo[],
): GgufModelInfo | null {
  const selected = llama.selectedModelPath.trim();
  if (!selected) return null;
  const key = normalizeLocalPathKey(selected);
  if (singleModel && normalizeLocalPathKey(singleModel.path) === key) {
    return singleModel;
  }
  return scannedModels.find((m) => normalizeLocalPathKey(m.path) === key) ?? null;
}

export function localModelDisplayName(
  llama: LocalLlamaConfig,
  singleModel: GgufModelInfo | null,
  scannedModels: GgufModelInfo[],
): string {
  const resolved = resolveSelectedGgufModel(llama, singleModel, scannedModels);
  if (resolved) return resolved.displayName;
  const base = fileBasename(llama.selectedModelPath);
  return base.replace(/\.gguf$/i, "");
}

export const apiProviderPresets = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-v4-flash",
    apiKeyLabel: "DeepSeek API Key",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.6-terra",
    apiKeyLabel: "OpenAI API Key",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5",
    apiKeyLabel: "Anthropic API Key",
  },
  {
    id: "zhipu",
    label: "智谱 AI",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.2",
    apiKeyLabel: "智谱 API Key",
  },
  {
    id: "moonshot",
    label: "月之暗面",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2.6",
    apiKeyLabel: "月之暗面 API Key",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-3.6-flash",
    apiKeyLabel: "Gemini API Key",
  },
] as const;

export const localProviderPresets = [
  {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
  },
  {
    id: "jan",
    label: "Jan",
    baseUrl: "http://127.0.0.1:1337/v1",
  },
  {
    id: "llamacpp",
    label: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
  },
  {
    id: "vllm",
    label: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
  },
] as const;

export type ApiProviderPreset = (typeof apiProviderPresets)[number]["id"];
export type LocalProviderPreset =
  (typeof localProviderPresets)[number]["id"];
export type ProviderPortalPreset = ApiProviderPreset | LocalProviderPreset;
export type ProviderPreset = ProviderPortalPreset | "custom";

export type TranslationPreferences = Pick<
  ModelConfigView,
  "mode" | "reasoningEnabled"
>;

export type ReasoningSupport =
  | "exact"
  | "minimum"
  | "fixed"
  | "unavailable"
  | "automatic";

function normalizeEndpoint(value: string): string {
  return value.trim().toLowerCase().replace(/\/+$/, "");
}

export function providerPresetForConfig(
  config: ModelConfigView,
): ProviderPreset {
  const endpoint = normalizeEndpoint(config[config.backend].baseUrl);

  const presets =
    config.backend === "api" ? apiProviderPresets : localProviderPresets;
  for (const preset of presets) {
    const baseUrl = normalizeEndpoint(preset.baseUrl);
    if (
      endpoint === baseUrl ||
      endpoint === `${baseUrl}/chat/completions` ||
      endpoint === `${baseUrl}/messages`
    ) {
      return preset.id;
    }
  }
  return "custom";
}

export function applyProviderPreset(
  config: ModelConfigView,
  preset: ProviderPreset,
): ModelConfigView {
  if (preset === "custom") {
    return config;
  }

  const isApiPreset = apiProviderPresets.some(
    (candidate) => candidate.id === preset,
  );
  if ((config.backend === "api") !== isApiPreset) {
    return config;
  }

  if (config.backend === "local") {
    const next = localProviderPresets.find(
      (candidate) => candidate.id === preset,
    )!;
    const currentPreset = providerPresetForConfig(config);
    const localModels = { ...config.localModels };
    if (currentPreset !== "custom" && config.local.model.trim()) {
      localModels[currentPreset] = config.local.model.trim();
    }
    const rememberedModel = localModels[preset]?.trim();

    return {
      ...config,
      localModels,
      local: {
        baseUrl: next.baseUrl,
        model:
          rememberedModel ||
          (currentPreset === "custom" ? config.local.model : ""),
      },
    };
  }

  const next = apiProviderPresets.find(
    (candidate) => candidate.id === preset,
  )!;
  const currentPreset = providerPresetForConfig(config);
  const apiModels = { ...config.apiModels };
  if (currentPreset !== "custom" && config.api.model.trim()) {
    apiModels[currentPreset] = config.api.model.trim();
  }
  const rememberedModel = apiModels[preset]?.trim();

  return {
    ...config,
    apiModels,
    api: {
      baseUrl: next.baseUrl,
      model: rememberedModel || next.defaultModel,
    },
  };
}

export function apiKeyLabelForPreset(
  preset: ProviderPreset,
  language: UiLanguage = "zh-CN",
): string {
  if (preset === "custom") {
    return "API Key";
  }
  if (language === "en") {
    if (preset === "zhipu") return "Zhipu API Key";
    if (preset === "moonshot") return "Moonshot API Key";
  }
  return (
    apiProviderPresets.find((candidate) => candidate.id === preset)
      ?.apiKeyLabel ?? "API Key"
  );
}

export function applyTranslationPreferences(
  config: ModelConfigView,
  preferences: TranslationPreferences,
): ModelConfigView {
  return {
    ...config,
    ...preferences,
  };
}

export function hasUnsavedProviderChanges(
  draft: ModelConfigView,
  saved: ModelConfigView | null,
  apiKey: string,
): boolean {
  if (!saved) {
    return true;
  }
  const provider = draft.backend;
  const draftEndpoint = draft[provider];
  const savedEndpoint = saved[provider];
  return (
    draftEndpoint.baseUrl.trim() !== savedEndpoint.baseUrl.trim() ||
    draftEndpoint.model.trim() !== savedEndpoint.model.trim() ||
    draft.timeoutSeconds !== saved.timeoutSeconds ||
    (provider === "api" && apiKey.trim().length > 0)
  );
}

export function applySavedProviderConfig(
  draft: ModelConfigView,
  saved: ModelConfigView,
  provider: ModelConfigView["backend"],
): ModelConfigView {
  return {
    ...draft,
    mode: saved.mode,
    reasoningEnabled: saved.reasoningEnabled,
    localModels: saved.localModels,
    apiModels: saved.apiModels,
    [provider]: saved[provider],
    timeoutSeconds: saved.timeoutSeconds,
    hasApiKey: saved.hasApiKey,
    apiKeyHint: saved.apiKeyHint,
  };
}

export function activeModelSummary(
  config: ModelConfigView,
  language: UiLanguage = "zh-CN",
): string {
  if (config.backend === "local" && config.localLlama?.selectedModelPath?.trim()) {
    const base = fileBasename(config.localLlama.selectedModelPath).replace(
      /\.gguf$/i,
      "",
    );
    return base || uiCopy(language).settings.modelUnconfigured;
  }
  const endpoint = config[config.backend];
  const model = endpoint.model.trim();
  return model || uiCopy(language).settings.modelUnconfigured;
}

export function isEditingActiveConfiguration(
  draft: ModelConfigView,
  active: ModelConfigView,
): boolean {
  if (draft.backend !== active.backend) {
    return false;
  }
  const draftEndpoint = draft[draft.backend];
  const activeEndpoint = active[active.backend];
  return (
    draftEndpoint.baseUrl.trim() === activeEndpoint.baseUrl.trim() &&
    draftEndpoint.model.trim() === activeEndpoint.model.trim() &&
    draft.timeoutSeconds === active.timeoutSeconds &&
    draft.reasoningEnabled === active.reasoningEnabled
  );
}

export function draftSignature(input: SaveModelConfigInput): string {
  const endpoint = input[input.backend];
  return JSON.stringify({
    backend: input.backend,
    baseUrl: endpoint.baseUrl.trim(),
    model: endpoint.model.trim(),
    timeoutSeconds: input.timeoutSeconds,
    reasoningEnabled: input.reasoningEnabled,
    apiKeySource:
      input.backend === "api" && input.apiKey?.trim() ? "new" : "saved",
  });
}

export function connectionFeedbackMessage(
  result: ConnectionTestResult,
  language: UiLanguage = "zh-CN",
): string {
  if (result.success) {
    return uiCopy(language).settings.connectedMs(result.elapsedMs);
  }
  return connectionErrorMessage(result.message, language);
}

export function connectionErrorMessage(
  error: unknown,
  language: UiLanguage = "zh-CN",
): string {
  const copy = uiCopy(language).settings;
  let detail: string;
  if (error instanceof Error) {
    detail = error.message;
  } else if (typeof error === "string") {
    detail = error;
  } else {
    try {
      detail = JSON.stringify(error) ?? "";
    } catch {
      detail = String(error);
    }
  }
  detail = detail.trim();
  if (!detail) return copy.connectionFailedEmpty;

  // Explain bare diagnostics only; preserve provider prose and full raw details.
  const http = /^HTTP\s+(\d{3})$/i.exec(detail);
  const httpHints: Record<string, string> = {
    "401": copy.httpHints["401"],
    "403": copy.httpHints["403"],
    "404": copy.httpHints["404"],
    "408": copy.httpHints["408"],
    "429": copy.httpHints["429"],
  };
  const networkHints: Record<string, string> = {
    ECONNREFUSED: copy.networkHints.ECONNREFUSED,
    ENOTFOUND: copy.networkHints.ENOTFOUND,
    ETIMEDOUT: copy.networkHints.ETIMEDOUT,
  };
  const hint = http
    ? httpHints[http[1]] ?? (http[1].startsWith("5") ? copy.httpHints.server : undefined)
    : networkHints[detail.toUpperCase()];
  if (hint) return copy.connectionFailedHint(hint, detail);
  return detail.startsWith(copy.connectionFailedPrefix.trim())
    ? detail
    : `${copy.connectionFailedPrefix}${detail}`;
}

export function reasoningDescriptionForConfig(
  config: ModelConfigView,
  language: UiLanguage = "zh-CN",
  ggufProfile?: GgufReasoningProfile | null,
): string {
  const r = uiCopy(language).settings.reasoning;
  const academic = config.mode === "academic";

  if (config.backend === "local" && ggufProfile) {
    const levels = ggufProfile.effortLevels ?? [];
    if (ggufProfile.canDisable) {
      if (!config.reasoningEnabled) {
        return r.exactOff;
      }
      if (!ggufProfile.supportsReasoningEffort) {
        return r.exactOn;
      }
      if (academic) {
        if (levels.includes("high")) return r.studyHighOn;
        if (levels.includes("medium")) return r.minimumMediumOn;
      }
      return r.exactLowOn;
    }
    if (ggufProfile.supportsReasoningEffort) {
      if (!config.reasoningEnabled) {
        return r.minimumLowOff;
      }
      if (academic) {
        if (levels.includes("high")) return r.studyHighOn;
        if (levels.includes("medium")) return r.minimumMediumOn;
        return r.exactLowOn;
      }
      return levels.includes("medium") ? r.minimumMediumOn : r.minimumHighOn;
    }
    if (ggufProfile.isFixedReasoning) {
      return r.fixed;
    }
    return r.unavailable;
  }

  const support = reasoningSupportForConfig(config);
  const preset = providerPresetForConfig(config);
  const usesBooleanSwitch =
    preset === "deepseek" ||
    preset === "anthropic" ||
    preset === "zhipu" ||
    (preset === "moonshot" && support === "exact");

  if (support === "exact") {
    if (!config.reasoningEnabled) return r.exactOff;
    if (usesBooleanSwitch) return r.exactOn;
    return academic ? r.studyHighOn : r.exactLowOn;
  }
  if (support === "minimum") {
    if (!config.reasoningEnabled) return r.minimumOff;
    return academic ? r.studyHighOn : r.minimumOn;
  }
  if (support === "fixed") {
    return r.fixed;
  }
  if (support === "unavailable") {
    return r.unavailable;
  }
  return config.reasoningEnabled ? r.autoOn : r.autoOff;
}

export function reasoningSupportForConfig(
  config: ModelConfigView,
): ReasoningSupport {
  const endpoint = config[config.backend];
  const model = (
    config.backend === "local" && config.localLlama?.selectedModelPath?.trim()
      ? fileBasename(config.localLlama.selectedModelPath)
      : endpoint.model
  )
    .trim()
    .toLowerCase();
  const preset = providerPresetForConfig(config);

  if (preset === "deepseek") {
    return containsAny(model, ["deepseek-r1", "deepseek-reasoner"])
      ? "fixed"
      : "exact";
  }
  if (preset === "openai") {
    if (model.includes("-pro")) {
      return "fixed";
    }
    if (model.includes("gpt-oss")) {
      return "minimum";
    }
    if (openAiSupportsNoReasoning(model)) {
      return "exact";
    }
    if (isOpenAiReasoningModel(model)) {
      return "minimum";
    }
    return "unavailable";
  }
  if (preset === "anthropic") {
    return isClaudeThinkingModel(model) ? "exact" : "unavailable";
  }
  if (preset === "zhipu") {
    return containsAny(model, [
      "glm-4.5",
      "glm-4.6",
      "glm-4.7",
      "glm-5",
      "glm-6",
      "glm-z1",
    ])
      ? "exact"
      : "unavailable";
  }
  if (preset === "moonshot") {
    if (containsAny(model, ["kimi-k2.5", "kimi-k2.6"])) {
      return "exact";
    }
    if (model.includes("kimi-k3")) {
      return "minimum";
    }
    if (model.includes("kimi-k2.7-code")) {
      return "fixed";
    }
    return "unavailable";
  }
  if (preset === "gemini") {
    if (model.includes("gemini-2.5") && !model.includes("pro")) {
      return "exact";
    }
    if (
      model.includes("gemini-2.5-pro") ||
      modelMajorAtLeast(model, "gemini-", 3)
    ) {
      return "minimum";
    }
    return "unavailable";
  }

  if (isFixedReasoningModel(model)) {
    return model.includes("deepseek-r1") || model.includes("kimi-k2.7-code")
      ? "fixed"
      : "minimum";
  }
  if (isRecognizedReasoningModel(model)) {
    return "exact";
  }
  return config.backend === "local" ? "automatic" : "unavailable";
}

function openAiSupportsNoReasoning(model: string): boolean {
  const match = /^gpt-5\.(\d+)/.exec(model);
  return match !== null && Number(match[1]) >= 1;
}

function isOpenAiReasoningModel(model: string): boolean {
  return /^(o1|o3|o4|gpt-5)/.test(model) || model.includes("gpt-oss");
}

function isClaudeThinkingModel(model: string): boolean {
  return containsAny(model, [
    "claude-3-7",
    "claude-sonnet-4",
    "claude-opus-4",
    "claude-haiku-4",
    "claude-sonnet-5",
    "claude-opus-5",
    "claude-haiku-5",
  ]);
}

function isFixedReasoningModel(model: string): boolean {
  return containsAny(model, [
    "gpt-oss",
    "muse-glimmer",
    "muse_glimmer",
    "deepseek-r1",
    "deepseek-reasoner",
    "kimi-k2.7-code",
    "kimi-k3",
    "command-a-reasoning",
  ]);
}

function isRecognizedReasoningModel(model: string): boolean {
  return (
    isOpenAiReasoningModel(model) ||
    containsAny(model, [
      "qwen3",
      "qwen-3",
      "qwen4",
      "qwen-4",
      "deepseek-v3.1",
      "deepseek-v4",
      "gemma-4",
      "granite-3.2",
      "nemotron",
      "glm-4.5",
      "glm-4.6",
      "glm-4.7",
      "glm-5",
      "kimi-k2.5",
      "kimi-k2.6",
    ])
  );
}

function modelMajorAtLeast(
  model: string,
  prefix: string,
  minimum: number,
): boolean {
  if (!model.startsWith(prefix)) {
    return false;
  }
  const major = Number(model.slice(prefix.length).split(/[.\-_]/)[0]);
  return Number.isFinite(major) && major >= minimum;
}

function containsAny(value: string, candidates: string[]): boolean {
  return candidates.some((candidate) => value.includes(candidate));
}
