// Settings-window UI; system behavior remains in the Rust backend.
import {
  FormEvent,
  type FocusEvent,
  MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  GgufDirectoryScan,
  GgufModelInfo,
  GgufReasoningProfile,
  LlamaRuntimeSnapshot,
  LlamaServerInfo,
  LocalLlamaConfig,
  ModelBackend,
  ModelConfigView,
  SaveModelConfigInput,
  TranslationMode,
} from "./modelSettings";
import {
  activeModelSummary,
  apiKeyLabelForPreset,
  apiProviderPresets,
  applyProviderPreset,
  applySavedProviderConfig,
  applyTranslationPreferences,
  connectionFeedbackMessage,
  connectionErrorMessage,
  defaultLlamaRuntimeSnapshot,
  defaultLocalLlamaConfig,
  draftSignature,
  hasUnsavedProviderChanges,
  isEditingActiveConfiguration,
  isLlamaModelChanged,
  isLlamaPendingRestart,
  localModelDisplayName,
  localProviderPresets,
  normalizeLocalPathKey,
  providerPresetForConfig,
  reasoningDescriptionForConfig,
  type ConnectionHealth,
  type LocalProviderPreset,
  type ProviderPortalPreset,
  type ProviderPreset,
  type TranslationPreferences,
} from "./settingsState";
import * as settingsIpc from "./settingsIpc";
import {
  SettingsView,
  type SettingsSection,
  type SettingsStatus,
  type SettingsViewProps,
} from "./SettingsView";
import {
  nextUiLanguage,
  normalizeUiLanguage,
  presetDisplayLabel,
  uiCopy,
} from "../shared/i18n";
import "../shared/uiFonts";
import "./settings.css";

const initialConfig: ModelConfigView = {
  backend: "local",
  mode: "conversational",
  language: "zh-CN",
  reasoningEnabled: false,
  local: {
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "",
  },
  localLlama: defaultLocalLlamaConfig(),
  api: {
    baseUrl: "https://api.openai.com/v1",
    model: "",
  },
  localModels: {},
  apiModels: {},
  timeoutSeconds: 60,
  hasApiKey: false,
  apiKeyHint: null,
};

type SettingsProps = Pick<SettingsViewProps, "windowChrome" | "readOnly" | "notice" | "translationExtras"> & {
  initialSection?: SettingsSection;
  ipc?: typeof settingsIpc;
};

