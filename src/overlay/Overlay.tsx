import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { CapturePayload, UiLanguage } from "../shared/types";
import {
  getUiLanguage,
  normalizeUiLanguage,
  onUiLanguageChanged,
  uiCopy,
} from "../shared/i18n";
import {
  attachLifecycleSynchronization,
  startBoundedPolling,
  syncLatestCapture as synchronizeLatestCapture,
} from "./overlayDelivery";
import {
  alternateTranslationMode,
  applyPayload,
  canSwitchTranslationMode,
  conversationalToneNote,
  isStreamingTranslation,
  shouldBridgeLoadingToResult,
  shouldAcceptCapturePayload,
  shouldShowExplanationAction,
  statusText,
  waitingPayload,
} from "./overlayState";
import {
  DISMISS_SAFETY_TIMEOUT_MS,
  calculateMaterializeTiming,
  calculateRevealOrigin,
  LOADING_OVERLAY_HEIGHT,
  LOADING_OVERLAY_WIDTH,
  MATERIALIZE_SAFETY_PADDING_MS,
  readWindowGeometry,
  shouldAnimateLoadingResult,
  type WindowGeometry,
} from "./overlayMotion";
import {
  initialMotionState,
  reduceMotionState,
  type MotionState,
} from "./motionMachine";
import {
  applyExplanationFailure,
  applyExplanationResult,
  applyExplanationStream,
  beginExplanationLoad,
  developmentExplanationPreview,
  explanationErrorMessage,
  formatExplanationForCopy,
  idleExplanationLoadState,
  shouldStartExplanationLoad,
  type ExplanationLoadState,
} from "./explanationState";
import {
  acknowledgeCapture,
  beginOverlayDrag,
  copyTranslation as copyTranslationToClipboard,
  dismissOverlay,
  endOverlayDrag,
  explainTranslation,
  cancelExplanation,
  fitOverlayHeight,
  getLatestCapture,
  notifyOverlayFrontendReady,
  onCaptureResult,
  onExplanationStream,
  onOverlayDismissRequested,
  retranslateWithMode,
  retryCapture,
  setOverlayHovered,
  updateOverlayDrag,
} from "./overlayIpc";
import { developmentPreview } from "./overlayPreview";
import { OverlayView } from "./OverlayView";
import "./overlay.css";

const ENABLE_STAGED_REVEAL = true;
const EXPLANATION_PANEL_HEIGHT = 216;
const EXPLANATION_PANEL_MIN_HEIGHT = 92;
const EXPLANATION_PANEL_MAX_HEIGHT = 296;
const EXPLANATION_EXPANDED_MAX_TOTAL_HEIGHT = 584;
const EXPLANATION_PANEL_GAP = 6;
const EXPLANATION_REVEAL_SAFETY_TIMEOUT_MS = 520;
const EXPLANATION_RETURN_SAFETY_TIMEOUT_MS = 260;

type ExplanationPhase =
  | "closed"
  | "preparing"
  | "revealing"
  | "open"
  | "closing"
  | "collapsing";

type ExplanationState = {
  requestId: number | null;
  phase: ExplanationPhase;
};

const closedExplanationState: ExplanationState = {
  requestId: null,
  phase: "closed",
};

type MotionDebugFrame = {
  elapsedMs: number;
  stage: string;
  surfaceOpacity: string;
  surfaceTransform: string;
  surfaceWidth: string;
  surfaceHeight: string;
  surfaceClipPath: string;
  surfaceAnimation: string;
  contentOpacity: string;
  contentTransform: string;
  contentAnimation: string;
  controlsOpacity: string;
  controlsTransform: string;
  controlsAnimation: string;
};

type MotionDebugWindow = Window & {
  __translayMotionFrames?: MotionDebugFrame[];
};

