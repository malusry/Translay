import { useEffect, useRef, useState } from "react";

const MAX_MATH_HOLDBACK_CHARS = 220;

/**
 * Prevents raw unfinished LaTeX delimiters (`$...`, `$$...`, `\(...`, `\[...`)
 * from flashing mid-stream during academic translations. Returns the UTF-16
 * index up to which `text` is safe to render cleanly.
 */
export function safeStreamingCutoff(text: string, academic: boolean): number {
  if (!academic || text.length === 0) return text.length;

  let codeTicks = 0;
  let mathDelim: "$" | "$$" | "\\(" | "\\[" | null = null;
  let mathStart = -1;

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // Track backtick code spans verbatim.
    if (ch === "`" && mathDelim === null) {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run += 1;
      if (codeTicks === 0) codeTicks = run;
      else if (run === codeTicks) codeTicks = 0;
      i += run;
      continue;
    }

    if (codeTicks === 0) {
      // Escaped delimiter like `\$` is literal text.
      if (ch === "\\" && mathDelim === null) {
        const next = text[i + 1];
        if (next === "(" || next === "[") {
          mathDelim = next === "(" ? "\\(" : "\\[";
          mathStart = i;
          i += 2;
          continue;
        }
        if (next === "$") {
          i += 2;
          continue;
        }
      } else if (ch === "\\" && (mathDelim === "\\(" || mathDelim === "\\[")) {
        const expected = mathDelim === "\\(" ? ")" : "]";
        if (text[i + 1] === expected) {
          mathDelim = null;
          mathStart = -1;
          i += 2;
          continue;
        }
      } else if (ch === "$" && (i === 0 || text[i - 1] !== "\\")) {
        const isDouble = text[i + 1] === "$";
        if (mathDelim === null) {
          mathDelim = isDouble ? "$$" : "$";
          mathStart = i;
          i += isDouble ? 2 : 1;
          continue;
        }
        if (mathDelim === "$$" && isDouble) {
          mathDelim = null;
          mathStart = -1;
          i += 2;
          continue;
        }
        if (mathDelim === "$" && !isDouble) {
          mathDelim = null;
          mathStart = -1;
          i += 1;
          continue;
        }
      }
    }

    i += 1;
  }

  // If a delimiter was left unclosed near the tail (e.g., mid-token LaTeX),
  // hold right before it. Cap holdback so a stray currency `$` never stalls forever.
  if (mathDelim !== null && mathStart >= 0) {
    if (text.length - mathStart <= MAX_MATH_HOLDBACK_CHARS) {
      return mathStart;
    }
  }
  return text.length;
}

/**
 * Pure adaptive velocity step (grapheme/code-point count) for 60fps smooth streaming.
 */
export function computePacerStep(
  currentFloat: number,
  targetCount: number,
  dtSeconds: number,
  completed: boolean,
): number {
  if (targetCount <= currentFloat) return targetCount;
  const dt = Math.min(0.05, Math.max(0.004, dtSeconds));
  const backlog = targetCount - currentFloat;

  let charsPerSecond: number;
  if (completed) {
    charsPerSecond = Math.max(58, backlog / 0.18);
  } else if (backlog <= 8) {
    charsPerSecond = 28 + backlog * 2.5;
  } else if (backlog <= 24) {
    charsPerSecond = 48 + (backlog - 8) * 3.0;
  } else {
    charsPerSecond = 96 + (backlog - 24) * 3.5;
  }

  return Math.min(targetCount, currentFloat + charsPerSecond * dt);
}

/**
 * Splits off up to `tailSize` trailing plain-text code points for the soft
 * ink-fade effect, refusing to split inside math delimiters, escapes, or line breaks.
 */