export function Settings({
  windowChrome, readOnly, notice, translationExtras,
  initialSection, ipc = settingsIpc,
}: SettingsProps = {}) {
  const {
    activateModelBackend,
    clearModelApiKey,
    detectActiveLocalModel,
    detectLocalLlamaServer,
    getLlamaRuntimeStatus,
    getModelApiKeyStatus,
    getModelConfig,
    hideSettingsWindow,
    inspectLocalGgufFile,
    minimizeSettingsWindow,
    onLlamaRuntimeStatus,
    onModelBackendChanged,
    onSettingsDragState,
    onSettingsPathDropped,
    openProviderApiPortal,
    pickGgufModelDirectory,
    pickGgufModelFile,
    pickLlamaServerFile,
    resolveDroppedLocalPath,
    saveLocalLlamaConfig,
    saveModelProviderConfig,
    saveTranslationPreferences: saveTranslationPreferencesToBackend,
    scanLocalGgufDirectory,
    setUiLanguage,
    startLocalLlama,
    startSettingsDragging,
    stopLocalLlama,
    testModelConnection,
  } = ipc;
  const hasExplicitInitialSection = initialSection !== undefined;
  const userSelectedSection = useRef(false);
  const [section, setSection] = useState<SettingsSection>(initialSection ?? "model");
  const [config, setConfig] = useState(initialConfig);
  const [activeConfig, setActiveConfig] = useState<ModelConfigView | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [editingApiKey, setEditingApiKey] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [translationSaving, setTranslationSaving] = useState(false);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const translationSaveInFlight = useRef(false);
  const saveFeedbackTimer = useRef<number | null>(null);
  const statusFeedbackTimer = useRef<number | null>(null);
  const apiKeyStatusRequest = useRef(0);
  const localModelDetectionRequest = useRef(0);
  const connectionTestRequest = useRef(0);
  const connectionTestInFlight = useRef(false);
  const connectionViewMounted = useRef(false);
  const [activeHealth, setActiveHealth] =
    useState<ConnectionHealth>("idle");
  const [testedDraft, setTestedDraft] = useState<{
    signature: string;
    health: "success" | "error";
  } | null>(null);
  const [status, setStatus] = useState<SettingsStatus>({
    kind: "idle",
    message: "",
  });
  const [connectionStatus, setConnectionStatus] = useState<SettingsStatus>({
    kind: "idle",
    message: "",
  });
  const [llamaServer, setLlamaServer] = useState<LlamaServerInfo | null>(null);
  const [llamaRuntime, setLlamaRuntime] = useState<LlamaRuntimeSnapshot>(
    defaultLlamaRuntimeSnapshot,
  );
  const [singleGgufModel, setSingleGgufModel] = useState<GgufModelInfo | null>(
    null,
  );
  const [selectedGgufProfile, setSelectedGgufProfile] =
    useState<GgufReasoningProfile | null>(null);
  const [ggufDirectoryScan, setGgufDirectoryScan] =
    useState<GgufDirectoryScan | null>(null);
  const [ggufScanning, setGgufScanning] = useState(false);
  const [llamaDragOver, setLlamaDragOver] = useState(false);
  const [llamaFeedback, setLlamaFeedback] = useState<SettingsStatus>({
    kind: "idle",
    message: "",
  });
  const llamaFeedbackTimer = useRef<number | null>(null);
  const ggufScanRequest = useRef(0);
  const ggufProfileRequest = useRef(0);
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const configRef = useRef(config);
  configRef.current = config;

  const invalidateConnectionTest = useCallback(() => {
    connectionTestRequest.current += 1;
    connectionTestInFlight.current = false;
    setTestedDraft(null);
    setConnectionStatus({ kind: "idle", message: "" });
    setActiveHealth((current) => current === "working" ? "idle" : current);
  }, []);

  const testSignature = draftSignature({ ...config, apiKey: apiKey.trim() || null });
  const testApiKey = config.backend === "api" ? apiKey.trim() : "";
  const activeSignature = activeConfig
    ? draftSignature({ ...activeConfig, apiKey: null })
    : null;
  const connectionContext = useRef({ testSignature, testApiKey, activeSignature });

  useLayoutEffect(() => {
    const micaRequested =
      new URLSearchParams(window.location.search).get("mica") === "1";
    if (micaRequested) {
      document.documentElement.dataset.nativeMica = "true";
    }
    connectionViewMounted.current = true;
    return () => {
      if (micaRequested) {
        delete document.documentElement.dataset.nativeMica;
      }
      connectionViewMounted.current = false;
      connectionTestRequest.current += 1;
      connectionTestInFlight.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    connectionContext.current = { testSignature, testApiKey, activeSignature };
    // Also covers input changes from existing asynchronous model detection/save.
    // Compare a new key in memory: draftSignature deliberately contains no secret.
    invalidateConnectionTest();
  }, [testSignature, testApiKey, activeSignature, invalidateConnectionTest]);

  const flashLlamaFeedback = useCallback(
    (kind: ConnectionHealth, message: string, persist = false) => {
      if (llamaFeedbackTimer.current !== null) {
        window.clearTimeout(llamaFeedbackTimer.current);
        llamaFeedbackTimer.current = null;
      }
      setLlamaFeedback({ kind, message });
      if (message && !persist) {
        llamaFeedbackTimer.current = window.setTimeout(() => {
          setLlamaFeedback((current) =>
            current.message === message
              ? { kind: "idle", message: "" }
              : current,
          );
          llamaFeedbackTimer.current = null;
        }, 2600);
      }
    },
    [],
  );

  const hydrateLocalLlamaState = useCallback(
    async (llama: LocalLlamaConfig) => {
      try {
        const [server, runtime] = await Promise.all([
          detectLocalLlamaServer(llama.serverPath),
          getLlamaRuntimeStatus(),
        ]);
        setLlamaServer(server);
        setLlamaRuntime(runtime);
      } catch {
        // Non-fatal in preview/non-Windows environments.
      }
      if (llama.sourceKind === "directory" && llama.sourcePath.trim()) {
        const request = ++ggufScanRequest.current;
        setGgufScanning(true);
        try {
          const scan = await scanLocalGgufDirectory(llama.sourcePath);
          if (request !== ggufScanRequest.current) return;
          setGgufDirectoryScan(scan);
          setSingleGgufModel(null);
        } catch {
          if (request !== ggufScanRequest.current) return;
          setGgufDirectoryScan({
            directory: llama.sourcePath,
            models: [],
            ignoredAuxiliary: [],
          });
        } finally {
          if (request === ggufScanRequest.current) {
            setGgufScanning(false);
          }
        }
      } else if (llama.selectedModelPath.trim()) {
        const request = ++ggufScanRequest.current;
        setGgufDirectoryScan(null);
        try {
          const info = await inspectLocalGgufFile(llama.selectedModelPath);
          if (request !== ggufScanRequest.current) return;
          setSingleGgufModel(info);
        } catch {
          if (request !== ggufScanRequest.current) return;
          setSingleGgufModel(null);
        }
      } else {
        ggufScanRequest.current += 1;
        setSingleGgufModel(null);
        setGgufDirectoryScan(null);
      }
    },
    [
      detectLocalLlamaServer,
      getLlamaRuntimeStatus,
      inspectLocalGgufFile,
      scanLocalGgufDirectory,
    ],
  );

  const load = useCallback(async () => {
    invalidateConnectionTest();
    try {
      const next = await getModelConfig();
      const llama = next.localLlama ?? defaultLocalLlamaConfig();
      const normalized = { ...next, localLlama: llama };
      setConfig(normalized);
      setActiveConfig(normalized);
      if (!hasExplicitInitialSection && !userSelectedSection.current) {
        const activeConfigured =
          normalized.backend === "local"
            ? llama.selectedModelPath.trim().length > 0
            : normalized.api.model.trim().length > 0 && normalized.hasApiKey;
        setSection(activeConfigured ? "translation" : "model");
      }
      setActiveHealth("idle");
      setTestedDraft(null);
      setConnectionStatus({ kind: "idle", message: "" });
      setEditingApiKey(false);
      setLoaded(true);
      void hydrateLocalLlamaState(llama);
    } catch (error) {
      setStatus({ kind: "error", message: String(error) });
    }
  }, [
    getModelConfig,
    hasExplicitInitialSection,
    hydrateLocalLlamaState,
    invalidateConnectionTest,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let disposed = false;
    let stopListening: (() => void) | undefined;

    void onModelBackendChanged((payload) => {
      invalidateConnectionTest();
      setActiveConfig(payload);
      setConfig((current) => ({
        ...current,
        backend: payload.backend,
        mode: payload.mode,
        language: normalizeUiLanguage(payload.language ?? current.language),
        reasoningEnabled: payload.reasoningEnabled,
        localLlama: payload.localLlama ?? current.localLlama,
        localModels: payload.localModels,
        apiModels: payload.apiModels,
        hasApiKey: payload.hasApiKey,
        apiKeyHint: payload.apiKeyHint,
      }));
      setActiveHealth("idle");
      setTestedDraft(null);
      setStatus({ kind: "idle", message: "" });
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          stopListening = unlisten;
        }
      })
      .catch(() => {
        if (!disposed) {
          void load();
        }
      });

    return () => {
      disposed = true;
      stopListening?.();
    };
  }, [load, invalidateConnectionTest, onModelBackendChanged]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setApiKey("");
        setEditingApiKey(false);
        void hideSettingsWindow();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hideSettingsWindow]);

  useEffect(
    () => () => {
      if (saveFeedbackTimer.current !== null) {
        window.clearTimeout(saveFeedbackTimer.current);
      }
      if (statusFeedbackTimer.current !== null) {
        window.clearTimeout(statusFeedbackTimer.current);
      }
      if (llamaFeedbackTimer.current !== null) {
        window.clearTimeout(llamaFeedbackTimer.current);
      }
    },
    [],
  );

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];

    void onLlamaRuntimeStatus((snapshot) => {
      if (!disposed) {
        setLlamaRuntime(snapshot);
      }
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      })
      .catch(() => {});

    void onSettingsDragState((dragging) => {
      if (!disposed) {
        setLlamaDragOver(
          dragging &&
            sectionRef.current === "model" &&
            configRef.current.backend === "local",
        );
      }
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      })
      .catch(() => {});

    void onSettingsPathDropped((droppedPath) => {
      if (
        disposed ||
        readOnly ||
        sectionRef.current !== "model" ||
        configRef.current.backend !== "local"
      ) {
        return;
      }
      const currentLlama =
        configRef.current.localLlama ?? defaultLocalLlamaConfig();
      const lang = normalizeUiLanguage(configRef.current.language);
      const llamaCopy = uiCopy(lang).settings.llama;
      const request = ++ggufScanRequest.current;
      setGgufScanning(true);
      void resolveDroppedLocalPath(droppedPath)
        .then(async (resolved) => {
          if (disposed || request !== ggufScanRequest.current) return;
          if (resolved.kind === "file") {
            const nextLlama: LocalLlamaConfig = {
              ...currentLlama,
              sourceKind: "file",
              sourcePath: resolved.model.path,
              selectedModelPath: resolved.model.path,
            };
            const saved = await saveLocalLlamaConfig(nextLlama);
            if (disposed || request !== ggufScanRequest.current) return;
            setSingleGgufModel(resolved.model);
            setGgufDirectoryScan(null);
            setConfig(saved);
            setActiveConfig(saved);
            flashLlamaFeedback("success", llamaCopy.autoSaved);
          } else {
            const existing = resolved.scan.models.find(
              (m) =>
                normalizeLocalPathKey(m.path) ===
                normalizeLocalPathKey(currentLlama.selectedModelPath),
            );
            const chosen = existing ?? resolved.scan.models[0] ?? null;
            const nextLlama: LocalLlamaConfig = {
              ...currentLlama,
              sourceKind: "directory",
              sourcePath: resolved.scan.directory,
              selectedModelPath: chosen?.path ?? "",
            };
            const saved = await saveLocalLlamaConfig(nextLlama);
            if (disposed || request !== ggufScanRequest.current) return;
            setGgufDirectoryScan(resolved.scan);
            setSingleGgufModel(null);
            setConfig(saved);
            setActiveConfig(saved);
            flashLlamaFeedback(
              "success",
              llamaCopy.rescanned(resolved.scan.models.length),
            );
          }
        })
        .catch((error) => {
          if (!disposed && request === ggufScanRequest.current) {
            flashLlamaFeedback("error", String(error), true);
          }
        })
        .finally(() => {
          if (!disposed && request === ggufScanRequest.current) {
            setGgufScanning(false);
          }
        });
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      })
      .catch(() => {});

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [
    flashLlamaFeedback,
    onLlamaRuntimeStatus,
    onSettingsDragState,
    onSettingsPathDropped,
    readOnly,
    resolveDroppedLocalPath,
    saveLocalLlamaConfig,
  ]);

  const refreshApiKeyStatus = useCallback(async (baseUrl: string) => {
    const request = ++apiKeyStatusRequest.current;
    try {
      const next = await getModelApiKeyStatus(baseUrl);
      if (request !== apiKeyStatusRequest.current) {
        return;
      }
      setConfig((current) =>
        current.api.baseUrl.trim() === baseUrl.trim()
          ? {
              ...current,
              hasApiKey: next.hasApiKey,
              apiKeyHint: next.apiKeyHint,
            }
          : current,
      );
    } catch (error) {
      if (request !== apiKeyStatusRequest.current) {
        return;
      }
      setConfig((current) =>
        current.api.baseUrl.trim() === baseUrl.trim()
          ? { ...current, hasApiKey: false, apiKeyHint: null }
          : current,
      );
      setStatus({ kind: "error", message: String(error) });
    }
  }, []);

  const language = normalizeUiLanguage(config.language);
  const copy = uiCopy(language).settings;

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const setBackend = async (backend: ModelBackend) => {
    if (
      !loaded ||
      activeConfig === null ||
      backend === config.backend ||
      modelSaving ||
      modelSwitching ||
      translationSaving
    ) {
      return;
    }
    localModelDetectionRequest.current += 1;
    invalidateConnectionTest();
    const discardingUnsavedChanges = hasUnsavedProviderChanges(
      config,
      activeConfig,
      apiKey,
    );

    setModelSwitching(true);
    setStatus({ kind: "working", message: copy.switchingSource });
    try {
      const next = await activateModelBackend(backend);
      setActiveConfig(next);
      setConfig((current) => ({
        ...current,
        backend: next.backend,
        mode: next.mode,
        language: normalizeUiLanguage(next.language ?? current.language),
        reasoningEnabled: next.reasoningEnabled,
        local: next.local,
        localLlama: next.localLlama ?? current.localLlama,
        api: next.api,
        localModels: next.localModels,
        apiModels: next.apiModels,
        timeoutSeconds: next.timeoutSeconds,
        hasApiKey: next.hasApiKey,
        apiKeyHint: next.apiKeyHint,
      }));
      setActiveHealth("idle");
      setTestedDraft(null);
      setConnectionStatus({ kind: "idle", message: "" });
      setSaveConfirmed(false);
      const message = copy.switchedSource(backend, discardingUnsavedChanges);
      setStatus({ kind: "success", message });
      if (statusFeedbackTimer.current !== null) {
        window.clearTimeout(statusFeedbackTimer.current);
      }
      statusFeedbackTimer.current = window.setTimeout(() => {
        setStatus((current) =>
          current.message === message
            ? { kind: "idle", message: "" }
            : current,
        );
        statusFeedbackTimer.current = null;
      }, 1800);
    } catch (error) {
      setStatus({ kind: "error", message: String(error) });
    } finally {
      setModelSwitching(false);
    }
    setApiKey("");
    setEditingApiKey(false);
  };

  const saveTranslationPreferences = async (
    preferences: TranslationPreferences,
  ) => {
    if (
      !loaded ||
      activeConfig === null ||
      translationSaveInFlight.current ||
      modelSaving ||
      modelSwitching ||
      (config.mode === preferences.mode &&
        config.reasoningEnabled === preferences.reasoningEnabled)
    ) {
      return;
    }

    const previous: TranslationPreferences = {
      mode: config.mode,
      reasoningEnabled: config.reasoningEnabled,
    };
    translationSaveInFlight.current = true;
    setTranslationSaving(true);
    setConfig((current) =>
      applyTranslationPreferences(current, preferences),
    );
    invalidateConnectionTest();
    setStatus({ kind: "idle", message: "" });

    try {
      await saveTranslationPreferencesToBackend(
        preferences.mode,
        preferences.reasoningEnabled,
      );
      setActiveConfig((current) =>
        current ? applyTranslationPreferences(current, preferences) : current,
      );
      setTestedDraft(null);
      setStatus({ kind: "idle", message: "" });
    } catch (error) {
      setConfig((current) => applyTranslationPreferences(current, previous));
      setStatus({ kind: "error", message: String(error) });
    } finally {
      translationSaveInFlight.current = false;
      setTranslationSaving(false);
    }
  };

  const toggleLanguage = async () => {
    if (
      readOnly ||
      !loaded ||
      translationSaveInFlight.current ||
      modelSaving ||
      modelSwitching
    ) {
      return;
    }
    const previous = language;
    const next = nextUiLanguage(previous);
    translationSaveInFlight.current = true;
    setTranslationSaving(true);
    setConfig((current) => ({ ...current, language: next }));
    setStatus({ kind: "idle", message: "" });
    try {
      const saved = await setUiLanguage(next);
      setActiveConfig(saved);
      setConfig((current) => ({
        ...current,
        language: normalizeUiLanguage(saved.language ?? next),
      }));
    } catch (error) {
      setConfig((current) => ({ ...current, language: previous }));
      setStatus({ kind: "error", message: String(error) });
    } finally {
      translationSaveInFlight.current = false;
      setTranslationSaving(false);
    }
  };

  const setMode = (mode: TranslationMode) => {
    void saveTranslationPreferences({
      mode,
      reasoningEnabled: config.reasoningEnabled,
    });
  };

  const setEndpoint = (
    target: ModelBackend,
    field: "baseUrl" | "model",
    value: string,
  ) => {
    if (target === "local") {
      localModelDetectionRequest.current += 1;
    }
    const apiAddressChanged = target === "api" && field === "baseUrl";
    if (apiAddressChanged) {
      apiKeyStatusRequest.current += 1;
      setApiKey("");
      setEditingApiKey(false);
    }
    invalidateConnectionTest();
    setConfig((current) => ({
      ...current,
      ...(apiAddressChanged
        ? { hasApiKey: false, apiKeyHint: null }
        : undefined),
      [target]: {
        ...current[target],
        [field]: value,
      },
    }));
  };

  const setProviderPreset = (preset: ProviderPreset) => {
    const detectionRequest = ++localModelDetectionRequest.current;
    const next = applyProviderPreset(config, preset);
    const apiAddressChanged =
      next.backend === "api" &&
      next.api.baseUrl.trim() !== config.api.baseUrl.trim();
    setConfig({
      ...next,
      ...(apiAddressChanged
        ? { hasApiKey: false, apiKeyHint: null }
        : undefined),
    });
    if (apiAddressChanged) {
      setApiKey("");
      setEditingApiKey(false);
      void refreshApiKeyStatus(next.api.baseUrl);
    }
    invalidateConnectionTest();
    setSaveConfirmed(false);
    setStatus({ kind: "idle", message: "" });

    if (next.backend === "local" && preset !== "custom") {
      const localPreset = preset as LocalProviderPreset;
      void detectActiveLocalModel(localPreset, next.local.baseUrl).then(
        (model) => {
          if (!model || detectionRequest !== localModelDetectionRequest.current) {
            return;
          }
          setConfig((current) => {
            if (
              current.backend !== "local" ||
              current.local.baseUrl.trim() !== next.local.baseUrl.trim()
            ) {
              return current;
            }
            return {
              ...current,
              local: { ...current.local, model },
              localModels: { ...current.localModels, [localPreset]: model },
            };
          });
        },
        () => {},
      );
    }
  };

  const openProviderPortal = async (preset: ProviderPortalPreset) => {
    const provider = [...apiProviderPresets, ...localProviderPresets].find(
      (candidate) => candidate.id === preset,
    )!;
    const isApiProvider = apiProviderPresets.some(
      (candidate) => candidate.id === preset,
    );
    const displayName = presetDisplayLabel(provider.id, provider.label, language);
    const message = copy.openedPortal(displayName, isApiProvider);
    try {
      await openProviderApiPortal(preset);
      setStatus({ kind: "success", message });
      if (statusFeedbackTimer.current !== null) {
        window.clearTimeout(statusFeedbackTimer.current);
      }
      statusFeedbackTimer.current = window.setTimeout(() => {
        setStatus((current) =>
          current.message === message
            ? { kind: "idle", message: "" }
            : current,
        );
        statusFeedbackTimer.current = null;
      }, 1800);
    } catch (error) {
      setStatus({ kind: "error", message: String(error) });
    }
  };

  const buildInput = (): SaveModelConfigInput => ({
    backend: config.backend,
    mode: config.mode,
    language,
    reasoningEnabled: config.reasoningEnabled,
    local: config.local,
    localLlama: config.localLlama ?? defaultLocalLlamaConfig(),
    api: config.api,
    timeoutSeconds: config.timeoutSeconds,
    apiKey: apiKey.trim() || null,
  });

  const currentLlama = config.localLlama ?? defaultLocalLlamaConfig();

  const persistLocalLlama = useCallback(
    async (nextLlama: LocalLlamaConfig, successMessage?: string) => {
      invalidateConnectionTest();
      setConfig((current) => ({ ...current, localLlama: nextLlama }));
      try {
        const saved = await saveLocalLlamaConfig(nextLlama);
        setConfig(saved);
        setActiveConfig(saved);
        flashLlamaFeedback("success", successMessage ?? copy.llama.autoSaved);
        return saved;
      } catch (error) {
        flashLlamaFeedback("error", String(error), true);
        return null;
      }
    },
    [
      copy.llama.autoSaved,
      flashLlamaFeedback,
      invalidateConnectionTest,
      saveLocalLlamaConfig,
    ],
  );

  const handlePickLlamaServer = async () => {
    try {
      const picked = await pickLlamaServerFile();
      if (!picked) return;
      const nextLlama: LocalLlamaConfig = {
        ...currentLlama,
        serverPath: picked,
      };
      const server = await detectLocalLlamaServer(picked);
      setLlamaServer(server);
      await persistLocalLlama(nextLlama);
    } catch (error) {
      flashLlamaFeedback("error", String(error), true);
    }
  };

  const handlePickModelFile = async () => {
    try {
      const picked = await pickGgufModelFile();
      if (!picked) return;
      const request = ++ggufScanRequest.current;
      setGgufScanning(false);
      const info = await inspectLocalGgufFile(picked);
      if (request !== ggufScanRequest.current) return;
      const nextLlama: LocalLlamaConfig = {
        ...currentLlama,
        sourceKind: "file",
        sourcePath: info.path,
        selectedModelPath: info.path,
      };
      setSingleGgufModel(info);
      setGgufDirectoryScan(null);
      await persistLocalLlama(nextLlama);
    } catch (error) {
      flashLlamaFeedback("error", String(error), true);
    }
  };

  const handlePickModelDirectory = async () => {
    const previousLlama = currentLlama;
    const previousScan = ggufDirectoryScan;
    const previousSingle = singleGgufModel;
    try {
      const picked = await pickGgufModelDirectory();
      if (!picked) return;
      const request = ++ggufScanRequest.current;
      // Switch UI into scanning directory state immediately so there is zero freeze feel.
      setGgufScanning(true);
      setSingleGgufModel(null);
      setGgufDirectoryScan({
        directory: picked,
        models: [],
        ignoredAuxiliary: [],
      });
      setConfig((current) => ({
        ...current,
        localLlama: {
          ...(current.localLlama ?? defaultLocalLlamaConfig()),
          sourceKind: "directory",
          sourcePath: picked,
        },
      }));
      const scan = await scanLocalGgufDirectory(picked);
      if (request !== ggufScanRequest.current) return;
      setGgufDirectoryScan(scan);
      const existing = scan.models.find(
        (m) =>
          normalizeLocalPathKey(m.path) ===
          normalizeLocalPathKey(previousLlama.selectedModelPath),
      );
      const chosen = existing ?? scan.models[0] ?? null;
      const nextLlama: LocalLlamaConfig = {
        ...previousLlama,
        sourceKind: "directory",
        sourcePath: scan.directory,
        selectedModelPath: chosen?.path ?? "",
      };
      await persistLocalLlama(
        nextLlama,
        copy.llama.rescanned(scan.models.length),
      );
    } catch (error) {
      setConfig((current) => ({ ...current, localLlama: previousLlama }));
      setGgufDirectoryScan(previousScan);
      setSingleGgufModel(previousSingle);
      flashLlamaFeedback("error", String(error), true);
    } finally {
      setGgufScanning(false);
    }
  };

  const handleRescanDirectory = async () => {
    if (!currentLlama.sourcePath.trim() || ggufScanning) return;
    const request = ++ggufScanRequest.current;
    setGgufScanning(true);
    try {
      const scan = await scanLocalGgufDirectory(currentLlama.sourcePath);
      if (request !== ggufScanRequest.current) return;
      setGgufDirectoryScan(scan);
      const stillExists = scan.models.some(
        (m) =>
          normalizeLocalPathKey(m.path) ===
          normalizeLocalPathKey(currentLlama.selectedModelPath),
      );
      if (!stillExists && scan.models.length > 0) {
        await persistLocalLlama(
          { ...currentLlama, selectedModelPath: scan.models[0].path },
          copy.llama.rescanned(scan.models.length),
        );
      } else {
        flashLlamaFeedback("success", copy.llama.rescanned(scan.models.length));
      }
    } catch (error) {
      if (request === ggufScanRequest.current) {
        flashLlamaFeedback("error", String(error), true);
      }
    } finally {
      if (request === ggufScanRequest.current) {
        setGgufScanning(false);
      }
    }
  };

  const handleSelectScannedModel = (model: GgufModelInfo) => {
    if (
      normalizeLocalPathKey(model.path) ===
      normalizeLocalPathKey(currentLlama.selectedModelPath)
    ) {
      return;
    }
    void persistLocalLlama({
      ...currentLlama,
      sourceKind: "directory",
      selectedModelPath: model.path,
    });
  };

  const handleUpdateLlama = (patch: Partial<LocalLlamaConfig>) => {
    void persistLocalLlama({ ...currentLlama, ...patch });
  };

  const handleStartLocalLlama = async () => {
    invalidateConnectionTest();
    setLlamaFeedback({ kind: "idle", message: "" });
    try {
      const snapshot = await startLocalLlama();
      setLlamaRuntime(snapshot);
      flashLlamaFeedback("success", copy.llama.startedFeedback(snapshot.port));
    } catch (error) {
      try {
        const snapshot = await getLlamaRuntimeStatus();
        setLlamaRuntime(snapshot);
      } catch {
        // Keep inline feedback fallback if snapshot refresh fails.
      }
      flashLlamaFeedback("error", String(error), true);
    }
  };

  const handleStopLocalLlama = async () => {
    invalidateConnectionTest();
    try {
      const snapshot = await stopLocalLlama();
      setLlamaRuntime(snapshot);
      flashLlamaFeedback("idle", copy.llama.stoppedFeedback);
    } catch (error) {
      flashLlamaFeedback("error", String(error), true);
    }
  };

  const showSaveConfirmation = () => {
    if (saveFeedbackTimer.current !== null) {
      window.clearTimeout(saveFeedbackTimer.current);
    }
    setSaveConfirmed(true);
    saveFeedbackTimer.current = window.setTimeout(() => {
      setSaveConfirmed(false);
      saveFeedbackTimer.current = null;
    }, 1500);
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (
      section !== "model" ||
      !loaded ||
      modelSaving ||
      modelSwitching ||
      translationSaving ||
      !hasUnsavedProviderChanges(config, activeConfig, apiKey)
    ) {
      return;
    }

    const provider = config.backend;
    const input = buildInput();
    const signature = draftSignature(input);
    setModelSaving(true);
    setStatus({ kind: "idle", message: "" });
    try {
      const saved = await saveModelProviderConfig(input);
      setConfig((current) =>
        applySavedProviderConfig(current, saved, provider),
      );
      setActiveConfig(saved);
      if (provider === saved.backend) {
        setActiveHealth(
          testedDraft?.signature === signature ? testedDraft.health : "idle",
        );
      }
      if (provider === "api") {
        setApiKey("");
        setEditingApiKey(false);
      }
      showSaveConfirmation();
      setStatus({ kind: "idle", message: "" });
    } catch (error) {
      setStatus({ kind: "error", message: String(error) });
    } finally {
      setModelSaving(false);
    }
  };

  const handleTest = async () => {
    if (
      !loaded ||
      modelSaving ||
      modelSwitching ||
      translationSaving ||
      connectionTestInFlight.current
    ) {
      return;
    }
    const input = buildInput();
    const signature = draftSignature(input);
    const request = ++connectionTestRequest.current;
    connectionTestInFlight.current = true;
    const currentRequest = () =>
      connectionViewMounted.current &&
      request === connectionTestRequest.current &&
      signature === connectionContext.current.testSignature &&
      (input.backend !== "api" || (input.apiKey ?? "") === connectionContext.current.testApiKey);
    const testingActive =
      activeConfig !== null &&
      isEditingActiveConfiguration(config, activeConfig) &&
      !(config.backend === "api" && apiKey.trim());
    setStatus({ kind: "idle", message: "" });
    setConnectionStatus({ kind: "working", message: copy.connecting });
    if (testingActive) {
      setActiveHealth("working");
    }
    try {
      const result = await testModelConnection(input);
      if (!currentRequest()) return;
      const health = result.success ? "success" : "error";
      setTestedDraft({ signature, health });
      if (testingActive && activeSignature === connectionContext.current.activeSignature) {
        setActiveHealth(health);
      }
      setConnectionStatus({
        kind: health,
        message: connectionFeedbackMessage(result, language),
      });
    } catch (error) {
      if (!currentRequest()) return;
      setTestedDraft({ signature, health: "error" });
      if (testingActive && activeSignature === connectionContext.current.activeSignature) {
        setActiveHealth("error");
      }
      setConnectionStatus({
        kind: "error",
        message: connectionErrorMessage(error, language),
      });
    } finally {
      if (request === connectionTestRequest.current) {
        connectionTestInFlight.current = false;
      }
    }
  };

  const clearApiKey = async () => {
    invalidateConnectionTest();
    try {
      const baseUrl = config.api.baseUrl;
      const next = await clearModelApiKey(baseUrl);
      setConfig((current) => ({
        ...current,
        hasApiKey: next.hasApiKey,
        apiKeyHint: next.apiKeyHint,
      }));
      setActiveConfig((current) =>
        current?.api.baseUrl.trim() === baseUrl.trim()
          ? {
              ...current,
              hasApiKey: next.hasApiKey,
              apiKeyHint: next.apiKeyHint,
            }
          : current,
      );
      setActiveHealth("idle");
      setTestedDraft(null);
      setConnectionStatus({ kind: "idle", message: "" });
      setApiKey("");
      setEditingApiKey(false);
      setStatus({ kind: "success", message: copy.clearedApiKey });
    } catch (error) {
      setStatus({ kind: "error", message: String(error) });
    }
  };

  const close = () => {
    setApiKey("");
    setEditingApiKey(false);
    void hideSettingsWindow();
  };

  const minimize = () => {
    void minimizeSettingsWindow();
  };

  const startWindowDragging = (event: MouseEvent<HTMLElement>) => {
    if (
      event.button === 0 &&
      !(event.target as HTMLElement).closest("button")
    ) {
      void startSettingsDragging();
    }
  };

  const beginApiKeyEdit = () => {
    setApiKey("");
    setEditingApiKey(true);
  };

  const updateApiKey = (value: string) => {
    setApiKey(value);
    invalidateConnectionTest();
  };

  const finishApiKeyEdit = (event: FocusEvent<HTMLInputElement>) => {
    if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("[data-api-key-action]")) return;
    if (config.hasApiKey && !apiKey.trim()) {
      setEditingApiKey(false);
    }
  };

  const setTimeoutSeconds = (timeoutSeconds: number) => {
    setConfig((current) => ({ ...current, timeoutSeconds }));
    invalidateConnectionTest();
  };

  const providerPreset = providerPresetForConfig(config);
  const apiKeyLabel = apiKeyLabelForPreset(providerPreset, language);
  const scannedModels = ggufDirectoryScan?.models ?? [];
  const selectedLocalName = localModelDisplayName(
    currentLlama,
    singleGgufModel,
    scannedModels,
  );
  const llamaPending = isLlamaPendingRestart(
    llamaRuntime,
    llamaServer,
    currentLlama,
  );
  const llamaModelSwitched = isLlamaModelChanged(llamaRuntime, currentLlama);

  const resolvedHeaderHealth: ConnectionHealth =
    config.backend === "local"
      ? llamaRuntime.phase === "starting" || llamaPending
        ? "working"
        : llamaRuntime.phase === "running"
          ? "success"
          : llamaRuntime.phase === "error"
            ? "error"
            : activeHealth
      : activeHealth;

  const activeSummary = !activeConfig
    ? copy.modelLoading
    : config.backend === "local"
      ? !currentLlama.selectedModelPath.trim()
        ? copy.llama.statusUnconfigured
        : llamaRuntime.phase === "starting"
          ? copy.llama.statusStarting(
              llamaRuntime.activeModelName ?? selectedLocalName,
            )
          : llamaRuntime.phase === "error"
            ? copy.llama.statusError
            : llamaPending && llamaModelSwitched && llamaRuntime.activeModelName
              ? copy.llama.statusPending(
                  llamaRuntime.activeModelName,
                  selectedLocalName,
                )
              : llamaRuntime.phase === "running"
                ? copy.llama.statusRunning(
                    llamaRuntime.activeModelName ?? selectedLocalName,
                    llamaRuntime.accelerator || llamaServer?.accelerator || "",
                    llamaRuntime.port,
                  )
                : copy.llama.statusStopped(selectedLocalName)
      : activeModelSummary(activeConfig, language);
  const providerDirty = hasUnsavedProviderChanges(
    config,
    activeConfig,
    apiKey,
  );
  const effectiveReasoningConfig = activeConfig
    ? {
        ...activeConfig,
        mode: config.mode,
        reasoningEnabled: config.reasoningEnabled,
      }
    : config;
  const effectiveSelectedGgufPath =
    effectiveReasoningConfig.backend === "local"
      ? (effectiveReasoningConfig.localLlama?.selectedModelPath?.trim() ?? "")
      : "";

  useEffect(() => {
    if (!effectiveSelectedGgufPath) {
      ggufProfileRequest.current += 1;
      setSelectedGgufProfile(null);
      return;
    }
    if (
      singleGgufModel &&
      normalizeLocalPathKey(singleGgufModel.path) ===
        normalizeLocalPathKey(effectiveSelectedGgufPath) &&
      singleGgufModel.reasoningProfile !== undefined
    ) {
      ggufProfileRequest.current += 1;
      setSelectedGgufProfile(singleGgufModel.reasoningProfile ?? null);
      return;
    }
    const request = ++ggufProfileRequest.current;
    void inspectLocalGgufFile(effectiveSelectedGgufPath)
      .then((info) => {
        if (request === ggufProfileRequest.current) {
          setSelectedGgufProfile(info.reasoningProfile ?? null);
        }
      })
      .catch(() => {
        if (request === ggufProfileRequest.current) {
          setSelectedGgufProfile(null);
        }
      });
  }, [effectiveSelectedGgufPath, inspectLocalGgufFile, singleGgufModel]);

  const reasoningDescription = reasoningDescriptionForConfig(
    effectiveReasoningConfig,
    language,
    selectedGgufProfile,
  );

  const selectSection = useCallback((nextSection: SettingsSection) => {
    userSelectedSection.current = true;
    setSection(nextSection);
  }, []);

  return (
    <SettingsView
      windowChrome={windowChrome}
      readOnly={readOnly}
      notice={notice}
      translationExtras={translationExtras}
      language={language}
      section={section}
      config={config}
      activePreset={providerPreset}
      activeHealth={resolvedHeaderHealth}
      activeSummary={activeSummary}
      reasoningDescription={reasoningDescription}
      loaded={loaded}
      translationSaving={translationSaving}
      modelSaving={modelSaving}
      modelSwitching={modelSwitching}
      saveConfirmed={saveConfirmed}
      providerDirty={providerDirty}
      apiKeyLabel={apiKeyLabel}
      apiKey={apiKey}
      editingApiKey={editingApiKey}
      connectionStatus={connectionStatus}
      status={status}
      onSelectSection={selectSection}
      onWindowMouseDown={startWindowDragging}
      onMinimize={minimize}
      onClose={close}
      onSubmit={handleSave}
      onSelectMode={setMode}
      onToggleReasoning={() =>
        void saveTranslationPreferences({
          mode: config.mode,
          reasoningEnabled: !config.reasoningEnabled,
        })
      }
      onToggleLanguage={() => void toggleLanguage()}
      onSelectBackend={(backend) => void setBackend(backend)}
      onSelectProviderPreset={setProviderPreset}
      onOpenProviderPortal={(preset) => void openProviderPortal(preset)}
      onSetEndpoint={setEndpoint}
      onRefreshApiKeyStatus={(baseUrl) => void refreshApiKeyStatus(baseUrl)}
      onBeginApiKeyEdit={beginApiKeyEdit}
      onSetApiKey={updateApiKey}
      onFinishApiKeyEdit={finishApiKeyEdit}
      onSetTimeoutSeconds={setTimeoutSeconds}
      onTestConnection={() => void handleTest()}
      onClearApiKey={() => void clearApiKey()}
      nativeLocal={{
        busy: modelSaving || modelSwitching || translationSaving,
        llama: currentLlama,
        serverInfo: llamaServer,
        singleModel: singleGgufModel,
        directoryScan: ggufDirectoryScan,
        scanning: ggufScanning,
        dragOver: llamaDragOver,
        runtime: llamaRuntime,
        feedback: llamaFeedback,
        onPickServer: () => void handlePickLlamaServer(),
        onPickModelFile: () => void handlePickModelFile(),
        onPickModelDirectory: () => void handlePickModelDirectory(),
        onSelectScannedModel: handleSelectScannedModel,
        onRescanDirectory: () => void handleRescanDirectory(),
        onUpdateLlama: handleUpdateLlama,
        onStartModel: () => void handleStartLocalLlama(),
        onStopModel: () => void handleStopLocalLlama(),
      }}
    />
  );
}
