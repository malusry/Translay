import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const styles = readFileSync(new URL("./overlay.css", import.meta.url), "utf8");

function declarationBlock(selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`${escapedSelector}\\s*\\{([^}]+)\\}`));
  if (!match) throw new Error(`Missing CSS rule for ${selector}`);
  return match[1];
}

describe("overlay motion isolation", () => {
  test("the interactive overlay root remains free of visual animation", () => {
    const overlay = declarationBlock(".overlay");
    expect(overlay).not.toContain("animation:");
    expect(overlay).not.toContain("transform:");
    expect(overlay).not.toContain("transition:");
  });

  test("the animated surface never participates in layout or pointer input", () => {
    const surface = declarationBlock(".overlay-surface");
    expect(surface).toContain("position: absolute");
    expect(surface).toContain("pointer-events: none");
  });

  test("materialize motion resizes only the noninteractive visual surface", () => {
    const overlay = declarationBlock(".overlay");
    const surface = declarationBlock(".overlay-surface");
    expect(overlay).not.toContain("clip-path:");
    expect(surface).toContain("transform-origin: 50% 0%");
    expect(styles).toContain("--motion-materialize: 820ms");
    expect(styles).toContain("--motion-delay-content: 220ms");
    expect(styles).toContain("--motion-delay-controls: 320ms");
    expect(styles).toContain("--motion-loading-delay: 200ms");
    expect(styles).toContain("fast-surface-emerge 820ms");
    expect(styles).toContain("fast-content-emerge 540ms");
    expect(styles).toContain("top: var(--motion-origin-top)");
    expect(styles).toContain("left: var(--motion-origin-left)");
    expect(styles).toContain("width: var(--motion-origin-width)");
    expect(styles).toContain("height: var(--motion-origin-height)");
    expect(styles).toContain("width: calc(100% + 2px)");
    expect(styles).toContain("height: calc(100% + 2px)");
    expect(styles).not.toContain("clip-path:");
    expect(styles).toContain(".departing-loading-shell");
    expect(styles).toContain(".motion-preparing .overlay-surface");
    expect(styles).toContain(".motion-revealing .translation");
  });

  test("the final surface uses soft translucent pearlescent light and dark Translay tokens", () => {
    const surface = declarationBlock(".overlay-surface");
    expect(surface).toContain("border: 1px solid var(--overlay-surface-border)");
    expect(surface).toContain("background: var(--overlay-surface-bg)");
    expect(styles).toContain("rgba(252, 254, 253, 0.86)");
    expect(styles).toContain("--overlay-study-surface-bg:");
    expect(styles).toContain("@media (prefers-color-scheme: dark)");
    expect(styles).toContain("rgba(36, 42, 41, 0.86)");
  });

  test("the explanation panel reveals continuously on composited properties", () => {
    const panel = declarationBlock(".explanation-panel");
    const revealing = declarationBlock(".explanation-panel.revealing");
    const content = declarationBlock(
      ".explanation-panel.revealing .explanation-content",
    );

    expect(panel).toContain("will-change: opacity, transform");
    expect(revealing).toContain("explanation-panel-enter 380ms");
    expect(revealing).not.toContain("70ms");
    expect(content).toContain("32ms both");
    expect(styles).not.toContain("explanation-header-enter");
    expect(styles).not.toContain("scale(0.997");
    expect(styles).not.toContain("background-color: rgba(248, 247, 250");
  });

  test("loading uses a restrained dot and dismissal rolls up smoothly", () => {
    expect(styles).toContain(".progress-dot");
    expect(styles).toContain("@keyframes progress-pulse");
    expect(styles).toContain("900ms ease-in-out infinite alternate");
    expect(styles).toContain(".overlay.thinking");
    expect(styles).toContain(".motion-dismissing .overlay-surface");
    expect(styles).toContain("@keyframes surface-anchor-return");
    expect(styles).toContain("@keyframes surface-air-dissolve");
    expect(styles).toContain(
      "content-return 390ms cubic-bezier(0.36, 0.04, 0.22, 1)",
    );
    expect(styles).toContain(
      "controls-return 310ms cubic-bezier(0.36, 0.04, 0.22, 1)",
    );
    expect(styles).toContain("--motion-dismiss: 840ms");
    expect(styles).toContain("--motion-dismiss-visible: 780ms");
    expect(styles).toContain("opacity: 0.84");
    expect(styles).toContain("opacity: 0.62");
    expect(styles).toContain("opacity: 0.36");
    expect(styles).toContain("opacity: 0.16");
    expect(styles).toContain("opacity: 0.06");
    expect(styles).toContain("92% {\n    opacity: 0");
    expect(styles).toContain(
      "transform: translateY(-12px) scaleY(0.42) scaleX(0.945)",
    );
  });
});
