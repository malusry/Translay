import { describe, expect, test } from "vitest";
import type { CapturePayload } from "../shared/types";
import {
  alternateTranslationMode,
  applyPayload,
  canSwitchTranslationMode,
  contentText,
  isSelectionHint,
  isStreamingTranslation,
  shouldBridgeLoadingToResult,
  shouldShowExplanationAction,
  statusText,
  waitingPayload,
} from "./overlayState";

function payload(
  requestId: number,
  options: Partial<CapturePayload> = {},
): CapturePayload {
  return {
    ...waitingPayload,
    requestId,
    phase: "translated",
    success: true,
    text: `selection-${requestId}`,
    elapsedMs: 76,
    errorMessage: null,
    ...options,
  };
}

describe("overlay payload state", () => {
  test("empty selection gets a neutral prompt without hiding genuine capture errors", () => {
    const hint = payload(10, {
      phase: "captureFailed",
      success: false,
      errorCode: "NO_TEXT_SELECTED",
    });
    expect(isSelectionHint(hint)).toBe(true);
    expect(statusText(hint)).toBe("提示");
    expect(contentText(hint)).toBe("请先选择文字");
    const failure = {
      ...hint,
      errorCode: "CLIPBOARD_TIMEOUT",
      errorMessage: "复制选区超时",
    };
    expect(isSelectionHint(failure)).toBe(false);
    expect(contentText(failure)).toBe("复制选区超时");
  });

  test("successful payload shows the unified Chinese translation mode", () => {
    const success = payload(1, { translationMode: "conversational" });
    expect(statusText(success)).toBe("日常");
    expect(statusText(success)).not.toContain("暂时无法读取");
    expect(contentText(success)).toBe("selection-1");
  });

  test("study mode is visible without exposing timing details", () => {
    const success = payload(5, { translationMode: "academic" });
    expect(statusText(success)).toBe("学习");
    expect(statusText(success)).not.toContain("ms");
  });

  test("explanation action is reserved for successful academic translations", () => {
    expect(
      shouldShowExplanationAction(
        payload(8, { translationMode: "academic" }),
      ),
    ).toBe(true);
    expect(
      shouldShowExplanationAction(
        payload(9, { translationMode: "conversational" }),
      ),
    ).toBe(false);
    expect(
      shouldShowExplanationAction(
        payload(10, {
          phase: "translating",
          success: false,
          translationMode: "academic",
        }),
      ),
    ).toBe(false);
  });

  test("failure payload shows a short error state", () => {
    const failure = payload(2, {
      phase: "captureFailed",
      success: false,
      text: "",
      errorCode: "UIA_TIMEOUT",
      errorMessage: "没有读取到所选文字",
    });
    expect(statusText(failure)).toBe("未读取");
    expect(contentText(failure)).toBe("没有读取到所选文字");
  });

  test("translation loading is distinct from capture failure", () => {
    const translating = payload(3, {
      phase: "translating",
      success: false,
      text: "",
    });
    expect(statusText(translating)).toBe("翻译中");
    expect(contentText(translating)).toBe("正在生成译文…");
    expect(isStreamingTranslation(translating)).toBe(false);
  });

  test("streaming translating payload preserves progressive text and skips loading ghost bridge", () => {
    const streaming = payload(30, {
      phase: "translating",
      success: false,
      text: "正在流式生成的译文",
    });
    expect(isStreamingTranslation(streaming)).toBe(true);
    expect(contentText(streaming)).toBe("正在流式生成的译文");
    expect(shouldBridgeLoadingToResult(streaming, payload(30))).toBe(false);
    // A late empty translating snapshot must not erase streamed preview text.
    const lateEmpty = payload(30, {
      phase: "translating",
      success: false,
      text: "",
    });
    expect(applyPayload(streaming, lateEmpty)).toBe(streaming);
    // Growing streaming preview is accepted.
    const longer = payload(30, {
      phase: "translating",
      success: false,
      text: "正在流式生成的译文内容更长了",
    });
    expect(applyPayload(streaming, longer)).toBe(longer);
  });

  test("in-place mode switch is available for translated and failed cards with a known mode", () => {
    expect(
      canSwitchTranslationMode(
        payload(31, { translationMode: "conversational" }),
      ),
    ).toBe(true);
    expect(
      canSwitchTranslationMode(
        payload(31, {
          phase: "translationFailed",
          success: false,
          translationMode: "academic",
        }),
      ),
    ).toBe(true);
    expect(
      canSwitchTranslationMode(
        payload(31, { phase: "translating", translationMode: "academic" }),
      ),
    ).toBe(false);
    expect(alternateTranslationMode("conversational")).toBe("academic");
    expect(alternateTranslationMode("academic")).toBe("conversational");
  });

  test("selection capture has its own lightweight progress state", () => {
    const capturing = payload(6, {
      phase: "capturing",
      success: false,
      text: "",
    });
    expect(statusText(capturing)).toBe("读取中");
    expect(contentText(capturing)).toBe("正在读取所选文字…");
  });

  test("rapid updates keep the newest request", () => {
    const second = applyPayload(payload(1), payload(2));
    const lateFirst = applyPayload(second, payload(1, { text: "late old" }));
    expect(lateFirst.requestId).toBe(2);
    expect(lateFirst.text).toBe("selection-2");
  });

  test("late snapshots cannot roll the same request back to an earlier stage", () => {
    const done = payload(20, { toneNote: "保留最终附注。" });
    for (const phase of ["capturing", "translating"] as const) {
      expect(
        applyPayload(done, payload(20, { phase, text: "", toneNote: null })),
      ).toBe(done);
    }
    const translating = payload(21, { phase: "translating" });
    expect(applyPayload(translating, payload(21, { phase: "capturing" }))).toBe(
      translating,
    );
  });

  test("new generations and local IPC error recovery can still start loading", () => {
    const loading = payload(23, { phase: "translating" });
    expect(applyPayload(payload(22), loading)).toBe(loading);
    const ipcFailure = payload(23, {
      phase: "captureFailed",
      errorCode: "OVERLAY_IPC_FAILED",
    });
    expect(applyPayload(ipcFailure, loading)).toBe(loading);
    const realFailure = payload(23, {
      phase: "translationFailed",
      errorCode: "TRANSLATION_FAILED",
    });
    expect(applyPayload(realFailure, loading)).toBe(realFailure);
  });

  test("equal request id may apply the post-show focus update", () => {
    const initial = payload(4);
    const update = payload(4, { focusPreserved: false });
    expect(applyPayload(initial, update).focusPreserved).toBe(false);
  });

  test("only the same request bridges empty loading into a terminal result", () => {
    const loading = payload(7, {
      phase: "translating",
      success: false,
      text: "",
    });
    expect(shouldBridgeLoadingToResult(loading, payload(7))).toBe(true);
    expect(shouldBridgeLoadingToResult(loading, payload(8))).toBe(false);
    expect(shouldBridgeLoadingToResult(payload(7), payload(7))).toBe(false);
  });

  test("english UI language localizes overlay status and allows concise English tone notes", () => {
    expect(
      statusText(payload(40, { translationMode: "conversational", uiLanguage: "en" })),
    ).toBe("Daily");
    expect(
      statusText(payload(41, { translationMode: "academic", uiLanguage: "en" })),
    ).toBe("Study");
    expect(
      statusText(
        payload(42, { phase: "translating", success: false, text: "", uiLanguage: "en" }),
      ),
    ).toBe("Translating");
    const enHint = payload(43, {
      phase: "captureFailed",
      success: false,
      errorCode: "NO_TEXT_SELECTED",
      uiLanguage: "en",
    });
    expect(statusText(enHint)).toBe("Notice");
    expect(contentText(enHint)).toBe("Select text first");
  });

  test("loadingModel cold-start phase localizes cleanly and advances monotonically", () => {
    const zhLoading = payload(50, {
      phase: "loadingModel",
      success: false,
      text: "",
      uiLanguage: "zh-CN",
    });
    expect(statusText(zhLoading)).toBe("加载模型中");
    expect(contentText(zhLoading)).toBe("正在拉起本地模型…");
    expect(shouldBridgeLoadingToResult(zhLoading, payload(50))).toBe(true);

    const enLoading = payload(51, {
      phase: "loadingModel",
      success: false,
      text: "",
      uiLanguage: "en",
    });
    expect(statusText(enLoading)).toBe("Loading model");
    expect(contentText(enLoading)).toBe("Starting local model…");

    const translating = payload(50, {
      phase: "translating",
      success: false,
      text: "",
    });
    expect(applyPayload(zhLoading, translating)).toBe(translating);
    expect(applyPayload(translating, zhLoading)).toBe(translating);
  });

  test("thinking phase localizes cleanly, bridges to result, and never overwrites streamed text", () => {
    const zhThinking = payload(60, {
      phase: "thinking",
      success: false,
      text: "",
      uiLanguage: "zh-CN",
    });
    expect(statusText(zhThinking)).toBe("思考中");
    expect(contentText(zhThinking)).toBe("正在思考…");
    expect(shouldBridgeLoadingToResult(zhThinking, payload(60))).toBe(true);

    const enThinking = payload(61, {
      phase: "thinking",
      success: false,
      text: "",
      uiLanguage: "en",
    });
    expect(statusText(enThinking)).toBe("Thinking");
    expect(contentText(enThinking)).toBe("Thinking…");

    const emptyTranslating = payload(60, {
      phase: "translating",
      success: false,
      text: "",
    });
    expect(applyPayload(emptyTranslating, zhThinking)).toBe(zhThinking);

    const streaming = payload(60, {
      phase: "translating",
      success: false,
      text: "已输出部分译文",
    });
    expect(applyPayload(zhThinking, streaming)).toBe(streaming);
    expect(applyPayload(streaming, zhThinking)).toBe(streaming);
  });
});