export function Overlay() {
  const previewRef = useRef(developmentPreview());
  const [payload, setPayload] = useState(previewRef.current ?? waitingPayload);
  const [uiLanguage, setUiLanguage] = useState<UiLanguage>(() =>
    normalizeUiLanguage(previewRef.current?.uiLanguage),
  );
  const uiLanguageRef = useRef<UiLanguage>(uiLanguage);
  uiLanguageRef.current = uiLanguage;
  const [copiedRequestId, setCopiedRequestId] = useState<number | null>(null);
  const retryLayoutRequestRef = useRef<number | null>(null);
  const retryRequestRef = useRef<number | null>(null);
  const [retryRequestId, setRetryRequestId] = useState<number | null>(null);
  const modeSwitchRequestRef = useRef<number | null>(null);
  const modeSwitchCarryRef = useRef<{
    fromRequestId: number;
    wasPinned: boolean;
  } | null>(null);
  const [modeSwitchingRequestId, setModeSwitchingRequestId] = useState<
    number | null
  >(null);
  const [pinnedRequestId, setPinnedRequestId] = useState<number | null>(null);
  const pinnedRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragSessionRef = useRef<{
    requestId: number;
    pointerId: number;
    frame: number;
  } | null>(null);
  const [compactOverflowRequestId, setCompactOverflowRequestId] = useState<number | null>(null);
  const [fastRevealRequestId, setFastRevealRequestId] = useState<number | null>(
    null,
  );
  const [streamedRequestId, setStreamedRequestId] = useState<number | null>(
    null,
  );
  const [streamTypingDoneRequestId, setStreamTypingDoneRequestId] = useState<
    number | null
  >(null);
  const [surfaceSettle, setSurfaceSettle] = useState<{
    requestId: number;
    heightPx: number;
    animate: boolean;
  } | null>(null);
  const surfaceSettleRanRef = useRef<number | null>(null);
  const [copyFailedRequestId, setCopyFailedRequestId] = useState<number | null>(
    null,
  );
  const [explanationLoadState, setExplanationLoadState] =
    useState<ExplanationLoadState>(idleExplanationLoadState);
  const [explanationCopiedRequestId, setExplanationCopiedRequestId] = useState<
    number | null
  >(null);
  const [explanationCopyFailedRequestId, setExplanationCopyFailedRequestId] =
    useState<number | null>(null);
  const [explanationState, setExplanationState] = useState<ExplanationState>(
    closedExplanationState,
  );
  const [departingStatus, setDepartingStatus] = useState<{
    requestId: number;
    text: string;
  } | null>(null);
  const initialPreviewMotion: MotionState = previewRef.current
    ? {
        requestId: previewRef.current.requestId,
        phase:
          previewRef.current.phase === "capturing" ||
          previewRef.current.phase === "loadingModel" ||
          previewRef.current.phase === "thinking" ||
          previewRef.current.phase === "translating"
            ? "loading"
            : "settled",
        revealMode: "morph",
        loadingGeometry: null,
        dismissReason: null,
      }
    : initialMotionState;
  const [motionState, dispatchMotion] = useReducer(
    reduceMotionState,
    initialPreviewMotion,
  );
  const payloadRef = useRef(previewRef.current ?? waitingPayload);
  const explanationStateRef = useRef<ExplanationState>(closedExplanationState);
  const explanationLoadStateRef = useRef<ExplanationLoadState>(
    idleExplanationLoadState(),
  );
  const explanationLoadSequenceRef = useRef(0);
  const explanationBaseHeightRef = useRef<number | null>(null);
  const explanationSequenceRef = useRef(0);
  const explanationFirstFrameRef = useRef(0);
  const explanationSecondFrameRef = useRef(0);
  const explanationTimerRef = useRef<number | undefined>(undefined);
  const explanationCollapseRequestRef = useRef<number | null>(null);
  const motionStateRef = useRef(motionState);
  motionStateRef.current = motionState;
  const overlayRef = useRef<HTMLElement | null>(null);
  const interactingRef = useRef(false);
  const copyHoldRef = useRef<number | null>(null);
  const copyHoldTimerRef = useRef<number | undefined>(undefined);
  const copyAttemptRef = useRef(0);
  useEffect(() => {
    copyHoldRef.current = null;
    copyAttemptRef.current += 1;
    window.clearTimeout(copyHoldTimerRef.current);
    return () => {
      copyAttemptRef.current += 1;
      window.clearTimeout(copyHoldTimerRef.current);
    };
  }, [payload.requestId]);
  const loadingGeometryRef = useRef<{
    requestId: number;
    geometry: WindowGeometry;
  } | null>(null);
  const loadingStartedRef = useRef<{ requestId: number; at: number } | null>(null);
  const pendingRevealAcknowledgementRef = useRef<number | null>(null);
  const pollingRef = useRef<(() => void) | undefined>(undefined);
  const departingStatusTimerRef = useRef<number | undefined>(undefined);
  const deliveryErrorReportedRef = useRef(false);
  const dismissCompletionRequestRef = useRef<number | null>(null);

  const clearExplanationSchedule = useCallback(() => {
    window.cancelAnimationFrame(explanationFirstFrameRef.current);
    window.cancelAnimationFrame(explanationSecondFrameRef.current);
    window.clearTimeout(explanationTimerRef.current);
    explanationFirstFrameRef.current = 0;
    explanationSecondFrameRef.current = 0;
    explanationTimerRef.current = undefined;
  }, []);

  const commitExplanationState = useCallback((next: ExplanationState) => {
    explanationStateRef.current = next;
    setExplanationState(next);
  }, []);

  const commitExplanationLoadState = useCallback(
    (next: ExplanationLoadState) => {
      explanationLoadStateRef.current = next;
      setExplanationLoadState(next);
    },
    [],
  );

  const cancelPendingExplanation = useCallback(() => {
    const load = explanationLoadStateRef.current;
    if (
      (load.status !== "loading" && load.status !== "streaming") ||
      load.requestId === null
    ) {
      return;
    }
    const attemptId = explanationLoadSequenceRef.current;
    explanationLoadSequenceRef.current += 1;
    commitExplanationLoadState(idleExplanationLoadState());
    if (!previewRef.current) {
      void cancelExplanation(load.requestId, attemptId).catch((error) => {
        console.error("[Translay] cancel explanation failed", error);
      });
    }
  }, [commitExplanationLoadState]);

  useEffect(() => () => cancelPendingExplanation(), [cancelPendingExplanation]);

  const resetExplanationState = useCallback(() => {
    cancelPendingExplanation();
    explanationSequenceRef.current += 1;
    explanationLoadSequenceRef.current += 1;
    clearExplanationSchedule();
    explanationCollapseRequestRef.current = null;
    explanationBaseHeightRef.current = null;
    commitExplanationState(closedExplanationState);
    commitExplanationLoadState(idleExplanationLoadState());
    setExplanationCopiedRequestId(null);
    setExplanationCopyFailedRequestId(null);
  }, [
    cancelPendingExplanation,
    clearExplanationSchedule,
    commitExplanationLoadState,
    commitExplanationState,
  ]);

  const releaseExplanationPin = useCallback((requestId: number) => {
    if (previewRef.current) return;
    const hovered =
      pinnedRef.current === requestId ||
      copyHoldRef.current === requestId ||
      interactingRef.current ||
      (overlayRef.current?.matches(":hover") ?? false);
    void setOverlayHovered(requestId, hovered);
  }, []);

  const reportDeliveryError = useCallback(
    (stage: string, error: unknown) => {
      console.error(`[Translay] overlay IPC failed during ${stage}`, error);
      // A delivery/acknowledgement failure is not a translation result. Keep
      // the last accepted request, including when an older IPC finishes late.
      // Only an overlay that has never received a request needs this fallback.
      if (payloadRef.current.requestId > 0) return;
      if (deliveryErrorReportedRef.current) return;
      deliveryErrorReportedRef.current = true;
      const failurePayload: CapturePayload = {
        ...waitingPayload,
        uiLanguage: uiLanguageRef.current,
        errorCode: "OVERLAY_IPC_FAILED",
        errorMessage: uiCopy(uiLanguageRef.current).overlay.ipcFailed,
      };
      payloadRef.current = failurePayload;
      setPayload(failurePayload);
    },
    [],
  );

  const applyLatestPayload = useCallback((next: CapturePayload): boolean => {
    if (!shouldAcceptCapturePayload(payloadRef.current, next)) return false;
    const current = payloadRef.current;
    if (next.requestId > current.requestId) {
      resetExplanationState();
    }
    if (
      next.requestId === current.requestId &&
      motionStateRef.current.phase === "dismissing" &&
      motionStateRef.current.dismissReason === "manual"
    ) {
      return true;
    }
    if (next.requestId > current.requestId) {
      const carry = modeSwitchCarryRef.current;
      const fromModeSwitch = carry?.fromRequestId === current.requestId;
      modeSwitchCarryRef.current = null;
      const fromRetry =
        current.phase === "translationFailed" &&
        retryRequestRef.current === current.requestId;
      retryLayoutRequestRef.current =
        (fromRetry || fromModeSwitch) &&
        (next.phase === "translating" ||
          next.phase === "thinking" ||
          next.phase === "loadingModel")
          ? next.requestId
          : null;
      if (fromModeSwitch && carry?.wasPinned) {
        pinnedRef.current = next.requestId;
        setPinnedRequestId(next.requestId);
        if (!previewRef.current) {
          void setOverlayHovered(next.requestId, true);
        }
      } else if (pinnedRef.current !== null && pinnedRef.current !== next.requestId) {
        pinnedRef.current = null;
        setPinnedRequestId(null);
      }
    }
    if (isStreamingTranslation(next)) {
      const firstStreamFrame =
        next.requestId !== current.requestId || !isStreamingTranslation(current);
      setStreamedRequestId(next.requestId);
      setStreamTypingDoneRequestId((done) =>
        done === next.requestId ? null : done,
      );
      if (firstStreamFrame) {
        const canMorphFromPill =
          ENABLE_STAGED_REVEAL &&
          current.requestId === next.requestId &&
          (current.phase === "translating" ||
            current.phase === "thinking" ||
            current.phase === "loadingModel");
        window.clearTimeout(departingStatusTimerRef.current);
        if (canMorphFromPill) {
          const loadingGeometry =
            loadingGeometryRef.current?.requestId === next.requestId
              ? loadingGeometryRef.current.geometry
              : null;
          setFastRevealRequestId(null);
          pendingRevealAcknowledgementRef.current = null;
          dispatchMotion({
            type: "prepare",
            requestId: next.requestId,
            loadingGeometry,
          });
          const bridge = {
            requestId: current.requestId,
            text: statusText(current, uiLanguageRef.current),
          };
          setDepartingStatus(bridge);
          departingStatusTimerRef.current = window.setTimeout(() => {
            setDepartingStatus((visible) =>
              visible?.requestId === bridge.requestId ? null : visible,
            );
          }, 320);
        } else {
          setDepartingStatus(null);
          pendingRevealAcknowledgementRef.current = null;
          setFastRevealRequestId(next.requestId);
          dispatchMotion({
            type: "settle-immediately",
            requestId: next.requestId,
          });
        }
      } else {
        // Keep an in-flight pill->streaming morph uninterrupted while tokens arrive.
        const phase = motionStateRef.current.phase;
        if (phase !== "preparing" && phase !== "revealing") {
          dispatchMotion({
            type: "settle-immediately",
            requestId: next.requestId,
          });
        }
      }
    } else if (shouldBridgeLoadingToResult(current, next)) {
      const loadingGeometry =
        loadingGeometryRef.current?.requestId === next.requestId
          ? loadingGeometryRef.current.geometry
          : null;
      const pillAlreadyVisible =
        current.phase === "loadingModel" ||
        current.phase === "thinking" ||
        current.elapsedMs >= 240;
      const morphFromPill =
        ENABLE_STAGED_REVEAL &&
        (pillAlreadyVisible ||
          shouldAnimateLoadingResult(
            loadingStartedRef.current?.requestId === next.requestId
              ? performance.now() - loadingStartedRef.current.at
              : 0,
          ));
      setFastRevealRequestId(null);
      if (ENABLE_STAGED_REVEAL) {
        dispatchMotion(
          morphFromPill
            ? {
                type: "prepare",
                requestId: next.requestId,
                loadingGeometry,
              }
            : {
                type: "prepare-unfurl",
                requestId: next.requestId,
              },
        );
        pendingRevealAcknowledgementRef.current = next.requestId;
      } else {
        dispatchMotion({ type: "settle-immediately", requestId: next.requestId });
        pendingRevealAcknowledgementRef.current = null;
      }
      window.clearTimeout(departingStatusTimerRef.current);
      const bridge = {
        requestId: current.requestId,
        text: statusText(current, uiLanguageRef.current),
      };
      setDepartingStatus(morphFromPill ? bridge : null);
      departingStatusTimerRef.current = window.setTimeout(() => {
        setDepartingStatus((visible) =>
          visible?.requestId === bridge.requestId ? null : visible,
        );
      }, 320);
    } else if (next.requestId > current.requestId) {
      window.clearTimeout(departingStatusTimerRef.current);
      setDepartingStatus(null);
      const nextIsLoading =
        next.phase === "capturing" ||
        next.phase === "loadingModel" ||
        next.phase === "thinking" ||
        next.phase === "translating";
      setFastRevealRequestId(null);
      if (nextIsLoading) {
        pendingRevealAcknowledgementRef.current = null;
        dispatchMotion({ type: "loading", requestId: next.requestId });
      } else if (ENABLE_STAGED_REVEAL) {
        // Direct / fast / cached results always stage 2 transparent frames +
        // exact height fit before playing the 0.5x Paper Unfurl from frame 0.
        pendingRevealAcknowledgementRef.current = next.requestId;
        dispatchMotion({ type: "prepare-unfurl", requestId: next.requestId });
      } else {
        pendingRevealAcknowledgementRef.current = null;
        dispatchMotion({ type: "settle-immediately", requestId: next.requestId });
      }
    }
    payloadRef.current = applyPayload(current, next);
    if (payloadRef.current.uiLanguage) {
      const nextLang = normalizeUiLanguage(payloadRef.current.uiLanguage);
      uiLanguageRef.current = nextLang;
      setUiLanguage(nextLang);
    }
    setPayload(payloadRef.current);
    setCopiedRequestId((current) =>
      current === payloadRef.current.requestId ? current : null,
    );
    setCopyFailedRequestId((current) =>
      current === payloadRef.current.requestId ? current : null,
    );
    return true;
  }, [resetExplanationState]);

  useEffect(() => {
    const motionPreview = new URLSearchParams(window.location.search).get(
      "preview",
    );
    if (
      !import.meta.env.DEV ||
      (motionPreview !== "motion" && motionPreview !== "motion-compact")
    ) {
      return;
    }

    const debugWindow = window as MotionDebugWindow;
    const frames: MotionDebugFrame[] = [];
    debugWindow.__translayMotionFrames = frames;
    document.documentElement.dataset.translayMotionFrames = "[]";
    let frameTimer: number | undefined;
    let stopTimer: number | undefined;

    const transitionTimer = window.setTimeout(() => {
      const startedAt = performance.now();
      const recordFrame = () => {
        const root = overlayRef.current;
        const surface = root?.querySelector<HTMLElement>(".overlay-surface");
        const content = root?.querySelector<HTMLElement>(".translation");
        const controls = root?.querySelector<HTMLElement>(".tools");
        if (root && surface && content && controls) {
          const surfaceStyle = window.getComputedStyle(surface);
          const contentStyle = window.getComputedStyle(content);
          const controlsStyle = window.getComputedStyle(controls);
          frames.push({
            elapsedMs: Math.round(performance.now() - startedAt),
            stage: root.dataset.revealStage ?? "",
            surfaceOpacity: surfaceStyle.opacity,
            surfaceTransform: surfaceStyle.transform,
            surfaceWidth: surfaceStyle.width,
            surfaceHeight: surfaceStyle.height,
            surfaceClipPath: surfaceStyle.clipPath,
            surfaceAnimation: surfaceStyle.animationName,
            contentOpacity: contentStyle.opacity,
            contentTransform: contentStyle.transform,
            contentAnimation: contentStyle.animationName,
            controlsOpacity: controlsStyle.opacity,
            controlsTransform: controlsStyle.transform,
            controlsAnimation: controlsStyle.animationName,
          });
          document.documentElement.dataset.translayMotionFrames =
            JSON.stringify(frames);
        }
      };

      applyLatestPayload({
        ...waitingPayload,
        requestId: 42,
        phase: "translated",
        success: true,
        text:
          motionPreview === "motion-compact"
            ? "简短译文"
            : "翻译应当像系统原本就具备的能力一样自然存在，不打断阅读，也不要求用户切换窗口。真正好的动效会让译文从原位安静地成形。",
        errorMessage: null,
        applicationName: "Microsoft Edge",
        captureMethod: "UI Automation",
        translationMode: "conversational",
      });
      frameTimer = window.setInterval(recordFrame, 16);
      stopTimer = window.setTimeout(() => {
        window.clearInterval(frameTimer);
        recordFrame();
      }, 1_350);
    }, 900);

    return () => {
      window.clearTimeout(transitionTimer);
      window.clearInterval(frameTimer);
      window.clearTimeout(stopTimer);
      delete debugWindow.__translayMotionFrames;
    };
  }, [applyLatestPayload]);

  useEffect(() => {
    if (
      !import.meta.env.DEV ||
      new URLSearchParams(window.location.search).get("preview") !== "dismiss"
    ) {
      return;
    }

    const frames: Array<{
      elapsedMs: number;
      state: string;
      surfaceOpacity: string;
      surfaceTransform: string;
      surfaceAnimation: string;
      surfaceLeft: number;
      surfaceTop: number;
      surfaceWidth: number;
      surfaceHeight: number;
      contentOpacity: string;
      contentTransform: string;
    }> = [];
    document.documentElement.dataset.translayDismissFrames = "[]";
    let frameTimer: number | undefined;
    const startedAt = performance.now();
    const recordFrame = () => {
      const root = overlayRef.current;
      const surface = root?.querySelector<HTMLElement>(".overlay-surface");
      const content = root?.querySelector<HTMLElement>(".translation");
      if (!root || !surface || !content) return;
      const surfaceStyle = window.getComputedStyle(surface);
      const contentStyle = window.getComputedStyle(content);
      const surfaceRect = surface.getBoundingClientRect();
      frames.push({
        elapsedMs: Math.round(performance.now() - startedAt),
        state: root.dataset.motionState ?? "",
        surfaceOpacity: surfaceStyle.opacity,
        surfaceTransform: surfaceStyle.transform,
        surfaceAnimation: surfaceStyle.animationName,
        surfaceLeft: Math.round(surfaceRect.left),
        surfaceTop: Math.round(surfaceRect.top),
        surfaceWidth: Math.round(surfaceRect.width),
        surfaceHeight: Math.round(surfaceRect.height),
        contentOpacity: contentStyle.opacity,
        contentTransform: contentStyle.transform,
      });
      document.documentElement.dataset.translayDismissFrames =
        JSON.stringify(frames);
    };
    frameTimer = window.setInterval(recordFrame, 8);
    const dismissTimer = window.setTimeout(() => {
      dispatchMotion({
        type: "dismiss",
        requestId: payloadRef.current.requestId,
        reason: "manual",
      });
    }, 120);
    const stopTimer = window.setTimeout(() => {
      window.clearInterval(frameTimer);
      recordFrame();
    }, 940);

    return () => {
      window.clearInterval(frameTimer);
      window.clearTimeout(dismissTimer);
      window.clearTimeout(stopTimer);
      delete document.documentElement.dataset.translayDismissFrames;
    };
  }, []);

  useEffect(
    () => () => window.clearTimeout(departingStatusTimerRef.current),
    [],
  );

  useEffect(
    () => () => {
      explanationSequenceRef.current += 1;
      clearExplanationSchedule();
    },
    [clearExplanationSchedule],
  );

  const acknowledgeDeliveredCapture = useCallback((requestId: number) => {
    if (pendingRevealAcknowledgementRef.current === requestId) {
      // Delivery is complete, but reading time must begin only after the
      // materialize sequence has settled.
      return Promise.resolve(true);
    }
    return acknowledgeCapture(requestId);
  }, []);

  const syncLatestCapture = useCallback(
    () =>
      synchronizeLatestCapture({
        getLatest: getLatestCapture,
        apply: applyLatestPayload,
        acknowledge: acknowledgeDeliveredCapture,
        onError: reportDeliveryError,
      }),
    [
      acknowledgeDeliveredCapture,
      applyLatestPayload,
      reportDeliveryError,
    ],
  );

  const startPolling = useCallback(() => {
    if (pollingRef.current) return;
    let cancel: (() => void) | undefined;
    cancel = startBoundedPolling(syncLatestCapture, {
      intervalMs: 75,
      durationMs: 1_500,
      onStop: () => {
        if (pollingRef.current === cancel) pollingRef.current = undefined;
      },
    });
    pollingRef.current = cancel;
  }, [syncLatestCapture]);

  useEffect(() => {
    if (previewRef.current) return;
    let disposed = false;
    let unlistenCapture: UnlistenFn | undefined;
    let unlistenDismiss: UnlistenFn | undefined;
    let unlistenExplanationStream: UnlistenFn | undefined;
    let unlistenLanguage: UnlistenFn | undefined;
    let detachLifecycle: (() => void) | undefined;

    const synchronizeAndPoll = () => {
      if (disposed) return;
      void syncLatestCapture();
      startPolling();
    };
    const initialize = async () => {
      try {
        void getUiLanguage()
          .then((lang) => {
            if (!disposed) {
              uiLanguageRef.current = lang;
              setUiLanguage(lang);
            }
          })
          .catch(() => {});
        const disposeLanguageListener = await onUiLanguageChanged((lang) => {
          if (disposed) return;
          uiLanguageRef.current = lang;
          setUiLanguage(lang);
        });
        if (disposed) {
          disposeLanguageListener();
          return;
        }
        unlistenLanguage = disposeLanguageListener;
        const disposeListener = await onCaptureResult(synchronizeAndPoll);
        if (disposed) {
          disposeListener();
          return;
        }
        unlistenCapture = disposeListener;
        const disposeDismissListener = await onOverlayDismissRequested(
          (requestId) => {
            if (
              Number.isSafeInteger(requestId) &&
              requestId === payloadRef.current.requestId
            ) {
              const explanation = explanationStateRef.current;
              if (
                pinnedRef.current === requestId ||
                copyHoldRef.current === requestId ||
                interactingRef.current ||
                overlayRef.current?.matches(":hover") ||
                (explanation.requestId === requestId &&
                  explanation.phase !== "closed")
              ) {
                void setOverlayHovered(requestId, true);
                return;
              }
              dispatchMotion({
                type: "dismiss",
                requestId,
                reason: "automatic",
              });
            }
          },
        );
        if (disposed) {
          disposeDismissListener();
          return;
        }
        unlistenDismiss = disposeDismissListener;
        const disposeExplanationStream = await onExplanationStream(
          ({ requestId, attemptId, content }) => {
            if (
              disposed ||
              attemptId !== explanationLoadSequenceRef.current ||
              requestId !== payloadRef.current.requestId
            ) {
              return;
            }
            const nextLoad = applyExplanationStream(
              explanationLoadStateRef.current,
              payloadRef.current.requestId,
              requestId,
              content,
            );
            if (nextLoad !== explanationLoadStateRef.current) {
              commitExplanationLoadState(nextLoad);
            }
          },
        );
        if (disposed) {
          disposeExplanationStream();
          return;
        }
        unlistenExplanationStream = disposeExplanationStream;
        await notifyOverlayFrontendReady();
        detachLifecycle = attachLifecycleSynchronization(
          document,
          window,
          synchronizeAndPoll,
        );

        // Listener first, getter second. Polling covers the case where this
        // initial getter is null and all later events are dropped while the
        // hidden WebView is suspended.
        synchronizeAndPoll();
      } catch (error) {
        reportDeliveryError("initialize", error);
      }
    };

    void initialize();
    return () => {
      disposed = true;
      unlistenCapture?.();
      unlistenDismiss?.();
      unlistenExplanationStream?.();
      unlistenLanguage?.();
      detachLifecycle?.();
      pollingRef.current?.();
      pollingRef.current = undefined;
    };
  }, [commitExplanationLoadState, reportDeliveryError, startPolling, syncLatestCapture]);

  const dismiss = useCallback(() => {
    const requestId = payloadRef.current.requestId;
    if (requestId > 0) {
      if (pendingRevealAcknowledgementRef.current === requestId) {
        pendingRevealAcknowledgementRef.current = null;
      }
      dispatchMotion({
        type: "dismiss",
        requestId,
        reason: "manual",
      });
    }
  }, []);

  const setHovered = useCallback((hovered: boolean) => {
    interactingRef.current = hovered;
    const requestId = payloadRef.current.requestId;
    if (requestId > 0) {
      if (
        hovered &&
        motionStateRef.current.requestId === requestId &&
        motionStateRef.current.phase === "dismissing" &&
        motionStateRef.current.dismissReason === "automatic"
      ) {
        dispatchMotion({ type: "cancel-dismiss", requestId });
      }
      const explanation = explanationStateRef.current;
      const keepVisible =
        pinnedRef.current === requestId ||
        copyHoldRef.current === requestId ||
        (explanation.requestId === requestId && explanation.phase !== "closed");
      void setOverlayHovered(requestId, keepVisible ? true : hovered);
    }
  }, []);

  const togglePin = useCallback(() => {
    const requestId = payloadRef.current.requestId;
    if (requestId <= 0 || payloadRef.current.phase !== "translated") return;
    const nextPinned = pinnedRef.current !== requestId;
    pinnedRef.current = nextPinned ? requestId : null;
    setPinnedRequestId(nextPinned ? requestId : null);
    if (nextPinned && motionStateRef.current.dismissReason === "automatic") {
      dispatchMotion({ type: "cancel-dismiss", requestId });
    }
    if (!previewRef.current) {
      const explanation = explanationStateRef.current;
      const keepVisible =
        nextPinned ||
        copyHoldRef.current === requestId ||
        interactingRef.current ||
        (overlayRef.current?.matches(":hover") ?? false) ||
        (explanation.requestId === requestId && explanation.phase !== "closed");
      void setOverlayHovered(requestId, keepVisible);
    }
  }, []);

  const switchMode = useCallback(() => {
    const current = payloadRef.current;
    if (
      modeSwitchRequestRef.current === current.requestId ||
      !canSwitchTranslationMode(current)
    ) {
      return;
    }
    const nextMode = alternateTranslationMode(current.translationMode);
    if (previewRef.current) {
      applyLatestPayload({
        ...current,
        translationMode: nextMode,
        toneNote: nextMode === "academic" ? null : current.toneNote,
      });
      return;
    }
    modeSwitchRequestRef.current = current.requestId;
    modeSwitchCarryRef.current = {
      fromRequestId: current.requestId,
      wasPinned: pinnedRef.current === current.requestId,
    };
    setModeSwitchingRequestId(current.requestId);
    resetExplanationState();
    setCopiedRequestId(null);
    setCopyFailedRequestId(null);
    void retranslateWithMode(current.requestId, nextMode)
      .then(() => syncLatestCapture())
      .catch(() => {
        if (payloadRef.current.requestId !== current.requestId) return;
        modeSwitchCarryRef.current = null;
        applyLatestPayload({
          ...current,
          errorMessage: uiCopy(uiLanguageRef.current).overlay.modeSwitchFailed,
        });
      })
      .finally(() => {
        if (modeSwitchRequestRef.current !== current.requestId) return;
        modeSwitchRequestRef.current = null;
        setModeSwitchingRequestId(null);
      });
  }, [applyLatestPayload, resetExplanationState, syncLatestCapture]);

  const stopHeaderDrag = useCallback(() => {
    const session = dragSessionRef.current;
    if (!session) return;
    dragSessionRef.current = null;
    if (session.frame) {
      window.cancelAnimationFrame(session.frame);
    }
    setDragging(false);
    if (!previewRef.current) {
      void endOverlayDrag(session.requestId).catch(() => {});
    }
  }, []);

  useEffect(() => () => stopHeaderDrag(), [stopHeaderDrag, payload.requestId]);

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (
        event.button !== 0 ||
        previewRef.current ||
        payloadRef.current.requestId <= 0 ||
        (event.target as HTMLElement).closest("button")
      ) {
        return;
      }
      const requestId = payloadRef.current.requestId;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
      dragSessionRef.current = {
        requestId,
        pointerId: event.pointerId,
        frame: 0,
      };
      setDragging(true);
      void beginOverlayDrag(requestId).catch(() => {});
    },
    [],
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      if ((event.buttons & 1) === 0) {
        stopHeaderDrag();
        return;
      }
      if (session.frame) return;
      session.frame = window.requestAnimationFrame(() => {
        if (dragSessionRef.current !== session) return;
        session.frame = 0;
        void updateOverlayDrag(session.requestId).catch(() => {});
      });
    },
    [stopHeaderDrag],
  );

  const handleHeaderPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors on detached elements.
      }
      stopHeaderDrag();
    },
    [stopHeaderDrag],
  );

  const completeDismiss = useCallback(async (requestId: number) => {
    const current = motionStateRef.current;
    if (
      current.requestId !== requestId ||
      current.phase !== "dismissing" ||
      dismissCompletionRequestRef.current === requestId
    ) {
      return;
    }
    dismissCompletionRequestRef.current = requestId;
    try {
      const hidden = await dismissOverlay(requestId);
      // The native reply can arrive after a different selection has opened.
      if (payloadRef.current.requestId !== requestId) return;
      if (hidden) {
        pinnedRef.current = null;
        setPinnedRequestId(null);
        resetExplanationState();
        dispatchMotion({ type: "hidden", requestId });
      } else {
        dismissCompletionRequestRef.current = null;
        dispatchMotion({ type: "settle-immediately", requestId });
      }
    } catch (error) {
      if (payloadRef.current.requestId !== requestId || previewRef.current) {
        return;
      }
      dismissCompletionRequestRef.current = null;
      console.error("[Translay] native overlay dismissal failed", error);
      dispatchMotion({ type: "settle-immediately", requestId });
    }
  }, [resetExplanationState]);

  const retry = useCallback(() => {
    const current = payloadRef.current;
    if (retryRequestRef.current === current.requestId ||
        !["captureFailed", "translationFailed"].includes(current.phase)) return;
    retryRequestRef.current = current.requestId;
    setRetryRequestId(current.requestId);
    setCopiedRequestId(null);
    setCopyFailedRequestId(null);
    void retryCapture(current.requestId).then(() => syncLatestCapture()).catch(() => {
      if (payloadRef.current.requestId !== current.requestId) return;
      applyLatestPayload({
        ...current,
        errorMessage: uiCopy(uiLanguageRef.current).overlay.retryFailed,
      });
    }).finally(() => {
      if (retryRequestRef.current !== current.requestId) return;
      retryRequestRef.current = null;
      setRetryRequestId(null);
    });
  }, [applyLatestPayload, syncLatestCapture]);

  const copyTranslation = useCallback(async () => {
    const current = payloadRef.current;
    if (current.phase !== "translated" || !current.text) return;
    const attempt = ++copyAttemptRef.current;
    copyHoldRef.current = current.requestId;
    window.clearTimeout(copyHoldTimerRef.current);
    setHovered(interactingRef.current);
    if (motionStateRef.current.dismissReason === "automatic") {
      dispatchMotion({ type: "cancel-dismiss", requestId: current.requestId });
    }
    const stillCurrent = () =>
      payloadRef.current.requestId === current.requestId &&
      copyAttemptRef.current === attempt;
    try {
      await copyTranslationToClipboard(current.text);
      if (!stillCurrent()) return;
      setCopyFailedRequestId(null);
      setCopiedRequestId(current.requestId);
    } catch {
      if (!stillCurrent()) return;
      setCopiedRequestId(null);
      setCopyFailedRequestId(current.requestId);
    } finally {
      if (stillCurrent()) {
        // Give both success and failure feedback a full second after IPC settles.
        copyHoldTimerRef.current = window.setTimeout(() => {
          if (!stillCurrent()) return;
          copyHoldRef.current = null;
          setHovered(interactingRef.current);
        }, 1_000);
      }
    }
  }, [setHovered]);

  const requestExplanation = useCallback(
    (requestId: number, force = false) => {
      const currentPayload = payloadRef.current;
      if (
        currentPayload.requestId !== requestId ||
        !shouldShowExplanationAction(currentPayload)
      ) {
        return;
      }
      const currentLoad = explanationLoadStateRef.current;
      if (!force && !shouldStartExplanationLoad(currentLoad, requestId)) {
        return;
      }

      const sequence = Math.max(Date.now(), explanationLoadSequenceRef.current + 1);
      explanationLoadSequenceRef.current = sequence;
      commitExplanationLoadState(beginExplanationLoad(requestId));
      setExplanationCopiedRequestId(null);
      setExplanationCopyFailedRequestId(null);

      const load = previewRef.current
        ? Promise.resolve(developmentExplanationPreview)
        : explainTranslation(requestId, sequence);
      void load
        .then((content) => {
          if (explanationLoadSequenceRef.current !== sequence) return;
          const currentRequestId = payloadRef.current.requestId;
          if (content === null) {
            const failed = applyExplanationFailure(
              explanationLoadStateRef.current,
              currentRequestId,
              requestId,
              uiLanguageRef.current === "en"
                ? "Translation expired. Please select text again."
                : "当前译文已失效，请重新划词",
            );
            if (failed !== explanationLoadStateRef.current) {
              commitExplanationLoadState(failed);
            }
            return;
          }
          const resolved = applyExplanationResult(
            explanationLoadStateRef.current,
            currentRequestId,
            requestId,
            content,
          );
          if (resolved !== explanationLoadStateRef.current) {
            commitExplanationLoadState(resolved);
          }
        })
        .catch((error) => {
          if (explanationLoadSequenceRef.current !== sequence) return;
          const failed = applyExplanationFailure(
            explanationLoadStateRef.current,
            payloadRef.current.requestId,
            requestId,
            explanationErrorMessage(error, uiLanguageRef.current),
          );
          if (failed !== explanationLoadStateRef.current) {
            commitExplanationLoadState(failed);
          }
        });
    },
    [commitExplanationLoadState],
  );

  const retryExplanation = useCallback(() => {
    const requestId = payloadRef.current.requestId;
    requestExplanation(requestId, true);
  }, [requestExplanation]);

  const copyExplanation = useCallback(async () => {
    const current = explanationLoadStateRef.current;
    if (
      current.status !== "ready" ||
      current.requestId !== payloadRef.current.requestId ||
      current.content === null
    ) {
      return;
    }

    try {
      await copyTranslationToClipboard(
        formatExplanationForCopy(current.content, uiLanguageRef.current),
      );
      setExplanationCopyFailedRequestId(null);
      setExplanationCopiedRequestId(current.requestId);
    } catch {
      setExplanationCopiedRequestId(null);
      setExplanationCopyFailedRequestId(current.requestId);
    }
  }, []);

  const completeExplanationReveal = useCallback(
    (requestId: number) => {
      const explanation = explanationStateRef.current;
      if (
        explanation.requestId !== requestId ||
        explanation.phase !== "revealing"
      ) {
        return;
      }
      window.clearTimeout(explanationTimerRef.current);
      explanationTimerRef.current = undefined;
      commitExplanationState({ requestId, phase: "open" });
    },
    [commitExplanationState],
  );

  const completeExplanationCollapse = useCallback(
    (requestId: number) => {
      const explanation = explanationStateRef.current;
      if (
        explanation.requestId !== requestId ||
        (explanation.phase !== "closing" &&
          explanation.phase !== "collapsing") ||
        explanationCollapseRequestRef.current === requestId
      ) {
        return;
      }

      const baseHeight = explanationBaseHeightRef.current;
      explanationCollapseRequestRef.current = requestId;
      clearExplanationSchedule();
      const collapse =
        previewRef.current || baseHeight === null
          ? Promise.resolve(true)
          : fitOverlayHeight(requestId, baseHeight, true);

      void collapse
        .catch((error) => {
          console.error(
            "[Translay] explanation preview collapse failed",
            error,
          );
          return false;
        })
        .finally(() => {
          if (explanationCollapseRequestRef.current !== requestId) return;
          explanationCollapseRequestRef.current = null;
          const latest = explanationStateRef.current;
          if (
            latest.requestId === requestId &&
            (latest.phase === "closing" || latest.phase === "collapsing")
          ) {
            explanationBaseHeightRef.current = null;
            commitExplanationState(closedExplanationState);
            releaseExplanationPin(requestId);
          }
        });
    },
    [
      clearExplanationSchedule,
      commitExplanationState,
      releaseExplanationPin,
    ],
  );

  const closeExplanation = useCallback(() => {
    const explanation = explanationStateRef.current;
    if (
      explanation.requestId === null ||
      explanation.phase === "closed" ||
      explanation.phase === "closing" ||
      explanation.phase === "collapsing"
    ) {
      return;
    }

    cancelPendingExplanation();
    explanationSequenceRef.current += 1;
    clearExplanationSchedule();
    if (explanation.phase === "preparing") {
      commitExplanationState({
        requestId: explanation.requestId,
        phase: "collapsing",
      });
      completeExplanationCollapse(explanation.requestId);
      return;
    }

    const requestId = explanation.requestId;
    commitExplanationState({
      requestId,
      phase: "closing",
    });
    explanationTimerRef.current = window.setTimeout(
      () => completeExplanationCollapse(requestId),
      EXPLANATION_RETURN_SAFETY_TIMEOUT_MS,
    );
  }, [
    cancelPendingExplanation,
    clearExplanationSchedule,
    commitExplanationState,
    completeExplanationCollapse,
  ]);

  const toggleExplanation = useCallback(() => {
    const current = payloadRef.current;
    if (!shouldShowExplanationAction(current)) return;
    const explanation = explanationStateRef.current;
    if (
      explanation.requestId === current.requestId &&
      explanation.phase !== "closed"
    ) {
      closeExplanation();
      return;
    }

    const baseHeight = previewRef.current
      ? Math.min(window.innerHeight, 150)
      : window.innerHeight;
    const sequence = explanationSequenceRef.current + 1;
    explanationSequenceRef.current = sequence;
    clearExplanationSchedule();
    explanationCollapseRequestRef.current = null;
    explanationBaseHeightRef.current = baseHeight;
    commitExplanationState({
      requestId: current.requestId,
      phase: "preparing",
    });
    requestExplanation(current.requestId);

    const fit = previewRef.current
      ? Promise.resolve(true)
      : fitOverlayHeight(
          current.requestId,
          baseHeight + EXPLANATION_PANEL_GAP + EXPLANATION_PANEL_HEIGHT,
          true,
        );
    if (!previewRef.current) {
      void setOverlayHovered(current.requestId, true);
    }

    void fit
      .then((fitted) => {
        const latest = explanationStateRef.current;
        if (
          explanationSequenceRef.current !== sequence ||
          latest.requestId !== current.requestId ||
          latest.phase !== "preparing"
        ) {
          return;
        }
        if (!fitted) {
          resetExplanationState();
          releaseExplanationPin(current.requestId);
          return;
        }

        explanationFirstFrameRef.current = window.requestAnimationFrame(() => {
          overlayRef.current?.getBoundingClientRect();
          explanationSecondFrameRef.current = window.requestAnimationFrame(
            () => {
              const ready = explanationStateRef.current;
              if (
                explanationSequenceRef.current !== sequence ||
                ready.requestId !== current.requestId ||
                ready.phase !== "preparing"
              ) {
                return;
              }
              commitExplanationState({
                requestId: current.requestId,
                phase: "revealing",
              });
              explanationTimerRef.current = window.setTimeout(
                () => completeExplanationReveal(current.requestId),
                EXPLANATION_REVEAL_SAFETY_TIMEOUT_MS,
              );
            },
          );
        });
      })
      .catch((error) => {
        console.error("[Translay] explanation preview expansion failed", error);
        const latest = explanationStateRef.current;
        if (
          explanationSequenceRef.current === sequence &&
          latest.requestId === current.requestId &&
          latest.phase === "preparing"
        ) {
          resetExplanationState();
          releaseExplanationPin(current.requestId);
        }
      });
  }, [
    clearExplanationSchedule,
    closeExplanation,
    commitExplanationState,
    completeExplanationReveal,
    releaseExplanationPin,
    requestExplanation,
    resetExplanationState,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dismiss]);

  const isFailure =
    payload.phase === "captureFailed" ||
    payload.phase === "translationFailed";
  const isTranslated = payload.phase === "translated";
  const isStreaming = isStreamingTranslation(payload);
  const isLoading =
    payload.phase === "capturing" ||
    payload.phase === "loadingModel" ||
    payload.phase === "thinking" ||
    payload.phase === "translating";
  const pinned = pinnedRequestId === payload.requestId && payload.requestId > 0;
  const explanationPhase: ExplanationPhase =
    explanationState.requestId === payload.requestId &&
    shouldShowExplanationAction(payload)
      ? explanationState.phase
      : "closed";
  const explanationExpanded = explanationPhase !== "closed";
  const isCompact =
    isTranslated &&
    compactOverflowRequestId !== payload.requestId &&
    !conversationalToneNote(payload) &&
    !payload.text.includes("\n") &&
    Array.from(payload.text).length <= 18;
  useLayoutEffect(() => {
    if (!isCompact) return;
    const translation = overlayRef.current?.querySelector<HTMLElement>(".translation");
    if (!translation) return;
    const checkWidth = () => {
      if (translation.clientWidth > 0 && translation.scrollWidth > translation.clientWidth + 1) {
        setCompactOverflowRequestId(payload.requestId);
      }
    };
    checkWidth();
    const observer = new ResizeObserver(checkWidth);
    observer.observe(translation);
    return () => observer.disconnect();
  }, [isCompact, payload.requestId, payload.text, payload.translationMode]);

  const copied = copiedRequestId === payload.requestId;
  const copyFailed = copyFailedRequestId === payload.requestId;
  const activeMotionPhase =
    motionState.requestId === payload.requestId
      ? motionState.phase
      : isLoading
        ? "loading"
        : "settled";
  const activeRevealMode =
    motionState.requestId === payload.requestId
      ? motionState.revealMode
      : "morph";
  const targetGeometry = readWindowGeometry(window);
  const revealOrigin = calculateRevealOrigin(
    motionState.requestId === payload.requestId
      ? motionState.loadingGeometry
      : null,
    targetGeometry,
  );
  const materializeTiming = calculateMaterializeTiming(
    revealOrigin,
    targetGeometry,
  );
  const motionStyle = {
    "--motion-origin-left": `${revealOrigin.left - 1}px`,
    "--motion-origin-top": `${revealOrigin.top - 1}px`,
    "--motion-origin-width": `${revealOrigin.width + 2}px`,
    "--motion-origin-height": `${revealOrigin.height + 2}px`,
    "--motion-loading-left": `${revealOrigin.left}px`,
    "--motion-loading-top": `${revealOrigin.top}px`,
    "--motion-loading-width": `${revealOrigin.width}px`,
    "--motion-loading-height": `${revealOrigin.height}px`,
    "--motion-materialize": `${materializeTiming.durationMs}ms`,
    "--motion-delay-content": `${materializeTiming.contentDelayMs}ms`,
    "--motion-delay-controls": `${materializeTiming.controlsDelayMs}ms`,
    "--translation-overlay-height": `${
      explanationBaseHeightRef.current ?? window.innerHeight
    }px`,
    ...(surfaceSettle?.requestId === payload.requestId
      ? { "--surface-settle-height": `${surfaceSettle.heightPx}px` }
      : {}),
  } as CSSProperties;

  useLayoutEffect(() => {
    if (!isLoading || isStreaming || payload.requestId === 0) return;
    if (loadingStartedRef.current?.requestId !== payload.requestId) {
      loadingStartedRef.current = { requestId: payload.requestId, at: performance.now() };
    }
    const geometry = readWindowGeometry(window);
    const previewMode = new URLSearchParams(window.location.search).get(
      "preview",
    );
    const simulatesNativeLoadingWindow =
      import.meta.env.DEV &&
      (previewMode === "motion" || previewMode === "motion-compact");
    loadingGeometryRef.current = {
      requestId: payload.requestId,
      geometry: simulatesNativeLoadingWindow
        ? {
            ...geometry,
            width: LOADING_OVERLAY_WIDTH,
            height: LOADING_OVERLAY_HEIGHT,
          }
        : geometry,
    };
  }, [isLoading, payload.requestId, payload.phase]);

  const measureDesiredHeight = useCallback((): number | null => {
    const overlay =
      overlayRef.current?.querySelector<HTMLElement>(".overlay") ?? null;
    const header = overlay?.querySelector<HTMLElement>(".overlay-header");
    const translation = overlay?.querySelector<HTMLElement>(".translation");
    const status = overlay?.querySelector<HTMLElement>(".status");
    const tools = overlay?.querySelector<HTMLElement>(".tools");
    if (!overlay || !header || !translation || !status || !tools) return null;

    const style = window.getComputedStyle(overlay);
    const verticalChrome =
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom) +
      Number.parseFloat(style.borderTopWidth) +
      Number.parseFloat(style.borderBottomWidth);
    const translationStyle = window.getComputedStyle(translation);

    const measurement = translation.cloneNode(true) as HTMLElement;
    measurement.style.position = "fixed";
    measurement.style.left = "-10000px";
    measurement.style.top = "0";
    measurement.style.width = `${translation.clientWidth}px`;
    measurement.style.height = "auto";
    measurement.style.minHeight = "0";
    measurement.style.flex = "none";
    measurement.style.overflow = "visible";
    measurement.style.visibility = "hidden";
    document.body.appendChild(measurement);
    const contentHeight = measurement.scrollHeight;
    measurement.remove();

    let toneNoteExtra = 0;
    const toneNoteEl = overlay.querySelector<HTMLElement>(".tone-note");
    if (toneNoteEl) {
      const toneStyle = window.getComputedStyle(toneNoteEl);
      const toneMeasure = toneNoteEl.cloneNode(true) as HTMLElement;
      toneMeasure.style.position = "fixed";
      toneMeasure.style.left = "-10000px";
      toneMeasure.style.top = "0";
      toneMeasure.style.width = `${overlay.clientWidth}px`;
      toneMeasure.style.margin = "0";
      toneMeasure.style.height = "auto";
      toneMeasure.style.visibility = "hidden";
      document.body.appendChild(toneMeasure);
      const toneHeight = toneMeasure.offsetHeight;
      toneMeasure.remove();
      toneNoteExtra = Math.max(
        0,
        toneHeight +
          (Number.parseFloat(toneStyle.marginTop) || 0) +
          (Number.parseFloat(toneStyle.marginBottom) || 0),
      );
    }

    const desiredHeight = isCompact
      ? verticalChrome +
        Math.max(status.offsetHeight, tools.offsetHeight, contentHeight) +
        2
      : verticalChrome +
        header.offsetHeight +
        Number.parseFloat(translationStyle.marginTop) +
        contentHeight +
        toneNoteExtra +
        3;
    const minHeight = isCompact ? 38 : 60;
    return Math.max(minHeight, Math.min(280, Math.ceil(desiredHeight)));
  }, [isCompact]);

  useLayoutEffect(() => {
    if (
      !ENABLE_STAGED_REVEAL ||
      activeMotionPhase !== "preparing" ||
      payload.requestId === 0
    ) {
      return;
    }

    let measureFrame = 0;
    let firstSettleFrame = 0;
    let secondSettleFrame = 0;
    let thirdSettleFrame = 0;
    let cancelled = false;
    const beginReveal = () => {
      dispatchMotion({ type: "reveal", requestId: payload.requestId });
    };

    measureFrame = window.requestAnimationFrame(() => {
      // Streaming promotion already sized the window to the calibrated target height.
      const desiredHeight = isStreaming ? null : measureDesiredHeight();
      const fit =
        desiredHeight !== null &&
        Math.abs(window.innerHeight - desiredHeight) > 2
          ? fitOverlayHeight(payload.requestId, desiredHeight)
          : Promise.resolve(true);

      void fit
        .catch((error) => {
          console.error("[Translay] pre-reveal height fit failed", error);
        })
        .finally(() => {
          if (cancelled) return;
          // Commit stable transparent frames after native window wake/resize
          // so even instant cache hits start their Silk Paper Scroll at frame 0.
          firstSettleFrame = window.requestAnimationFrame(() => {
            overlayRef.current?.getBoundingClientRect();
            secondSettleFrame = window.requestAnimationFrame(() => {
              thirdSettleFrame = window.requestAnimationFrame(beginReveal);
            });
          });
        });
    });
    const safetyTimer = window.setTimeout(
      beginReveal,
      materializeTiming.durationMs + MATERIALIZE_SAFETY_PADDING_MS,
    );

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(measureFrame);
      window.cancelAnimationFrame(firstSettleFrame);
      window.cancelAnimationFrame(secondSettleFrame);
      window.cancelAnimationFrame(thirdSettleFrame);
      window.clearTimeout(safetyTimer);
    };
  }, [
    activeMotionPhase,
    materializeTiming.durationMs,
    measureDesiredHeight,
    payload.requestId,
  ]);

  const finishReveal = useCallback((requestId: number) => {
    dispatchMotion({ type: "settle", requestId });
    if (pendingRevealAcknowledgementRef.current === requestId) {
      pendingRevealAcknowledgementRef.current = null;
      void acknowledgeCapture(requestId);
    }
  }, []);

  useEffect(() => {
    if (activeMotionPhase !== "revealing") return;
    const safetyTimer = window.setTimeout(
      () => finishReveal(payload.requestId),
      materializeTiming.durationMs + MATERIALIZE_SAFETY_PADDING_MS,
    );
    return () => window.clearTimeout(safetyTimer);
  }, [
    activeMotionPhase,
    finishReveal,
    materializeTiming.durationMs,
    payload.requestId,
  ]);

  useEffect(() => {
    if (activeMotionPhase !== "dismissing") return;
    const safetyTimer = window.setTimeout(
      () => void completeDismiss(payload.requestId),
      DISMISS_SAFETY_TIMEOUT_MS,
    );
    return () => window.clearTimeout(safetyTimer);
  }, [activeMotionPhase, completeDismiss, payload.requestId]);

  useLayoutEffect(() => {
    if (
      previewRef.current ||
      payload.requestId === 0 ||
      explanationPhase !== "open" ||
      explanationLoadState.requestId !== payload.requestId ||
      explanationLoadState.status === "idle" ||
      explanationLoadState.status === "loading"
    ) {
      return;
    }

    const baseHeight = explanationBaseHeightRef.current;
    if (baseHeight === null) return;

    const fitExplanation = () => {
      const panel =
        overlayRef.current?.querySelector<HTMLElement>("#explanation-panel");
      const header = panel?.querySelector<HTMLElement>(".explanation-header");
      const content = panel?.querySelector<HTMLElement>(".explanation-content");
      if (!panel || !header || !content) return;

      const panelStyle = window.getComputedStyle(panel);
      const verticalChrome =
        Number.parseFloat(panelStyle.paddingTop) +
        Number.parseFloat(panelStyle.paddingBottom) +
        Number.parseFloat(panelStyle.borderTopWidth) +
        Number.parseFloat(panelStyle.borderBottomWidth);

      let measuredContent = 76;
      if (!content.classList.contains("explanation-feedback")) {
        const measurement = content.cloneNode(true) as HTMLElement;
        measurement.style.position = "fixed";
        measurement.style.left = "-10000px";
        measurement.style.top = "0";
        measurement.style.width = `${content.clientWidth}px`;
        measurement.style.height = "auto";
        measurement.style.minHeight = "0";
        measurement.style.flex = "none";
        measurement.style.overflow = "visible";
        measurement.style.visibility = "hidden";
        document.body.appendChild(measurement);
        measuredContent = measurement.scrollHeight;
        measurement.remove();
      }
      const contentStyle = window.getComputedStyle(content);
      const marginTop = Number.parseFloat(contentStyle.marginTop) || 0;
      const desiredPanel = Math.max(
        EXPLANATION_PANEL_MIN_HEIGHT,
        Math.min(
          EXPLANATION_PANEL_MAX_HEIGHT,
          Math.ceil(verticalChrome + header.offsetHeight + marginTop + measuredContent + 3),
        ),
      );
      const desiredTotal = Math.min(
        EXPLANATION_EXPANDED_MAX_TOTAL_HEIGHT,
        baseHeight + EXPLANATION_PANEL_GAP + desiredPanel,
      );
      if (Math.abs(window.innerHeight - desiredTotal) > 4) {
        void fitOverlayHeight(payload.requestId, desiredTotal, true);
      }
    };

    const timer = window.setTimeout(
      fitExplanation,
      explanationLoadState.status === "streaming" ? 45 : 35,
    );
    return () => window.clearTimeout(timer);
  }, [
    explanationLoadState,
    explanationPhase,
    payload.requestId,
  ]);

  const wasStreamed = streamedRequestId === payload.requestId;
  const streamSettled =
    wasStreamed &&
    isTranslated &&
    streamTypingDoneRequestId === payload.requestId;

  useEffect(() => {
    setSurfaceSettle((prev) =>
      prev && prev.requestId !== payload.requestId ? null : prev,
    );
  }, [payload.requestId]);

  // Smooth Tier-2 `.overlay-surface` height settle once a streamed translation finishes typing.
  useLayoutEffect(() => {
    if (
      previewRef.current ||
      payload.requestId === 0 ||
      !streamSettled ||
      explanationExpanded ||
      activeMotionPhase !== "settled" ||
      surfaceSettleRanRef.current === payload.requestId
    ) {
      return;
    }
    surfaceSettleRanRef.current = payload.requestId;
    const requestId = payload.requestId;
    const currentHeight = window.innerHeight;
    const desiredHeight = measureDesiredHeight();
    if (desiredHeight === null) return;
    const delta = desiredHeight - currentHeight;
    if (Math.abs(delta) <= 18) return;

    let cancelled = false;
    let frame1 = 0;
    let frame2 = 0;
    let finishTimer = 0;

    if (delta < 0) {
      // Gentle shrink: glide visual glass surface up 460ms first, then silently trim transparent HWND.
      setSurfaceSettle({ requestId, heightPx: currentHeight + 2, animate: false });
      frame1 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        setSurfaceSettle({ requestId, heightPx: desiredHeight + 2, animate: true });
        finishTimer = window.setTimeout(() => {
          if (cancelled) return;
          void fitOverlayHeight(requestId, desiredHeight, true)
            .catch(() => {})
            .finally(() => {
              if (!cancelled) {
                setSurfaceSettle((cur) =>
                  cur?.requestId === requestId ? null : cur,
                );
              }
            });
        }, 485);
      });
    } else {
      // Gentle downward extend: pin visual surface, expand transparent HWND silently, then glide surface down 460ms.
      setSurfaceSettle({ requestId, heightPx: currentHeight + 2, animate: false });
      void fitOverlayHeight(requestId, desiredHeight, true)
        .catch(() => false)
        .finally(() => {
          if (cancelled) return;
          frame1 = window.requestAnimationFrame(() => {
            frame2 = window.requestAnimationFrame(() => {
              if (cancelled) return;
              setSurfaceSettle({
                requestId,
                heightPx: desiredHeight + 2,
                animate: true,
              });
              finishTimer = window.setTimeout(() => {
                if (!cancelled) {
                  setSurfaceSettle((cur) =>
                    cur?.requestId === requestId ? null : cur,
                  );
                }
              }, 485);
            });
          });
        });
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame1);
      window.cancelAnimationFrame(frame2);
      window.clearTimeout(finishTimer);
    };
  }, [
    activeMotionPhase,
    explanationExpanded,
    measureDesiredHeight,
    payload.requestId,
    streamSettled,
  ]);

  useLayoutEffect(() => {
    if (
      previewRef.current ||
      payload.requestId === 0 ||
      isLoading ||
      isStreaming ||
      wasStreamed ||
      explanationExpanded ||
      activeMotionPhase !== "settled"
    ) {
      return;
    }

    // Non-streamed cards do one gentle post-settle fit if fonts/KaTeX shifted height.
    const fitToContent = () => {
      const desiredHeight = measureDesiredHeight();
      if (
        desiredHeight !== null &&
        Math.abs(window.innerHeight - desiredHeight) > 4
      ) {
        // Once readable, keep its current position; native code still clamps
        // the resized surface to the monitor's work area when necessary.
        void fitOverlayHeight(payload.requestId, desiredHeight, true);
      }
    };
    const timers = [
      window.setTimeout(fitToContent, 60),
      window.setTimeout(fitToContent, 240),
    ];

    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [
    activeMotionPhase,
    explanationExpanded,
    isLoading,
    isStreaming,
    measureDesiredHeight,
    payload.phase,
    payload.requestId,
    payload.text,
    wasStreamed,
  ]);

  const handleStreamTypingComplete = useCallback((requestId: number) => {
    setStreamTypingDoneRequestId((current) =>
      current === requestId ? current : requestId,
    );
  }, []);

  return (
    <OverlayView
      overlayRef={overlayRef}
      payload={payload}
      language={uiLanguage}
      activeMotionPhase={activeMotionPhase}
      revealMode={activeRevealMode}
      motionStyle={motionStyle}
      isCompact={isCompact}
      isTranslated={isTranslated}
      isFailure={isFailure}
      isLoading={isLoading}
      isStreaming={isStreaming}
      wasStreamed={wasStreamed}
      streamSettled={streamSettled}
      surfaceHeightPinned={surfaceSettle?.requestId === payload.requestId}
      surfaceSettling={
        surfaceSettle?.requestId === payload.requestId && surfaceSettle.animate
      }
      onStreamTypingComplete={handleStreamTypingComplete}
      fastReveal={fastRevealRequestId === payload.requestId}
      pinned={pinned}
      modeSwitching={modeSwitchingRequestId === payload.requestId}
      dragging={dragging}
      retainRetryLayout={retryLayoutRequestRef.current === payload.requestId && isLoading}
      copied={copied}
      copyFailed={copyFailed}
      retryPending={retryRequestId === payload.requestId}
      explanationPhase={explanationPhase}
      explanationLoadState={explanationLoadState}
      explanationCopied={
        explanationCopiedRequestId === payload.requestId
      }
      explanationCopyFailed={
        explanationCopyFailedRequestId === payload.requestId
      }
      departingStatusText={
        departingStatus?.requestId === payload.requestId
          ? departingStatus.text
          : null
      }
      onHoveredChange={setHovered}
      onSurfaceAnimationEnd={(event) => {
        if (event.currentTarget !== event.target) return;
        if (activeMotionPhase === "revealing") {
          finishReveal(payload.requestId);
        } else if (
          activeMotionPhase === "dismissing" &&
          (event.animationName === "surface-air-dissolve" ||
            event.animationName === "content-dismiss-reduced")
        ) {
          void completeDismiss(payload.requestId);
        }
      }}
      onCopy={() => void copyTranslation()}
      onTogglePin={togglePin}
      onSwitchMode={switchMode}
      onHeaderPointerDown={handleHeaderPointerDown}
      onHeaderPointerMove={handleHeaderPointerMove}
      onHeaderPointerUp={handleHeaderPointerUp}
      onToggleExplanation={toggleExplanation}
      onCloseExplanation={closeExplanation}
      onCopyExplanation={() => void copyExplanation()}
      onRetryExplanation={retryExplanation}
      onExplanationAnimationEnd={(event) => {
        if (event.currentTarget !== event.target) return;
        if (explanationPhase === "revealing") {
          completeExplanationReveal(payload.requestId);
        } else if (explanationPhase === "closing") {
          completeExplanationCollapse(payload.requestId);
        }
      }}
      onRetry={retry}
      onDismiss={dismiss}
    />
  );
}
