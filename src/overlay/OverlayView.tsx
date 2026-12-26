import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observeOverlayInteraction } from "./overlayInteraction";
import { useSmoothStreamingText } from "./streamingPacer";
import type {
  AnimationEventHandler,
  CSSProperties,
  PointerEventHandler,
  RefObject,
} from "react";

import type { CapturePayload, UiLanguage } from "../shared/types";
import { uiCopy } from "../shared/i18n";
import {
  ExplanationPreviewPanel,
  type ExplanationPanelPhase,
} from "./ExplanationPreviewPanel";
import type { ExplanationLoadState } from "./explanationState";
import { TranslationText } from "./TranslationText";
import type { MotionPhase, RevealMode } from "./motionMachine";
import {
  alternateTranslationMode,
  canSwitchTranslationMode,
  contentText,
  conversationalToneNote,
  isSelectionHint,
  shouldShowExplanationAction,
  statusText,
} from "./overlayState";
import {
  CloseIcon,
  CopyIcon,
  ExplanationIcon,
  PinIcon,
  RetryIcon,
} from "./OverlayIcons";

interface OverlayViewProps {
  overlayRef: RefObject<HTMLElement | null>;
  payload: CapturePayload;
  language?: UiLanguage;
  activeMotionPhase: MotionPhase;
  revealMode?: RevealMode;
  motionStyle: CSSProperties;
  isCompact: boolean;
  isTranslated: boolean;
  isFailure: boolean;
  isLoading: boolean;
  isStreaming?: boolean;
  wasStreamed?: boolean;
  streamSettled?: boolean;
  surfaceHeightPinned?: boolean;
  surfaceSettling?: boolean;
  onStreamTypingComplete?: (requestId: number) => void;
  fastReveal?: boolean;
  pinned?: boolean;
  modeSwitching?: boolean;
  dragging?: boolean;
  copied: boolean;
  copyFailed: boolean;
  retryPending?: boolean;
  retainRetryLayout?: boolean;
  explanationPhase:
    | "closed"
    | "preparing"
    | ExplanationPanelPhase
    | "collapsing";
  explanationLoadState: ExplanationLoadState;
  explanationCopied: boolean;
  explanationCopyFailed: boolean;
  departingStatusText: string | null;
  onHoveredChange: (hovered: boolean) => void;
  onSurfaceAnimationEnd: AnimationEventHandler<HTMLDivElement>;
  onCopy: () => void;
  onTogglePin?: () => void;
  onSwitchMode?: () => void;
  onHeaderPointerDown?: PointerEventHandler<HTMLElement>;
  onHeaderPointerMove?: PointerEventHandler<HTMLElement>;
  onHeaderPointerUp?: PointerEventHandler<HTMLElement>;
  onToggleExplanation: () => void;
  onCloseExplanation: () => void;
  onCopyExplanation: () => void;
  onRetryExplanation: () => void;
  onExplanationAnimationEnd: AnimationEventHandler<HTMLElement>;
  onRetry: () => void;
  onDismiss: () => void;
}

