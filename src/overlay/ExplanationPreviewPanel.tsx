import { useEffect, useState, type AnimationEventHandler } from "react";

import type { ExplanationLoadState } from "./explanationState";
import type { UiLanguage } from "../shared/types";
import { uiCopy } from "../shared/i18n";
import { MathText } from "./MathText";
import { CollapseIcon, CopyIcon, RetryIcon } from "./OverlayIcons";

export type ExplanationPanelPhase = "revealing" | "open" | "closing";

interface ExplanationPreviewPanelProps {
  phase: ExplanationPanelPhase;
  language?: UiLanguage;
  loadState: ExplanationLoadState;
  copied: boolean;
  copyFailed: boolean;
  onCopy: () => void;
  onRetry: () => void;
  onClose: () => void;
  onAnimationEnd: AnimationEventHandler<HTMLElement>;
}

export function ExplanationPreviewPanel({
  phase,
  language = "zh-CN",
  loadState,
  copied,
  copyFailed,
  onCopy,
  onRetry,
  onClose,
  onAnimationEnd,
}: ExplanationPreviewPanelProps) {
  const copy = uiCopy(language).explanation;
  const [waitingLonger, setWaitingLonger] = useState(false);
  useEffect(() => {
    setWaitingLonger(false);
    if (loadState.status !== "loading") return;
    const timer = window.setTimeout(() => setWaitingLonger(true), 8000);
    return () => window.clearTimeout(timer);
  }, [loadState]);

  const ready = loadState.status === "ready" && loadState.content !== null;
  const streaming = loadState.status === "streaming" && loadState.content !== null;
  const hasContent = (ready || streaming) && loadState.content !== null;

  return (
    <aside
      id="explanation-panel"
      className={`explanation-panel ${phase} ${streaming ? "streaming" : ""}`}
      aria-label={copy.ariaLabel}
      aria-busy={loadState.status === "loading" || streaming}
      onAnimationEnd={onAnimationEnd}
    >
      <header className="explanation-header">
        <span className="explanation-heading">
          <span
            className={`explanation-heading-dot ${streaming ? "streaming" : ""}`}
            aria-hidden="true"
          />
          {streaming ? copy.generating : copy.title}
        </span>
        <div className="explanation-tools">
          <button
            className={`overlay-icon-button copy-button ${
              copied ? "confirmed" : copyFailed ? "failed" : ""
            }`}
            type="button"
            disabled={!ready}
            onClick={onCopy}
            aria-label={
              copied ? copy.copied : copyFailed ? copy.copyFailed : copy.copyAria
            }
            title={
              copied
                ? copy.copied
                : copyFailed
                  ? copy.copyFailed
                  : copy.copyTitle
            }
          >
            <CopyIcon confirmed={copied} failed={copyFailed} />
          </button>
          <button
            className="overlay-icon-button close-button"
            type="button"
            onClick={onClose}
            aria-label={copy.closeAria}
            title={copy.closeTitle}
          >
            <CollapseIcon />
          </button>
        </div>
      </header>

      {loadState.status === "loading" && (
        <div className="explanation-content explanation-feedback" role="status">
          <span className="explanation-loading-dot" aria-hidden="true" />
          <span>{waitingLonger ? copy.loadingLonger : copy.loading}</span>
        </div>
      )}

      {loadState.status === "error" && (
        <div className="explanation-content explanation-feedback" role="alert">
          <p>{loadState.errorMessage ?? copy.fallbackError}</p>
          <button
            className="overlay-icon-button explanation-retry-button"
            type="button"
            onClick={onRetry}
            aria-label={copy.retryAria}
            title={copy.retryTitle}
          >
            <RetryIcon />
          </button>
        </div>
      )}

      {hasContent && loadState.content && (
        <div className="explanation-content">
          <section className="explanation-section">
            <p>
              <MathText text={loadState.content.coreExplanation} />
              {streaming && <span className="streaming-caret" aria-hidden="true" />}
            </p>
            {loadState.content.caveat && (
              <p className="explanation-caveat">
                <MathText text={loadState.content.caveat} />
              </p>
            )}
          </section>

          {loadState.content.keyConcepts.length > 0 && (
            <section className="explanation-section">
              <h3>{copy.keyConcepts}</h3>
              <dl className="explanation-terms">
                {loadState.content.keyConcepts.map((term, index) => (
                  <div key={`${index}-${term.term}`}>
                    <dt>
                      <span>
                        <MathText text={term.term} />
                      </span>
                      {term.translation && (
                        <small>
                          <MathText text={term.translation} />
                        </small>
                      )}
                    </dt>
                    <dd>
                      <MathText text={term.explanation} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      )}
    </aside>
  );
}
