import type { CapturePayload, TranslationMode, UiLanguage } from "../shared/types";
import { normalizeUiLanguage, uiCopy } from "../shared/i18n";

export const waitingPayload: CapturePayload = {
  requestId: 0,
  phase: "waiting",
  success: false,
  text: "",
  applicationName: "等待捕获",
  processId: 0,
  captureMethod: "UI Automation",
  elapsedMs: 0,
  selectionRect: null,
  errorCode: null,
  errorMessage: "在其他应用中选中文字，然后按 Ctrl+Shift+T",
  focusPreserved: true,
  clipboardRestored: null,
  warningCode: null,
  languageProfile: null,
  translationMode: null,
};

export function isStreamingTranslation(payload: CapturePayload): boolean {
  return payload.phase === "translating" && payload.text.trim().length > 0;
}

export function alternateTranslationMode(
  mode: TranslationMode | null,
): TranslationMode {
  return mode === "academic" ? "conversational" : "academic";
}

export function canSwitchTranslationMode(payload: CapturePayload): boolean {
  return (
    payload.requestId > 0 &&
    payload.translationMode !== null &&
    (payload.phase === "translated" || payload.phase === "translationFailed")
  );
}

export function applyPayload(
  current: CapturePayload,
  next: CapturePayload,
): CapturePayload {
  return shouldAcceptCapturePayload(current, next) ? next : current;
}

export function shouldAcceptCapturePayload(
  current: CapturePayload,
  next: CapturePayload,
): boolean {
  if (next.requestId !== current.requestId) return next.requestId > current.requestId;
  // A locally synthesized IPC error may recover when a real snapshot arrives.
  if (current.errorCode === "OVERLAY_IPC_FAILED") return true;
  const stage = (phase: CapturePayload["phase"]): number => {
    if (phase === "waiting") return 0;
    if (phase === "capturing") return 1;
    if (phase === "loadingModel") return 2;
    if (phase === "thinking" || phase === "translating") return 3;
    return 4;
  };
  const currentStage = stage(current.phase);
  const nextStage = stage(next.phase);
  if (nextStage < currentStage) return false;
  // Never let a late empty thinking/translating snapshot erase streamed preview text.
  if (
    current.phase === "translating" &&
    current.text.length > 0 &&
    (next.phase === "thinking" ||
      (next.phase === "translating" && next.text.length < current.text.length))
  ) {
    return false;
  }
  return true;
}

export function shouldBridgeLoadingToResult(
  current: CapturePayload,
  next: CapturePayload,
): boolean {
  if (isStreamingTranslation(current)) return false;
  const currentIsLoading =
    current.phase === "capturing" ||
    current.phase === "loadingModel" ||
    current.phase === "thinking" ||
    current.phase === "translating";
  const nextIsTerminal =
    next.phase === "translated" ||
    next.phase === "captureFailed" ||
    next.phase === "translationFailed";
  return (
    current.requestId > 0 &&
    current.requestId === next.requestId &&
    currentIsLoading &&
    nextIsTerminal
  );
}

export function shouldShowExplanationAction(payload: CapturePayload): boolean {
  return (
    payload.phase === "translated" &&
    payload.success &&
    payload.translationMode === "academic"
  );
}

export function conversationalToneNote(payload: CapturePayload): string | null {
  if (
    payload.phase !== "translated" ||
    !payload.success ||
    payload.translationMode !== "conversational"
  ) {
    return null;
  }
  const note = payload.toneNote?.trim();
  const maxLength = payload.uiLanguage === "en" ? 120 : 48;
  return note &&
    Array.from(note).length <= maxLength &&
    !/[\r\n]/.test(note) &&
    note !== payload.text.trim()
    ? note
    : null;
}

export function statusText(
  payload: CapturePayload,
  language?: UiLanguage,
): string {
  const copy = uiCopy(normalizeUiLanguage(language ?? payload.uiLanguage)).overlay;
  if (isSelectionHint(payload)) return copy.statusNotice;
  if (payload.phase === "capturing") return copy.statusReading;
  if (payload.phase === "loadingModel") return copy.statusLoadingModel;
  if (payload.phase === "thinking") return copy.statusThinking;
  if (payload.phase === "translating") return copy.statusTranslating;
  if (payload.phase === "translated") {
    return payload.translationMode === "academic"
      ? copy.statusStudy
      : copy.statusDaily;
  }
  if (payload.phase === "translationFailed") return copy.statusFailed;
  if (payload.errorCode === "OVERLAY_IPC_FAILED") return copy.statusDisconnected;
  return payload.requestId === 0 ? copy.statusWaiting : copy.statusUnread;
}

export function contentText(
  payload: CapturePayload,
  language?: UiLanguage,
): string {
  const copy = uiCopy(normalizeUiLanguage(language ?? payload.uiLanguage)).overlay;
  if (isSelectionHint(payload)) return copy.contentSelectText;
  if (payload.phase === "capturing") return copy.contentReading;
  if (payload.phase === "loadingModel") return copy.contentLoadingModel;
  if (payload.phase === "thinking") return copy.contentThinking;
  if (payload.phase === "translating") {
    return payload.text.trim().length > 0 ? payload.text : copy.contentGenerating;
  }
  if (payload.phase === "translated") return payload.text;
  return payload.errorMessage ?? copy.contentRetry;
}

export function isSelectionHint(payload: CapturePayload): boolean {
  return (
    payload.phase === "captureFailed" &&
    payload.errorCode === "NO_TEXT_SELECTED"
  );
}