export function OverlayView({
  overlayRef,
  payload,
  language = "zh-CN",
  activeMotionPhase,
  revealMode = "morph",
  motionStyle,
  isCompact,
  isTranslated,
  isFailure,
  isLoading,
  isStreaming = false,
  wasStreamed = false,
  streamSettled = false,
  surfaceHeightPinned = false,
  surfaceSettling = false,
  onStreamTypingComplete,
  fastReveal = false,
  pinned = false,
  modeSwitching = false,
  dragging = false,
  copied,
  copyFailed,
  retryPending = false,
  retainRetryLayout = false,
  explanationPhase,
  explanationLoadState,
  explanationCopied,
  explanationCopyFailed,
  departingStatusText,
  onHoveredChange,
  onSurfaceAnimationEnd,
  onCopy,
  onTogglePin,
  onSwitchMode,
  onHeaderPointerDown,
  onHeaderPointerMove,
  onHeaderPointerUp,
  onToggleExplanation,
  onCloseExplanation,
  onCopyExplanation,
  onRetryExplanation,
  onExplanationAnimationEnd,
  onRetry,
  onDismiss,
}: OverlayViewProps) {
  const selectionHint = isSelectionHint(payload);
  const showFailure = isFailure && !selectionHint;
  useEffect(() => {
    const element = overlayRef.current;
    if (!element) return;
    return observeOverlayInteraction(element, window, onHoveredChange);
  }, [payload.requestId, overlayRef, onHoveredChange]);

  const [slowRequestId, setSlowRequestId] = useState<number | null>(null);
  useEffect(() => {
    setSlowRequestId(null);
    if (payload.phase !== "translating" || isStreaming) return;
    const timer = window.setTimeout(
      () => setSlowRequestId(payload.requestId),
      8000,
    );
    return () => window.clearTimeout(timer);
  }, [payload.requestId, payload.phase, isStreaming]);
  const copy = uiCopy(language).overlay;
  const loadingLabel =
    payload.phase === "translating" &&
    !isStreaming &&
    slowRequestId === payload.requestId
      ? copy.statusStillTranslating
      : statusText(payload, language);

  const showExplanationAction = shouldShowExplanationAction(payload);
  const translationContent = contentText(payload, language);
  const { displayedText, isActivelyTyping } = useSmoothStreamingText({
    requestId: payload.requestId,
    text: translationContent,
    streaming: isStreaming,
    completed: payload.phase === "translated" && payload.success,
    academic: payload.translationMode === "academic",
  });
  const liveTyping = isStreaming || isActivelyTyping;
  const translationRef = useRef<HTMLElement | null>(null);
  const userScrolledUpRef = useRef(false);

  useEffect(() => {
    userScrolledUpRef.current = false;
  }, [payload.requestId]);

  useEffect(() => {
    if (
      wasStreamed &&
      payload.phase === "translated" &&
      payload.success &&
      !liveTyping
    ) {
      onStreamTypingComplete?.(payload.requestId);
    }
  }, [
    liveTyping,
    onStreamTypingComplete,
    payload.phase,
    payload.requestId,
    payload.success,
    wasStreamed,
  ]);

  // Gently follow newly streaming ink-tail text at the bottom unless the user scrolled up.
  useLayoutEffect(() => {
    if (!liveTyping) return;
    const el = translationRef.current;
    if (!el || userScrolledUpRef.current) return;
    if (el.scrollHeight > el.clientHeight + 2) {
      el.scrollTop = el.scrollHeight;
    }
  }, [displayedText, liveTyping]);

  const toneNote = conversationalToneNote(payload);
  const explanationExpanded = explanationPhase !== "closed";
  const explanationPanelPhase: ExplanationPanelPhase | null =
    explanationPhase === "revealing" ||
    explanationPhase === "open" ||
    explanationPhase === "closing"
      ? explanationPhase
      : null;

  const canSwitchMode =
    !retryPending &&
    !modeSwitching &&
    onSwitchMode !== undefined &&
    canSwitchTranslationMode(payload);
  const nextModeLabel =
    alternateTranslationMode(payload.translationMode) === "academic"
      ? copy.statusStudy
      : copy.statusDaily;
  const showContent = !isLoading || isStreaming;

  return (
    <main
      ref={overlayRef}
      key={payload.requestId}
      className={`overlay-stage motion-${activeMotionPhase} explanation-${explanationPhase} ${
        explanationExpanded ? "explanation-expanded" : ""
      }`}
      style={motionStyle}
      data-motion-state={activeMotionPhase}
      data-reveal-stage={activeMotionPhase}
      aria-live="polite"
    >
      <section
        className={`overlay ${payload.phase} motion-${activeMotionPhase} ${
          payload.translationMode === "academic" ? "mode-study" : "mode-daily"
        } ${isCompact ? "compact" : ""} ${isStreaming ? "streaming" : ""} ${
          pinned ? "pinned" : ""
        } ${showExplanationAction ? "has-explanation-action" : ""}`}
        data-lang={language}
        data-reveal-mode={revealMode}
        data-stream-settled={streamSettled || undefined}
        data-surface-height-pinned={surfaceHeightPinned || undefined}
        data-surface-settling={surfaceSettling || undefined}
        data-deferred-loading={
          (isLoading && !isStreaming && payload.elapsedMs >= 240) || undefined
        }
        data-fast-reveal={
          (fastReveal && activeMotionPhase === "settled") || undefined
        }
        data-retry-layout={retainRetryLayout || undefined}
        aria-label={copy.ariaLabel}
      >
        <div
          className="overlay-surface"
          aria-hidden="true"
          onAnimationEnd={onSurfaceAnimationEnd}
        />
        {departingStatusText !== null && (
          <div className="departing-loading-shell" aria-hidden="true">
            <div className="departing-loading">
              <span className="departing-dot" />
              {departingStatusText}
            </div>
          </div>
        )}
        <header
          className={`overlay-header ${dragging ? "dragging" : ""}`}
          data-draggable={payload.requestId > 0 || undefined}
          onPointerDown={onHeaderPointerDown}
          onPointerMove={onHeaderPointerMove}
          onPointerUp={onHeaderPointerUp}
          onPointerCancel={onHeaderPointerUp}
        >
          <div
            className="status"
            data-status={
              showFailure && !retryPending && !modeSwitching
                ? "failed"
                : isLoading || retryPending || modeSwitching
                  ? "loading"
                  : isTranslated
                    ? payload.translationMode === "academic"
                      ? "study"
                      : "daily"
                    : "neutral"
            }
          >
            {(payload.phase === "capturing" ||
              payload.phase === "loadingModel" ||
              payload.phase === "thinking" ||
              payload.phase === "translating" ||
              modeSwitching ||
              showFailure) && (
              <span className="progress-dot" aria-hidden="true" />
            )}
            {canSwitchMode && isTranslated ? (
              <button
                className="status-mode-button"
                type="button"
                onClick={onSwitchMode}
                aria-label={copy.switchModeAria(loadingLabel, nextModeLabel)}
                title={copy.switchModeTitle(nextModeLabel)}
              >
                <span>{loadingLabel}</span>
              </button>
            ) : (
              <span>
                {retryPending || modeSwitching
                  ? copy.statusTranslating
                  : loadingLabel}
              </span>
            )}
            {showFailure && (
              <button
                className="overlay-icon-button retry-button"
                type="button"
                disabled={retryPending}
                aria-hidden={retryPending || undefined}
                style={retryPending ? { visibility: "hidden" } : undefined}
                aria-busy={retryPending}
                onClick={onRetry}
                aria-label={copy.retryAria}
                title={copy.retryTitle}
              >
                <RetryIcon />
              </button>
            )}
          </div>
          <div className="tools">
            {showExplanationAction && (
              <button
                className={`overlay-icon-button explain-button ${
                  explanationExpanded ? "active" : ""
                }`}
                type="button"
                onClick={onToggleExplanation}
                aria-label={
                  explanationExpanded
                    ? copy.explainCloseAria
                    : copy.explainOpenAria
                }
                aria-expanded={explanationExpanded}
                aria-controls="explanation-panel"
                title={
                  explanationExpanded
                    ? copy.explainCloseAria
                    : copy.explainTitle
                }
              >
                <ExplanationIcon />
              </button>
            )}
            {isTranslated && onTogglePin && (
              <button
                className={`overlay-icon-button pin-button ${
                  pinned ? "active" : ""
                }`}
                type="button"
                onClick={onTogglePin}
                aria-pressed={pinned}
                aria-label={pinned ? copy.unpinAria : copy.pinAria}
                title={pinned ? copy.unpinTitle : copy.pinTitle}
              >
                <PinIcon pinned={pinned} />
              </button>
            )}
            {isTranslated && (
              <button
                className={`overlay-icon-button copy-button ${
                  copied ? "confirmed" : copyFailed ? "failed" : ""
                }`}
                type="button"
                onClick={onCopy}
                aria-label={
                  copied
                    ? copy.copiedAria
                    : copyFailed
                      ? copy.copyFailedAria
                      : copy.copyAria
                }
                title={
                  copied
                    ? copy.copiedAria
                    : copyFailed
                      ? copy.copyFailedAria
                      : copy.copyAria
                }
              >
                <CopyIcon confirmed={copied} failed={copyFailed} />
              </button>
            )}
            {payload.requestId > 0 && (
              <button
                className="overlay-icon-button close-button"
                type="button"
                onClick={onDismiss}
                aria-label={copy.closeAria}
                title={copy.closeTitle}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        </header>

        {showContent && (
          <section
            ref={translationRef}
            key={
              isStreaming || payload.phase === "translated"
                ? "result"
                : payload.phase
            }
            className={`translation ${
              payload.success || isStreaming ? "" : "empty"
            } ${liveTyping ? "streaming" : ""}`}
            aria-label={
              payload.success || isStreaming ? copy.ariaResult : copy.ariaNotice
            }
            dir="auto"
            onScroll={(event) => {
              if (!liveTyping) return;
              const el = event.currentTarget;
              const distanceFromBottom =
                el.scrollHeight - el.scrollTop - el.clientHeight;
              userScrolledUpRef.current = distanceFromBottom > 36;
            }}
          >
            {(payload.phase === "translated" && payload.success) ||
            isStreaming ? (
              <TranslationText
                text={displayedText}
                academic={payload.translationMode === "academic"}
                streaming={liveTyping || wasStreamed}
                inkTail={liveTyping}
                showStreamingOrb={liveTyping}
              />
            ) : (
              translationContent
            )}
          </section>
        )}

        {showContent && toneNote && !liveTyping && (
          <p className="tone-note" aria-label={copy.ariaToneNote}>
            {toneNote}
          </p>
        )}
      </section>

      {explanationPanelPhase && (
        <ExplanationPreviewPanel
          phase={explanationPanelPhase}
          language={language}
          loadState={explanationLoadState}
          copied={explanationCopied}
          copyFailed={explanationCopyFailed}
          onCopy={onCopyExplanation}
          onRetry={onRetryExplanation}
          onClose={onCloseExplanation}
          onAnimationEnd={onExplanationAnimationEnd}
        />
      )}
    </main>
  );
}
