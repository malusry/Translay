import { useEffect, useRef, useState } from "react";
import type {
  GgufDirectoryScan,
  GgufModelInfo,
  LlamaRuntimeSnapshot,
  LlamaServerInfo,
  LocalLlamaConfig,
  UiLanguage,
} from "./modelSettings";
import { uiCopy } from "../shared/i18n";
import {
  fileBasename,
  formatFileSize,
  isLlamaModelChanged,
  isLlamaPendingRestart,
  localModelDisplayName,
  normalizeLocalPathKey,
  resolveSelectedGgufModel,
  type ConnectionHealth,
} from "./settingsState";
import type { SettingsStatus } from "./SettingsView";

export interface NativeLocalPanelProps {
  language: UiLanguage;
  readOnly?: boolean;
  loaded: boolean;
  busy: boolean;
  llama: LocalLlamaConfig;
  serverInfo: LlamaServerInfo | null;
  singleModel: GgufModelInfo | null;
  directoryScan: GgufDirectoryScan | null;
  scanning: boolean;
  dragOver: boolean;
  runtime: LlamaRuntimeSnapshot;
  connectionStatus: SettingsStatus;
  feedback: SettingsStatus;
  onPickServer: () => void;
  onPickModelFile: () => void;
  onPickModelDirectory: () => void;
  onSelectScannedModel: (model: GgufModelInfo) => void;
  onRescanDirectory: () => void;
  onUpdateLlama: (patch: Partial<LocalLlamaConfig>) => void;
  onTestConnection: () => void;
  onStartModel: () => void;
  onStopModel: () => void;
}

function ChipIcon() {
  return (
    <svg
      className="llama-field-icon sage"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
      <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
    </svg>
  );
}

function LayersIcon() {
  return (
    <svg
      className="llama-field-icon brand"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d="M12 2 3 7l9 5 9-5-9-5Z" />
      <path d="m3 17 9 5 9-5" />
      <path d="m3 12 9 5 9-5" />
    </svg>
  );
}

function EngineBrowseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.58l1.3 1.34a2 2 0 0 0 1.4.58H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      <path d="M12 11v5M9.5 13.5 12 11l2.5 2.5" />
    </svg>
  );
}

function ModelFileIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 2.5H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5L14 2.5Z" />
      <path d="M14 2.5v5h5" />
      <path d="M9 13h6M9 16.5h4" />
    </svg>
  );
}

function ModelFolderIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 6.5a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.58l1.2 1.24a2 2 0 0 0 1.4.58H19a2 2 0 0 1 2 2v8.6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11Z" />
    </svg>
  );
}

function RescanIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`advanced-chevron ${open ? "open" : ""}`}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path d="m4.5 6.2 3.5 3.6 3.5-3.6" />
    </svg>
  );
}

function ConnectionTestIcon({ health }: { health: ConnectionHealth }) {
  return (
    <svg
      className="connection-status-icon"
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      {health === "working" ? (
        <circle className="connection-test-spinner" cx="10" cy="10" r="5.6" />
      ) : health === "success" ? (
        <>
          <circle cx="10" cy="10" r="6.2" />
          <path d="m6.8 10.2 2.1 2.1 4.5-4.6" />
        </>
      ) : health === "error" ? (
        <>
          <circle cx="10" cy="10" r="6.2" />
          <path d="M10 6.7v4.2" />
          <path d="M10 13.7h.01" />
        </>
      ) : (
        <>
          <path d="m8.1 12.8-1.2 1.3a3.1 3.1 0 0 1-4.4-4.4l2.4-2.4a3.1 3.1 0 0 1 4.4 0" />
          <path d="m11.9 7.2 1.2-1.3a3.1 3.1 0 0 1 4.4 4.4l-2.4 2.4a3.1 3.1 0 0 1-4.4 0" />
          <path d="m7.4 12.6 5.2-5.2" />
        </>
      )}
    </svg>
  );
}

