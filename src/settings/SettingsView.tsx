import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import type {
  ModelBackend,
  ModelConfigView,
  TranslationMode,
  UiLanguage,
} from "./modelSettings";
import { presetDisplayLabel, uiCopy } from "../shared/i18n";
import type {
  ConnectionHealth,
  ProviderPortalPreset,
  ProviderPreset,
} from "./settingsState";
import {
  apiProviderPresets,
  localProviderPresets,
  providerPresetForConfig,
} from "./settingsState";
import {
  NativeLocalPanel,
  type NativeLocalPanelProps,
} from "./NativeLocalPanel";
import translayWordmark from "../../assets/brand/folded-ribbon/wordmark.svg?no-inline";

export type SettingsSection = "translation" | "model";

export type SettingsStatus = {
  kind: ConnectionHealth;
  message: string;
};

export interface SettingsViewProps {
  windowChrome?: "custom" | "native";
  // Source tabs can still browse both forms; configuration mutations are disabled.
  readOnly?: boolean;
  notice?: ReactNode;
  translationExtras?: ReactNode;
  modelSourceDescription?: string;
  language?: UiLanguage;
  section: SettingsSection;
  config: ModelConfigView;
  activePreset?: ProviderPreset;
  activeHealth: ConnectionHealth;
  activeSummary: string;
  reasoningDescription: string;
  loaded: boolean;
  translationSaving: boolean;
  modelSaving: boolean;
  modelSwitching: boolean;
  saveConfirmed: boolean;
  providerDirty: boolean;
  apiKeyLabel: string;
  apiKey: string;
  editingApiKey: boolean;
  connectionStatus: SettingsStatus;
  status: SettingsStatus;
  onSelectSection: (section: SettingsSection) => void;
  onWindowMouseDown: (event: MouseEvent<HTMLElement>) => void;
  onMinimize: () => void;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
  onSelectMode: (mode: TranslationMode) => void;
  onToggleReasoning: () => void;
  onToggleLanguage?: () => void;
  onSelectBackend: (backend: ModelBackend) => void;
  onSelectProviderPreset: (preset: ProviderPreset) => void;
  onOpenProviderPortal: (preset: ProviderPortalPreset) => void;
  onSetEndpoint: (
    backend: ModelBackend,
    field: "baseUrl" | "model",
    value: string,
  ) => void;
  onRefreshApiKeyStatus: (baseUrl: string) => void;
  onBeginApiKeyEdit: () => void;
  onSetApiKey: (apiKey: string) => void;
  onFinishApiKeyEdit: (event: FocusEvent<HTMLInputElement>) => void;
  onSetTimeoutSeconds: (seconds: number) => void;
  onTestConnection: () => void;
  onClearApiKey: () => void;
  nativeLocal?: Omit<
    NativeLocalPanelProps,
    "language" | "readOnly" | "loaded" | "connectionStatus" | "onTestConnection"
  >;
}

function SaveStatusIcon({ saving }: { saving: boolean }) {
  return (
    <svg className="save-status-icon" viewBox="0 0 20 20" aria-hidden="true">
      {saving ? (
        <circle className="save-button-spinner" cx="10" cy="10" r="5.6" />
      ) : (
        <path d="m4.5 10.4 3.4 3.4 7.6-7.6" />
      )}
    </svg>
  );
}

