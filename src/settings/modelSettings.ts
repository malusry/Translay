// Shared contracts for the settings UI and backend commands.
import type { TranslationMode, UiLanguage } from "../shared/types";

export type { TranslationMode, UiLanguage } from "../shared/types";

export type ModelBackend = "local" | "api";

export type LocalModelSourceKind = "none" | "file" | "directory";

export interface LocalLlamaConfig {
  serverPath: string;
  sourceKind: LocalModelSourceKind;
  sourcePath: string;
  selectedModelPath: string;
  gpuLayers: number;
  ctxSize: number;
  idleUnloadMinutes: number;
  extraArgs: string;
}

export interface GgufReasoningProfile {
  supportsEnableThinking: boolean;
  canDisable: boolean;
  disableEffort?: string | null;
  supportsReasoningEffort: boolean;
  effortLevels?: string[];
  isFixedReasoning: boolean;
}

export interface GgufModelInfo {
  path: string;
  fileName: string;
  displayName: string;
  relativeDir?: string | null;
  architecture: string | null;
  quantization: string | null;
  sizeBytes: number;
  shardCount: number;
  isReasoningHint: boolean;
  reasoningProfile?: GgufReasoningProfile | null;
  modifiedMs: number;
}

export interface GgufDirectoryScan {
  directory: string;
  models: GgufModelInfo[];
  ignoredAuxiliary: string[];
}

export interface LlamaServerInfo {
  found: boolean;
  path: string | null;
  accelerator: string;
  source: string;
}

export type LlamaRuntimePhase = "stopped" | "starting" | "running" | "error";

export type LlamaErrorKind =
  | "none"
  | "engineMissing"
  | "modelMissing"
  | "oom"
  | "incompatibleModel"
  | "invalidArgs"
  | "processExited"
  | "timeout";

export interface LlamaRuntimeSnapshot {
  phase: LlamaRuntimePhase;
  port: number | null;
  activeModelPath: string | null;
  activeModelName: string | null;
  activeLaunchSignature: string | null;
  accelerator: string;
  errorKind: LlamaErrorKind;
  errorMessage: string | null;
  logTail: string[];
}

export type DroppedLocalPath =
  | { kind: "file"; model: GgufModelInfo }
  | { kind: "directory"; scan: GgufDirectoryScan };

export interface EndpointConfig {
  baseUrl: string;
  model: string;
}

export interface ModelConfigView {
  backend: ModelBackend;
  mode: TranslationMode;
  language?: UiLanguage;
  reasoningEnabled: boolean;
  local: EndpointConfig;
  localLlama?: LocalLlamaConfig;
  api: EndpointConfig;
  localModels: Record<string, string>;
  apiModels: Record<string, string>;
  timeoutSeconds: number;
  hasApiKey: boolean;
  apiKeyHint: string | null;
}

export interface ApiKeyStatus {
  hasApiKey: boolean;
  apiKeyHint: string | null;
}

export interface SaveModelConfigInput {
  backend: ModelBackend;
  mode: TranslationMode;
  language?: UiLanguage;
  reasoningEnabled: boolean;
  local: EndpointConfig;
  localLlama?: LocalLlamaConfig;
  api: EndpointConfig;
  timeoutSeconds: number;
  apiKey: string | null;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  elapsedMs: number;
}