export function NativeLocalPanel({
  language,
  readOnly = false,
  loaded,
  busy,
  llama,
  serverInfo,
  singleModel,
  directoryScan,
  scanning,
  dragOver,
  runtime,
  connectionStatus,
  feedback,
  onPickServer,
  onPickModelFile,
  onPickModelDirectory,
  onSelectScannedModel,
  onRescanDirectory,
  onUpdateLlama,
  onTestConnection,
  onStartModel,
  onStopModel,
}: NativeLocalPanelProps) {
  const settingsCopy = uiCopy(language).settings;
  const copy = settingsCopy.llama;
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [customLayersDraft, setCustomLayersDraft] = useState(
    llama.gpuLayers > 0 ? String(llama.gpuLayers) : "24",
  );
  const [extraArgsDraft, setExtraArgsDraft] = useState(llama.extraArgs);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setExtraArgsDraft(llama.extraArgs);
  }, [llama.extraArgs]);

  useEffect(() => {
    if (llama.gpuLayers > 0) {
      setCustomLayersDraft(String(llama.gpuLayers));
    }
  }, [llama.gpuLayers]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [dropdownOpen]);

  const scannedModels = directoryScan?.models ?? [];
  const selectedModel = resolveSelectedGgufModel(
    llama,
    singleModel,
    scannedModels,
  );
  const hasModel = llama.selectedModelPath.trim().length > 0;
  const serverFound = Boolean(serverInfo?.found && serverInfo.path);
  const pendingRestart = isLlamaPendingRestart(runtime, serverInfo, llama);
  const modelChanged = isLlamaModelChanged(runtime, llama);

  const serverFileName = serverInfo?.path
    ? fileBasename(serverInfo.path)
    : llama.serverPath.trim()
      ? fileBasename(llama.serverPath)
      : "llama-server.exe";
  const serverTitle =
    serverInfo?.path ?? (llama.serverPath.trim() || copy.engineMissing);

  const gpuMode: "all" | "cpu" | "custom" =
    llama.gpuLayers < 0 ? "all" : llama.gpuLayers === 0 ? "cpu" : "custom";

  const selectedName = localModelDisplayName(llama, singleModel, scannedModels);
  const runningName = runtime.activeModelName ?? "";

  const effectiveFeedback =
    connectionStatus.message.trim().length > 0 ? connectionStatus : feedback;

  const commitExtraArgs = () => {
    const trimmed = extraArgsDraft.trim();
    if (trimmed !== llama.extraArgs.trim()) {
      onUpdateLlama({ extraArgs: trimmed });
    }
  };

  const commitCustomLayers = () => {
    const parsed = Number.parseInt(customLayersDraft, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      onUpdateLlama({ gpuLayers: parsed });
    }
  };

  const canLaunch = !readOnly && loaded && !busy && serverFound && hasModel;

  return (
    <div className="llama-native-panel">
      <div className={`form-rows llama-form-rows ${dragOver ? "drag-over" : ""}`}>
        {/* Row 1: Engine */}
        <div className="form-row">
          <span className="row-label">{copy.engineLabel}</span>
          <div className="field-with-action">
            <div
              className={`llama-glass-field ${serverFound ? "" : "warning-field"}`}
              title={serverTitle}
            >
              <span className="llama-field-main">
                <ChipIcon />
                <span className="llama-field-title">{serverFileName}</span>
              </span>
              <span
                className={`llama-meta-tag ${serverFound ? "accent-sage" : "accent-error"}`}
              >
                {serverFound
                  ? copy.engineDetected(serverInfo?.accelerator ?? "")
                  : serverInfo?.source === "custom_missing"
                    ? copy.engineCustomMissing
                    : copy.engineMissing}
              </span>
            </div>
            <button
              type="button"
              className="llama-icon-action"
              disabled={readOnly || !loaded}
              onClick={onPickServer}
              aria-label={copy.pickEngineTip}
              title={copy.pickEngineTip}
              data-tip={copy.pickEngineTip}
            >
              <EngineBrowseIcon />
            </button>
          </div>
        </div>

        {/* Row 2: Unified File / Directory Model Picker */}
        <div className="form-row llama-model-row">
          <span className="row-label">{copy.modelLabel}</span>
          <div className="llama-model-column">
            <div className="field-with-action">
              <div className="llama-dropdown-anchor" ref={dropdownRef}>
                {llama.sourceKind === "directory" && llama.sourcePath.trim() ? (
                  <>
                    <button
                      type="button"
                      className={`llama-glass-field interactive ${
                        dropdownOpen ? "open" : ""
                      } ${!scanning && scannedModels.length === 0 ? "empty-field" : ""}`}
                      disabled={readOnly || scanning || scannedModels.length === 0}
                      aria-expanded={dropdownOpen}
                      aria-haspopup="listbox"
                      aria-busy={scanning}
                      title={
                        selectedModel?.path ??
                        llama.selectedModelPath ??
                        llama.sourcePath
                      }
                      onClick={() => setDropdownOpen((open) => !open)}
                    >
                      {scanning && scannedModels.length === 0 ? (
                        <span className="llama-scanning-inline">
                          <svg
                            className="llama-scan-spinner"
                            viewBox="0 0 20 20"
                            aria-hidden="true"
                          >
                            <circle
                              className="connection-test-spinner"
                              cx="10"
                              cy="10"
                              r="5.6"
                            />
                          </svg>
                          <span>{copy.scanningDir}</span>
                        </span>
                      ) : scannedModels.length === 0 ? (
                        <span className="llama-empty-text">
                          {copy.dirEmpty}
                        </span>
                      ) : (
                        <>
                          <span className="llama-field-main">
                            <LayersIcon />
                            <span className="llama-field-title">
                              {selectedName}
                            </span>
                          </span>
                          <span className="llama-field-meta">
                            {selectedModel?.quantization && (
                              <span className="llama-meta-tag">
                                {selectedModel.quantization}
                              </span>
                            )}
                            {selectedModel && selectedModel.sizeBytes > 0 && (
                              <span className="llama-meta-tag">
                                {formatFileSize(selectedModel.sizeBytes)}
                              </span>
                            )}
                            <ChevronIcon open={dropdownOpen} />
                          </span>
                        </>
                      )}
                    </button>

                    {dropdownOpen && scannedModels.length > 0 && (
                      <div className="llama-dropdown-menu" role="listbox">
                        <div className="llama-dropdown-list">
                          {scannedModels.map((model) => {
                            const selected =
                              normalizeLocalPathKey(model.path) ===
                              normalizeLocalPathKey(llama.selectedModelPath);
                            const activeInVram =
                              runtime.phase === "running" &&
                              runtime.activeModelPath !== null &&
                              normalizeLocalPathKey(runtime.activeModelPath) ===
                                normalizeLocalPathKey(model.path);
                            return (
                              <button
                                key={model.path}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                className={`llama-dropdown-item ${
                                  selected ? "selected" : ""
                                }`}
                                title={model.path}
                                onClick={() => {
                                  setDropdownOpen(false);
                                  onSelectScannedModel(model);
                                }}
                              >
                                <span className="llama-dropdown-name">
                                  <span
                                    className="llama-check-slot"
                                    aria-hidden="true"
                                  >
                                    {selected ? "✓" : ""}
                                  </span>
                                  <span className="llama-dropdown-title-stack">
                                    <span className="llama-dropdown-label">
                                      {model.displayName}
                                    </span>
                                    {model.relativeDir && (
                                      <span className="llama-dropdown-subdir">
                                        {model.relativeDir}
                                      </span>
                                    )}
                                  </span>
                                </span>
                                <span className="llama-dropdown-tags">
                                  {activeInVram && (
                                    <span className="llama-meta-tag accent-sage">
                                      <span className="llama-live-dot" />
                                      {copy.runningTag}
                                    </span>
                                  )}
                                  {model.shardCount > 1 && (
                                    <span className="llama-meta-tag">
                                      {copy.shardsTag(model.shardCount)}
                                    </span>
                                  )}
                                  {model.isReasoningHint && (
                                    <span className="llama-meta-tag accent-brand">
                                      {copy.reasoningTag}
                                    </span>
                                  )}
                                  {model.quantization && (
                                    <span className="llama-meta-tag">
                                      {model.quantization}
                                    </span>
                                  )}
                                  <span className="llama-size-text">
                                    {formatFileSize(model.sizeBytes)}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {directoryScan &&
                          directoryScan.ignoredAuxiliary.length > 0 && (
                            <div className="llama-dropdown-footer">
                              {copy.ignoredAux(
                                directoryScan.ignoredAuxiliary.length,
                                directoryScan.ignoredAuxiliary[0],
                              )}
                            </div>
                          )}
                      </div>
                    )}
                  </>
                ) : hasModel ? (
                  <div
                    className="llama-glass-field"
                    title={llama.selectedModelPath}
                  >
                    <span className="llama-field-main">
                      <LayersIcon />
                      <span className="llama-field-title">{selectedName}</span>
                    </span>
                    <span className="llama-field-meta">
                      {selectedModel?.quantization && (
                        <span className="llama-meta-tag">
                          {selectedModel.quantization}
                        </span>
                      )}
                      {selectedModel && selectedModel.sizeBytes > 0 && (
                        <span className="llama-meta-tag">
                          {formatFileSize(selectedModel.sizeBytes)}
                        </span>
                      )}
                      {selectedModel && selectedModel.shardCount > 1 && (
                        <span className="llama-meta-tag">
                          {copy.shardsTag(selectedModel.shardCount)}
                        </span>
                      )}
                    </span>
                  </div>
                ) : (
                  <div className="llama-glass-field empty-field">
                    <span className="llama-empty-text">{copy.modelEmpty}</span>
                  </div>
                )}
              </div>

              {/* Coupled Pure-Icon File / Folder Picker Pair */}
              <div
                className="llama-picker-pair"
                role="group"
                aria-label={copy.pickerGroupAria}
              >
                <button
                  type="button"
                  className={
                    llama.sourceKind === "file" ? "active-source" : ""
                  }
                  disabled={readOnly || !loaded}
                  onClick={() => {
                    setDropdownOpen(false);
                    onPickModelFile();
                  }}
                  aria-label={copy.pickFileTip}
                  title={copy.pickFileTip}
                  data-tip={copy.pickFileTip}
                >
                  <ModelFileIcon />
                </button>
                <span className="llama-pair-divider" aria-hidden="true" />
                <button
                  type="button"
                  className={
                    llama.sourceKind === "directory" ? "active-source" : ""
                  }
                  disabled={readOnly || !loaded}
                  onClick={() => {
                    setDropdownOpen(false);
                    onPickModelDirectory();
                  }}
                  aria-label={copy.pickDirTip}
                  title={copy.pickDirTip}
                  data-tip={copy.pickDirTip}
                >
                  <ModelFolderIcon />
                </button>
              </div>
            </div>

            {llama.sourceKind === "directory" && llama.sourcePath.trim() && (
              <div className="llama-dir-subbar">
                <span className="llama-dir-path" title={llama.sourcePath}>
                  <ModelFolderIcon />
                  <span className="llama-dir-text">
                    {llama.sourcePath} ·{" "}
                    {scanning
                      ? copy.scanningSummary
                      : copy.dirSummary(scannedModels.length)}
                  </span>
                </span>
                <button
                  type="button"
                  className={`llama-rescan-btn ${scanning ? "spinning" : ""}`}
                  disabled={readOnly || scanning}
                  onClick={onRescanDirectory}
                  aria-label={copy.rescanTip}
                  title={copy.rescanTip}
                >
                  <RescanIcon />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 3: Collapsible Advanced Settings */}
        <div className="form-row advanced-row llama-advanced-row">
          <span className="row-label">{copy.advancedLabel}</span>
          <div className="llama-advanced-column">
            <button
              className="advanced-toggle"
              type="button"
              aria-expanded={advancedOpen}
              aria-controls="llama-advanced-panel"
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              <span>
                {copy.advSummary(
                  llama.gpuLayers,
                  llama.ctxSize,
                  llama.idleUnloadMinutes,
                )}
              </span>
              <ChevronIcon open={advancedOpen} />
            </button>

            {advancedOpen && (
              <div id="llama-advanced-panel" className="llama-advanced-grid">
                <div className="llama-adv-subrow">
                  <span>{copy.gpuLabel}</span>
                  <div className="llama-gpu-control">
                    <div className="llama-mini-pills">
                      <button
                        type="button"
                        disabled={readOnly}
                        className={gpuMode === "all" ? "active" : ""}
                        onClick={() => onUpdateLlama({ gpuLayers: -1 })}
                      >
                        {copy.gpuAll}
                      </button>
                      <button
                        type="button"
                        disabled={readOnly}
                        className={gpuMode === "cpu" ? "active" : ""}
                        onClick={() => onUpdateLlama({ gpuLayers: 0 })}
                      >
                        {copy.gpuCpu}
                      </button>
                      <button
                        type="button"
                        disabled={readOnly}
                        className={gpuMode === "custom" ? "active" : ""}
                        onClick={() => {
                          const layers =
                            Number.parseInt(customLayersDraft, 10) || 24;
                          onUpdateLlama({ gpuLayers: Math.max(1, layers) });
                        }}
                      >
                        {copy.gpuCustom}
                      </button>
                    </div>
                    {gpuMode === "custom" && (
                      <span className="llama-layers-input-wrap">
                        <input
                          type="number"
                          className="llama-mini-input layers"
                          min={1}
                          max={256}
                          disabled={readOnly}
                          value={customLayersDraft}
                          onChange={(e) => setCustomLayersDraft(e.target.value)}
                          onBlur={commitCustomLayers}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitCustomLayers();
                            }
                          }}
                        />
                        <span className="llama-mini-unit">
                          {copy.gpuLayersUnit}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="llama-adv-subrow">
                  <label htmlFor="llama-ctx-select">{copy.ctxLabel}</label>
                  <select
                    id="llama-ctx-select"
                    className="llama-mini-select"
                    disabled={readOnly}
                    value={llama.ctxSize}
                    onChange={(e) =>
                      onUpdateLlama({ ctxSize: Number(e.target.value) })
                    }
                  >
                    <option value={2048}>2048</option>
                    <option value={4096}>{copy.ctxRecommended}</option>
                    <option value={8192}>8192</option>
                    <option value={16384}>16384</option>
                  </select>
                </div>

                <div className="llama-adv-subrow">
                  <label htmlFor="llama-idle-select">{copy.idleLabel}</label>
                  <select
                    id="llama-idle-select"
                    className="llama-mini-select"
                    disabled={readOnly}
                    value={llama.idleUnloadMinutes}
                    onChange={(e) =>
                      onUpdateLlama({
                        idleUnloadMinutes: Number(e.target.value),
                      })
                    }
                  >
                    <option value={0}>{copy.idleNever}</option>
                    <option value={5}>{copy.idleMinutes(5)}</option>
                    <option value={15}>{copy.idleMinutes(15)}</option>
                    <option value={30}>{copy.idleMinutes(30)}</option>
                  </select>
                </div>

                <div className="llama-adv-subrow">
                  <label htmlFor="llama-extra-args">{copy.argsLabel}</label>
                  <input
                    id="llama-extra-args"
                    className="llama-mini-input args"
                    disabled={readOnly}
                    value={extraArgsDraft}
                    placeholder={copy.argsPlaceholder}
                    spellCheck={false}
                    onChange={(e) => setExtraArgsDraft(e.target.value)}
                    onBlur={commitExtraArgs}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitExtraArgs();
                      }
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Contextual Error / Pending-Switch Strip */}
      {runtime.phase === "error" && runtime.errorMessage && (
        <div className="llama-notice-strip error" role="alert">
          <span className="llama-notice-text">{runtime.errorMessage}</span>
          {runtime.errorKind === "oom" && !readOnly && (
            <button
              type="button"
              className="llama-notice-chip"
              onClick={() => {
                setAdvancedOpen(true);
                if (llama.gpuLayers < 0) {
                  onUpdateLlama({ gpuLayers: 24 });
                } else {
                  onUpdateLlama({ gpuLayers: 0 });
                }
              }}
            >
              {llama.gpuLayers < 0 ? copy.oomActionHalf : copy.oomActionCpu}
            </button>
          )}
        </div>
      )}

      {pendingRestart && (
        <div className="llama-notice-strip pending" role="status">
          <span className="llama-notice-text">
            {modelChanged && runningName
              ? copy.pendingModelNotice(runningName, selectedName)
              : copy.pendingConfigNotice}
          </span>
        </div>
      )}

      {/* Action Style D Footer (Auto-Save + Test + Start / Stop / Restart) */}
      <div className="provider-actions">
        <span
          id="connection-feedback"
          className={`connection-feedback ${effectiveFeedback.kind}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          title={effectiveFeedback.message}
        >
          {effectiveFeedback.message}
        </span>
        <button
          className={`provider-test-button ${connectionStatus.kind}`}
          type="button"
          onClick={onTestConnection}
          aria-busy={connectionStatus.kind === "working"}
          disabled={
            !canLaunch ||
            runtime.phase === "starting" ||
            connectionStatus.kind === "working"
          }
          aria-label={
            connectionStatus.kind === "working"
              ? settingsCopy.testWorkingAria
              : settingsCopy.testIdleAria
          }
          title={
            connectionStatus.kind === "working"
              ? settingsCopy.testWorkingAria
              : settingsCopy.testIdleAria
          }
        >
          <ConnectionTestIcon health={connectionStatus.kind} />
          <span className="test-button-label">{settingsCopy.testLabel}</span>
        </button>

        {runtime.phase === "starting" ? (
          <button
            type="button"
            className="llama-lifecycle-button loading"
            disabled={readOnly}
            onClick={onStopModel}
            title={copy.cancelTitle}
          >
            <svg
              className="save-status-icon"
              viewBox="0 0 20 20"
              aria-hidden="true"
            >
              <circle className="save-button-spinner" cx="10" cy="10" r="5.6" />
            </svg>
            <span>{copy.loadingButton}</span>
          </button>
        ) : pendingRestart ? (
          <button
            type="button"
            className="llama-lifecycle-button restart"
            disabled={!canLaunch}
            onClick={onStartModel}
          >
            <svg
              className="llama-btn-icon"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
            <span>{copy.restartButton}</span>
          </button>
        ) : runtime.phase === "running" ? (
          <button
            type="button"
            className="llama-lifecycle-button stop"
            disabled={readOnly || busy}
            onClick={onStopModel}
          >
            <svg
              className="llama-btn-solid-icon"
              viewBox="0 0 12 12"
              aria-hidden="true"
            >
              <rect x="2" y="2" width="8" height="8" rx="1.6" />
            </svg>
            <span>{copy.stopButton}</span>
          </button>
        ) : (
          <button
            type="button"
            className="llama-lifecycle-button start"
            disabled={!canLaunch}
            onClick={onStartModel}
          >
            <svg
              className="llama-btn-solid-icon"
              viewBox="0 0 12 12"
              aria-hidden="true"
            >
              <path d="M2.5 1.8 10 6l-7.5 4.2V1.8Z" />
            </svg>
            <span>
              {runtime.phase === "error" ? copy.retryButton : copy.startButton}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