function ConnectionIcon({ health }: { health: ConnectionHealth }) {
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

function ExternalPortalIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5" />
      <path d="M9.5 2.5h4v4" />
      <path d="M8 8 13.5 2.5" />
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

function ModeChoice({
  mode,
  label,
  description,
  active,
  disabled,
  onSelect,
}: {
  mode: TranslationMode;
  label: string;
  description: string;
  active: boolean;
  disabled: boolean;
  onSelect: (mode: TranslationMode) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button) return;
    const marker = button.querySelector<SVGSVGElement>(".choice-indicator")!;
    const wash = button.querySelector<HTMLElement>(".mode-choice-wash")!;
    const measure = () => {
      const card = button.getBoundingClientRect();
      const circle = marker.getBoundingClientRect();
      const style = getComputedStyle(button);
      const borderLeft = parseFloat(style.borderLeftWidth);
      const borderTop = parseFloat(style.borderTopWidth);
      const width =
        card.width - borderLeft - parseFloat(style.borderRightWidth);
      const height =
        card.height - borderTop - parseFloat(style.borderBottomWidth);
      const x = circle.left + circle.width / 2 - card.left - borderLeft;
      const y = circle.top + circle.height / 2 - card.top - borderTop;
      const distance = Math.hypot(
        Math.max(x, width - x),
        Math.max(y, height - y),
      );
      wash.style.setProperty("--mode-wash-x", `${x}px`);
      wash.style.setProperty("--mode-wash-y", `${y}px`);
      // The feathered edge ends at 86%; keep the rounded card fully covered.
      wash.style.setProperty(
        "--mode-wash-size",
        `${Math.ceil((distance + 4) / 0.86) * 2}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(button);
    return () => observer.disconnect();
  }, []);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`${mode === "conversational" ? "daily-mode" : "study-mode"} ${
        active ? "active" : ""
      }`}
      onClick={() => onSelect(mode)}
      disabled={disabled}
      aria-pressed={active}
    >
      <span className="mode-choice-wash" aria-hidden="true" />
      <span className="mode-choice-copy">
        <span className="mode-choice-heading">
          <svg
            className="choice-indicator"
            viewBox="0 0 14 14"
            aria-hidden="true"
            focusable="false"
          >
            <circle className="choice-ring" cx="7" cy="7" r="6.5" />
            <circle className="choice-dot" cx="7" cy="7" r="3" />
          </svg>
          <strong>{label}</strong>
        </span>
        <small>{description}</small>
      </span>
    </button>
  );
}

export function SettingsView({
  windowChrome = "custom",
  readOnly = false,
  notice,
  translationExtras,
  modelSourceDescription,
  language = "zh-CN",
  section,
  config,
  activePreset,
  activeHealth,
  activeSummary,
  reasoningDescription,
  loaded,
  translationSaving,
  modelSaving,
  modelSwitching,
  saveConfirmed,
  providerDirty,
  apiKeyLabel,
  apiKey,
  editingApiKey,
  connectionStatus,
  status,
  onSelectSection,
  onWindowMouseDown,
  onMinimize,
  onClose,
  onSubmit,
  onSelectMode,
  onToggleReasoning,
  onToggleLanguage,
  onSelectBackend,
  onSelectProviderPreset,
  onOpenProviderPortal,
  onSetEndpoint,
  onRefreshApiKeyStatus,
  onBeginApiKeyEdit,
  onSetApiKey,
  onFinishApiKeyEdit,
  onSetTimeoutSeconds,
  onTestConnection,
  onClearApiKey,
  nativeLocal,
}: SettingsViewProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const copy = uiCopy(language).settings;
  const endpoint = config[config.backend];
  const customChrome = windowChrome === "custom";
  const resolvedPreset = activePreset ?? providerPresetForConfig(config);
  const currentPresets =
    config.backend === "api" ? apiProviderPresets : localProviderPresets;
  const activePresetMeta =
    resolvedPreset === "custom"
      ? null
      : (currentPresets.find((preset) => preset.id === resolvedPreset) ?? null);
  const portalName =
    config.backend === "api" ? copy.portalApiName : copy.portalDocsName;

  return (
    <main className="settings-shell" data-lang={language}>
      <aside
        className="settings-sidebar"
        data-tauri-drag-region={customChrome || undefined}
        onMouseDown={customChrome ? onWindowMouseDown : undefined}
      >
        <div
          className="sidebar-brand"
          data-tauri-drag-region={customChrome || undefined}
        >
          <img
            className="brand-wordmark"
            src={translayWordmark}
            alt="Translay"
            data-tauri-drag-region={customChrome || undefined}
          />
        </div>
        <nav className="settings-nav" aria-label={copy.navAria}>
          <button
            type="button"
            className={`translation-nav ${
              section === "translation" ? "active" : ""
            }`}
            onClick={() => onSelectSection("translation")}
          >
            {copy.translation}
          </button>
          <button
            type="button"
            className={`model-nav ${section === "model" ? "active" : ""}`}
            onClick={() => onSelectSection("model")}
          >
            {copy.model}
          </button>
        </nav>
      </aside>

      <section className="settings-content">
        <header
          className="settings-header"
          data-tauri-drag-region={customChrome || undefined}
          onMouseDown={customChrome ? onWindowMouseDown : undefined}
        >
          <div
            className="settings-title"
            data-tauri-drag-region={customChrome || undefined}
          >
            <h1
              className={`settings-heading ${section}`}
              data-tauri-drag-region={customChrome || undefined}
            >
              {section === "translation" ? copy.translation : copy.model}
            </h1>
            {section === "translation" ? (
              <p data-tauri-drag-region={customChrome || undefined}>
                {copy.translationSubtitle}
              </p>
            ) : (
              <p
                className={`active-model-status ${activeHealth}`}
                data-tauri-drag-region={customChrome || undefined}
                aria-label={copy.activeUsing(activeSummary)}
              >
                <span className="connection-dot" aria-hidden="true" />
                <span data-tauri-drag-region={customChrome || undefined}>
                  {activeSummary}
                </span>
              </p>
            )}
          </div>
          {customChrome && (
            <div className="window-controls">
              <button
                className="icon-button"
                type="button"
                onClick={onMinimize}
                aria-label={copy.minimize}
                title={copy.minimize}
              >
                <span className="minimize-mark" aria-hidden="true" />
              </button>
              <button
                className="icon-button"
                type="button"
                onClick={onClose}
                aria-label={copy.close}
                title={copy.close}
              >
                <span className="close-mark" aria-hidden="true" />
              </button>
            </div>
          )}
        </header>

        {notice}
        <form className="settings-form" onSubmit={onSubmit}>
          <div className="settings-body">
            {section === "translation" ? (
              <div className="panel" aria-labelledby="translation-mode-label">
                <div className="panel-heading">
                  <div>
                    <h2 id="translation-mode-label">{copy.modeTitle}</h2>
                    <p>{copy.modeSubtitle}</p>
                  </div>
                </div>

                <div
                  className="style-options"
                  aria-label={copy.modeTitle}
                  aria-busy={translationSaving}
                >
                  <ModeChoice
                    mode="conversational"
                    label={copy.daily}
                    description={copy.dailyDesc}
                    active={config.mode === "conversational"}
                    disabled={readOnly || !loaded || translationSaving}
                    onSelect={onSelectMode}
                  />
                  <ModeChoice
                    mode="academic"
                    label={copy.study}
                    description={copy.studyDesc}
                    active={config.mode === "academic"}
                    disabled={readOnly || !loaded || translationSaving}
                    onSelect={onSelectMode}
                  />
                </div>

                <div className="setting-line reasoning-row">
                  <div>
                    <strong>{copy.reasoningTitle}</strong>
                    <small>
                      {reasoningDescription}
                      {copy.reasoningSuffix}
                    </small>
                  </div>
                  <button
                    className={`switch-button ${
                      config.reasoningEnabled ? "active" : ""
                    }`}
                    type="button"
                    role="switch"
                    aria-checked={config.reasoningEnabled}
                    aria-label={copy.reasoningTitle}
                    disabled={readOnly || !loaded || translationSaving}
                    onClick={onToggleReasoning}
                  >
                    <span />
                  </button>
                </div>

                {onToggleLanguage && (
                  <div className="language-inline-row">
                    <span className="language-inline-label">
                      {copy.languageLabel}
                      {copy.languageColon}
                    </span>
                    <button
                      className="language-toggle-button"
                      type="button"
                      disabled={readOnly || !loaded || translationSaving}
                      onClick={onToggleLanguage}
                      aria-label={copy.languageSwitchHint}
                      title={copy.languageSwitchHint}
                    >
                      {copy.languageValue}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="panel" aria-labelledby="model-source-label">
                <div className="model-toolbar">
                  <div>
                    <h2 id="model-source-label">
                      {config.backend === "local" && nativeLocal
                        ? copy.llama.toolbarTitle
                        : copy.modelSourceTitle}
                    </h2>
                    <p>
                      {config.backend === "local" && nativeLocal
                        ? copy.llama.toolbarDesc
                        : (modelSourceDescription ?? copy.modelSourceDesc)}
                    </p>
                  </div>
                  <div
                    className={`source-tabs ${config.backend} ${
                      modelSwitching ? "switching" : ""
                    }`}
                    aria-label={copy.sourceGroupAria(config.backend)}
                    aria-busy={modelSwitching}
                  >
                    <span className="source-tabs-thumb" aria-hidden="true" />
                    <button
                      type="button"
                      className={config.backend === "local" ? "active" : ""}
                      aria-pressed={config.backend === "local"}
                      aria-label={
                        config.backend === "local"
                          ? copy.sourceLocalActiveAria
                          : copy.sourceLocalSwitchAria
                      }
                      title={
                        providerDirty && config.backend !== "local"
                          ? copy.sourceUnsavedLocalTitle
                          : undefined
                      }
                      disabled={
                        !loaded ||
                        modelSaving ||
                        modelSwitching ||
                        translationSaving
                      }
                      onClick={() => onSelectBackend("local")}
                    >
                      {copy.sourceLocal}
                    </button>
                    <button
                      type="button"
                      className={config.backend === "api" ? "active" : ""}
                      aria-pressed={config.backend === "api"}
                      aria-label={
                        config.backend === "api"
                          ? copy.sourceApiActiveAria
                          : copy.sourceApiSwitchAria
                      }
                      title={
                        providerDirty && config.backend !== "api"
                          ? copy.sourceUnsavedApiTitle
                          : undefined
                      }
                      disabled={
                        !loaded ||
                        modelSaving ||
                        modelSwitching ||
                        translationSaving
                      }
                      onClick={() => onSelectBackend("api")}
                    >
                      {copy.sourceApi}
                    </button>
                  </div>
                </div>

                {config.backend === "local" && nativeLocal ? (
                  <NativeLocalPanel
                    {...nativeLocal}
                    language={language}
                    readOnly={readOnly}
                    loaded={loaded}
                    connectionStatus={connectionStatus}
                    onTestConnection={onTestConnection}
                  />
                ) : (
                  <>
                <div className="form-rows">
                  <div className="form-row provider-preset-row">
                    <span className="row-label">{copy.quickConfig}</span>
                    <div className="provider-preset-content">
                      <div
                        className="provider-preset-list"
                        aria-label={copy.quickConfigAria}
                      >
                        {currentPresets.map((preset) => {
                          const selected = resolvedPreset === preset.id;
                          const label = presetDisplayLabel(
                            preset.id,
                            preset.label,
                            language,
                          );
                          return (
                            <button
                              key={preset.id}
                              className={`provider-preset provider-${preset.id} ${
                                selected ? "active" : ""
                              }`}
                              type="button"
                              disabled={readOnly}
                              aria-pressed={selected}
                              onClick={() =>
                                onSelectProviderPreset(preset.id)
                              }
                              onContextMenu={(event) => {
                                event.preventDefault();
                                if (!readOnly) onOpenProviderPortal(preset.id);
                              }}
                              aria-label={copy.presetAria(label, portalName)}
                              title={copy.presetTitle(label, portalName)}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="form-row">
                    <label htmlFor="base-url">{copy.baseUrl}</label>
                    <div className="field-with-action">
                      <input
                        id="base-url"
                        disabled={readOnly}
                        value={endpoint.baseUrl}
                        onChange={(event) =>
                          onSetEndpoint(
                            config.backend,
                            "baseUrl",
                            event.target.value,
                          )
                        }
                        onBlur={(event) => {
                          if (config.backend === "api") {
                            onRefreshApiKeyStatus(event.currentTarget.value);
                          }
                        }}
                        placeholder="https://…/v1"
                        spellCheck={false}
                      />
                      {activePresetMeta && (
                        <button
                          className="portal-link-button"
                          type="button"
                          disabled={readOnly}
                          onClick={() =>
                            onOpenProviderPortal(activePresetMeta.id)
                          }
                          aria-label={copy.openPortal(
                            presetDisplayLabel(
                              activePresetMeta.id,
                              activePresetMeta.label,
                              language,
                            ),
                            portalName,
                          )}
                          title={copy.openPortal(
                            presetDisplayLabel(
                              activePresetMeta.id,
                              activePresetMeta.label,
                              language,
                            ),
                            portalName,
                          )}
                        >
                          <ExternalPortalIcon />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="form-row">
                    <label htmlFor="model-name">{copy.modelName}</label>
                    <input
                      id="model-name"
                      disabled={readOnly}
                      value={endpoint.model}
                      onChange={(event) =>
                        onSetEndpoint(
                          config.backend,
                          "model",
                          event.target.value,
                        )
                      }
                      placeholder={
                        config.backend === "local"
                          ? copy.modelPlaceholderLocal
                          : copy.modelPlaceholderApi
                      }
                      spellCheck={false}
                    />
                  </div>

                  {config.backend === "api" && (
                    <div className="form-row">
                      <span className="row-label">{apiKeyLabel}</span>
                      <div className="field-with-action">
                        {config.hasApiKey && !editingApiKey ? (
                          <button
                            className="credential-slot"
                            type="button"
                            disabled={readOnly}
                            aria-label={copy.credentialEditAria(
                              config.apiKeyHint ??
                                copy.savedKeyFallback(apiKeyLabel),
                            )}
                            onClick={onBeginApiKeyEdit}
                          >
                            <span className="credential-mask">
                              {config.apiKeyHint ?? "••••••••"}
                            </span>
                            <span className="credential-prompt">
                              {copy.credentialEditPrompt(apiKeyLabel)}
                            </span>
                          </button>
                        ) : (
                          <input
                            id="api-key"
                            disabled={readOnly}
                            type="password"
                            value={apiKey}
                            autoFocus={editingApiKey}
                            onChange={(event) =>
                              onSetApiKey(event.target.value)
                            }
                            onBlur={onFinishApiKeyEdit}
                            placeholder={
                              config.hasApiKey
                                ? copy.apiKeyPlaceholderNew(apiKeyLabel)
                                : copy.apiKeyPlaceholder(apiKeyLabel)
                            }
                            aria-label={apiKeyLabel}
                            autoComplete="off"
                          />
                        )}
                        {config.hasApiKey && (
                          <button
                            className="credential-clear-button"
                            type="button"
                            data-api-key-action
                            disabled={readOnly}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={onClearApiKey}
                            aria-label={copy.removeAria(apiKeyLabel)}
                            title={copy.removeTitle(apiKeyLabel)}
                          >
                            {copy.remove}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="form-row advanced-row">
                    <span className="row-label">{copy.timeout}</span>
                    <div className="advanced-control">
                      <button
                        className="advanced-toggle"
                        type="button"
                        aria-expanded={advancedOpen}
                        aria-controls="timeout-panel"
                        onClick={() => setAdvancedOpen((open) => !open)}
                      >
                        <span>{copy.seconds(config.timeoutSeconds)}</span>
                        <ChevronIcon open={advancedOpen} />
                      </button>
                      {advancedOpen && (
                        <div id="timeout-panel" className="number-control">
                          <label className="sr-only" htmlFor="timeout-seconds">
                            {copy.timeout}
                          </label>
                          <input
                            id="timeout-seconds"
                            disabled={readOnly}
                            type="number"
                            min={5}
                            max={180}
                            value={config.timeoutSeconds}
                            onChange={(event) =>
                              onSetTimeoutSeconds(Number(event.target.value))
                            }
                          />
                          <span>{copy.secondsUnit}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="provider-actions">
                  <span
                    id="connection-feedback"
                    className={`connection-feedback ${connectionStatus.kind}`}
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    title={connectionStatus.message}
                  >
                    {connectionStatus.message}
                  </span>
                  <button
                    className={`provider-test-button ${connectionStatus.kind}`}
                    type="button"
                    onClick={onTestConnection}
                    aria-busy={connectionStatus.kind === "working"}
                    aria-describedby={
                      connectionStatus.message
                        ? "connection-feedback"
                        : undefined
                    }
                    disabled={
                      readOnly ||
                      !loaded ||
                      connectionStatus.kind === "working" ||
                      modelSaving ||
                      modelSwitching ||
                      translationSaving
                    }
                    aria-label={
                      connectionStatus.kind === "working"
                        ? copy.testWorkingAria
                        : connectionStatus.kind === "idle"
                          ? copy.testIdleAria
                          : copy.testRetryAria
                    }
                    title={
                      connectionStatus.kind === "working"
                        ? copy.testWorkingAria
                        : connectionStatus.kind === "idle"
                          ? copy.testIdleAria
                          : copy.testRetryAria
                    }
                  >
                    <ConnectionIcon health={connectionStatus.kind} />
                    <span className="test-button-label">{copy.testLabel}</span>
                  </button>
                  <button
                    className={`provider-save-button ${
                      modelSaving
                        ? "saving"
                        : saveConfirmed
                          ? "confirmed"
                          : providerDirty
                            ? "dirty"
                            : "idle"
                    }`}
                    type="submit"
                    aria-busy={modelSaving}
                    disabled={
                      readOnly ||
                      !loaded ||
                      !providerDirty ||
                      modelSaving ||
                      modelSwitching ||
                      translationSaving
                    }
                    aria-label={
                      modelSaving
                        ? copy.saveWorkingAria
                        : saveConfirmed
                          ? copy.savedAria
                          : copy.saveAria
                    }
                  >
                    {(modelSaving || saveConfirmed) && (
                      <SaveStatusIcon saving={modelSaving} />
                    )}
                    <span className="save-button-label">
                      {modelSaving
                        ? copy.savingLabel
                        : saveConfirmed
                          ? copy.savedLabel
                          : copy.saveLabel}
                    </span>
                  </button>
                </div>
                  </>
                )}
              </div>
            )}
            {section === "translation" && translationExtras}
          </div>

          <footer
            className={`settings-footer ${
              status.kind === "idle" ? "empty" : ""
            }`}
          >
            <div className={`settings-status ${status.kind}`} role="status">
              <span title={status.message || undefined}>{status.message}</span>
            </div>
          </footer>
        </form>
      </section>
    </main>
  );
}
