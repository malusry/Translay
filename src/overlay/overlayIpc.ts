import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  CapturePayload,
  ExplanationContent,
  TranslationMode,
} from "../shared/types";

const commands = {
  acknowledgeCapture: "ack_capture",
  beginOverlayDrag: "begin_overlay_drag",
  copyTranslation: "copy_translation",
  dismissOverlay: "dismiss_overlay",
  endOverlayDrag: "end_overlay_drag",
  explainTranslation: "explain_translation",
  cancelExplanation: "cancel_explanation",
  fitOverlayHeight: "fit_overlay_height",
  getLatestCapture: "get_latest_capture",
  overlayFrontendReady: "overlay_frontend_ready",
  retranslateWithMode: "retranslate_with_mode",
  retryCapture: "retry_capture",
  setOverlayHovered: "set_overlay_hovered",
  updateOverlayDrag: "update_overlay_drag",
} as const;

const events = {
  captureResult: "capture-result",
  dismissRequested: "overlay-dismiss-requested",
  explanationStream: "explanation-stream",
} as const;

export interface ExplanationStreamPayload {
  requestId: number;
  attemptId: number;
  content: ExplanationContent;
}

export function acknowledgeCapture(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.acknowledgeCapture, { requestId });
}

export function getLatestCapture(): Promise<CapturePayload | null> {
  return invoke<CapturePayload | null>(commands.getLatestCapture);
}

export function notifyOverlayFrontendReady(): Promise<void> {
  return invoke(commands.overlayFrontendReady);
}

export function setOverlayHovered(
  requestId: number,
  hovered: boolean,
): Promise<boolean> {
  return invoke<boolean>(commands.setOverlayHovered, { requestId, hovered });
}

export function dismissOverlay(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.dismissOverlay, { requestId });
}

export function retryCapture(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.retryCapture, { requestId });
}

export function retranslateWithMode(
  requestId: number,
  mode: TranslationMode,
): Promise<boolean> {
  return invoke<boolean>(commands.retranslateWithMode, { requestId, mode });
}

export function beginOverlayDrag(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.beginOverlayDrag, { requestId });
}

export function updateOverlayDrag(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.updateOverlayDrag, { requestId });
}

export function endOverlayDrag(requestId: number): Promise<boolean> {
  return invoke<boolean>(commands.endOverlayDrag, { requestId });
}

export function copyTranslation(text: string): Promise<void> {
  return invoke(commands.copyTranslation, { text });
}

export function explainTranslation(
  requestId: number,
  attemptId: number,
): Promise<ExplanationContent | null> {
  return invoke<ExplanationContent | null>(commands.explainTranslation, {
    requestId,
    attemptId,
  });
}

export function cancelExplanation(
  requestId: number,
  attemptId: number,
): Promise<boolean> {
  return invoke<boolean>(commands.cancelExplanation, { requestId, attemptId });
}

export function fitOverlayHeight(
  requestId: number,
  logicalHeight: number,
  preservePosition = false,
): Promise<boolean> {
  return invoke<boolean>(commands.fitOverlayHeight, {
    requestId,
    logicalHeight,
    preservePosition,
  });
}

export function onCaptureResult(
  handler: () => void,
): Promise<UnlistenFn> {
  return listen<CapturePayload>(events.captureResult, handler);
}

export function onOverlayDismissRequested(
  handler: (requestId: number) => void,
): Promise<UnlistenFn> {
  return listen<number>(events.dismissRequested, ({ payload }) => {
    handler(Number(payload));
  });
}

export function onExplanationStream(
  handler: (payload: ExplanationStreamPayload) => void,
): Promise<UnlistenFn> {
  return listen<ExplanationStreamPayload>(
    events.explanationStream,
    ({ payload }) => {
      handler(payload);
    },
  );
}
