import { describe, expect, test } from "vitest";
import {
  computePacerStep,
  safeStreamingCutoff,
  splitInkTail,
} from "./streamingPacer";

describe("liquid-ink streaming pacer", () => {
  test("holds unfinished LaTeX delimiters in academic mode until closed", () => {
    const partial = "标准公式可写作 $\\frac{QK^T}{\\sqrt{d_k}";
    expect(safeStreamingCutoff(partial, true)).toBe("标准公式可写作 ".length);

    const closed = "标准公式可写作 $\\frac{QK^T}{\\sqrt{d_k}}$，用于缩放。";
    expect(safeStreamingCutoff(closed, true)).toBe(closed.length);

    // Display math and paren delimiters are also guarded.
    const partialDisplay = "如下：$$\\sum_{i=1}^n x_i";
    expect(safeStreamingCutoff(partialDisplay, true)).toBe("如下：".length);

    // Escaped currency and code spans do not stall streaming.
    const currency = "花费 \\$50 且代码 `$unclosed` 正常显示";
    expect(safeStreamingCutoff(currency, true)).toBe(currency.length);

    // Non-academic daily mode does not hold on `$`.
    expect(safeStreamingCutoff("大概 $50 左右", false)).toBe(
      "大概 $50 左右".length,
    );
  });

  test("advances smoothly with adaptive speed and catches up quickly on completion", () => {
    const steady = computePacerStep(10, 14, 1 / 60, false);
    expect(steady).toBeGreaterThan(10);
    expect(steady).toBeLessThan(12);

    const burst = computePacerStep(10, 50, 1 / 60, false);
    expect(burst - 10).toBeGreaterThan(steady - 10);

    let pos = 10;
    for (let frame = 0; frame < 14; frame += 1) {
      pos = computePacerStep(pos, 20, 1 / 60, true);
    }
    expect(pos).toBe(20);
  });

  test("splits trailing plain-text characters without cutting into math or newlines", () => {
    expect(splitInkTail("你好世界", 3)).toEqual({
      head: "你",
      tail: ["好", "世", "界"],
    });
    expect(splitInkTail("公式 $x^2$", 3)).toEqual({
      head: "公式 $x^2$",
      tail: [],
    });
    expect(splitInkTail("第一段\n第二", 3)).toEqual({
      head: "第一段\n",
      tail: ["第", "二"],
    });
  });
});