export function splitInkTail(
  text: string,
  tailSize = 3,
): { head: string; tail: string[] } {
  if (!text || tailSize <= 0) return { head: text, tail: [] };
  const chars = Array.from(text);
  const last = chars[chars.length - 1];
  if (last === "$" || last === "\\" || last === "`" || last === "\n") {
    return { head: text, tail: [] };
  }

  const tail: string[] = [];
  for (let i = chars.length - 1; i >= 0 && tail.length < tailSize; i -= 1) {
    const ch = chars[i];
    if (
      ch === "$" ||
      ch === "\\" ||
      ch === "`" ||
      ch === "\n" ||
      ch === "\r"
    ) {
      break;
    }
    tail.unshift(ch);
  }

  if (tail.length === 0) return { head: text, tail: [] };
  const head = chars.slice(0, chars.length - tail.length).join("");
  return { head, tail };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface SmoothStreamingInput {
  requestId: number;
  text: string;
  streaming: boolean;
  completed: boolean;
  academic: boolean;
}

export interface SmoothStreamingState {
  displayedText: string;
  isActivelyTyping: boolean;
}

/**
 * Smooths bursty local/API streaming chunks into a 60fps liquid-ink flow.
 * - Non-streaming results render immediately with zero delay.
 * - On the initial 3.5s promotion into streaming, all already-accumulated safe
 *   text appears immediately with the Paper Unfurl; subsequent tokens glide in
 *   via requestAnimationFrame.
 * - When streaming completes, remaining buffered characters glide cleanly to
 *   the end (~180ms) without snapping.
 */
export function useSmoothStreamingText({
  requestId,
  text,
  streaming,
  completed,
  academic,
}: SmoothStreamingInput): SmoothStreamingState {
  const safeText = streaming ? text.slice(0, safeStreamingCutoff(text, academic)) : text;
  const safeChars = Array.from(safeText);
  const targetCount = safeChars.length;

  const sessionRef = useRef<{
    requestId: number;
    hasStreamed: boolean;
    floatPos: number;
    lastFrameAt: number;
  }>({
    requestId,
    hasStreamed: streaming,
    floatPos: targetCount,
    lastFrameAt: 0,
  });

  const [displayedCount, setDisplayedCount] = useState<number>(targetCount);

  // Synchronously handle new request IDs or first streaming activation so the
  // initial unfurl frame already contains the buffered prefix cleanly.
  if (sessionRef.current.requestId !== requestId) {
    sessionRef.current = {
      requestId,
      hasStreamed: streaming,
      floatPos: targetCount,
      lastFrameAt: 0,
    };
    if (displayedCount !== targetCount) {
      setDisplayedCount(targetCount);
    }
  } else if (streaming && !sessionRef.current.hasStreamed) {
    sessionRef.current.hasStreamed = true;
    sessionRef.current.floatPos = targetCount;
    if (displayedCount !== targetCount) {
      setDisplayedCount(targetCount);
    }
  } else if (!sessionRef.current.hasStreamed && displayedCount !== targetCount) {
    sessionRef.current.floatPos = targetCount;
    setDisplayedCount(targetCount);
  }

  const reduced = prefersReducedMotion();
  const shouldPace =
    !reduced &&
    sessionRef.current.hasStreamed &&
    (streaming || (completed && displayedCount < targetCount));

  useEffect(() => {
    if (!shouldPace) {
      if (displayedCount !== targetCount) {
        sessionRef.current.floatPos = targetCount;
        setDisplayedCount(targetCount);
      }
      return;
    }

    if (displayedCount >= targetCount) {
      sessionRef.current.floatPos = targetCount;
      return;
    }

    let frame = 0;
    let cancelled = false;
    sessionRef.current.lastFrameAt = performance.now();

    const tick = (now: number) => {
      if (cancelled) return;
      const dt = (now - sessionRef.current.lastFrameAt) / 1000;
      sessionRef.current.lastFrameAt = now;
      const nextFloat = computePacerStep(
        sessionRef.current.floatPos,
        targetCount,
        dt,
        completed && !streaming,
      );
      sessionRef.current.floatPos = nextFloat;
      const nextCount = Math.floor(nextFloat);
      setDisplayedCount((prev) => (nextCount !== prev ? nextCount : prev));
      if (nextCount < targetCount) {
        frame = window.requestAnimationFrame(tick);
      }
    };

    frame = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [shouldPace, targetCount, completed, streaming, displayedCount]);

  if (!shouldPace) {
    return {
      displayedText: safeText,
      isActivelyTyping: false,
    };
  }

  const clampedCount = Math.min(displayedCount, targetCount);
  return {
    displayedText:
      clampedCount >= targetCount
        ? safeText
        : safeChars.slice(0, clampedCount).join(""),
    isActivelyTyping: streaming || clampedCount < targetCount,
  };
}
