import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  getUiLanguage,
  onUiLanguageChanged,
  uiCopy,
  type UiLanguage,
} from "../shared/i18n";
import type { TranslationMode } from "../shared/types";

import "./selectionButton.css";

function normalizeMode(value?: string | null): TranslationMode {
  return value === "academic" ? "academic" : "conversational";
}

function PrismSparkMark({ mode }: { mode: TranslationMode }) {
  const isStudy = mode === "academic";
  return (
    <svg
      className="selection-button-mark"
      viewBox="0 0 64 64"
      width={24}
      height={24}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id="prism-main-fill"
          x1="10"
          y1="14"
          x2="48"
          y2="54"
          gradientUnits="userSpaceOnUse"
        >
          {isStudy ? (
            <>
              <stop offset="0%" stopColor="#B8ACEE" />
              <stop offset="46%" stopColor="#7568B2" />
              <stop offset="100%" stopColor="#4B7E80" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#72C9B0" />
              <stop offset="46%" stopColor="#49948B" />
              <stop offset="100%" stopColor="#5E5496" />
            </>
          )}
        </linearGradient>
        <linearGradient
          id="prism-facet-light"
          x1="28"
          y1="15"
          x2="28"
          y2="35"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.72" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.06" />
        </linearGradient>
        <linearGradient
          id="prism-mini-fill"
          x1="42"
          y1="7"
          x2="57"
          y2="23"
          gradientUnits="userSpaceOnUse"
        >
          {isStudy ? (
            <>
              <stop offset="0%" stopColor="#9EDCC4" />
              <stop offset="100%" stopColor="#4A8E84" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#CFC6F6" />
              <stop offset="100%" stopColor="#6D61A8" />
            </>
          )}
        </linearGradient>
      </defs>

      <g className="prism-main">
        <path
          d="M28 15C29.9 26.8 35.2 32.1 47 34C35.2 35.9 29.9 41.2 28 53C26.1 41.2 20.8 35.9 9 34C20.8 32.1 26.1 26.8 28 15Z"
          fill="url(#prism-main-fill)"
          stroke="#FFFFFF"
          strokeOpacity="0.32"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
        <path
          className="prism-facet"
          d="M28 16.5C26.5 25.4 22.4 30.2 13.8 33.6L28 34V16.5Z"
          fill="url(#prism-facet-light)"
        />
        <circle
          className="prism-core"
          cx="28"
          cy="34"
          r="2.8"
          fill="#FFFFFF"
          fillOpacity="0.58"
        />
      </g>

      <g className="prism-mini">
        <path
          d="M50 7C50.9 12.1 52.9 14.1 58 15C52.9 15.9 50.9 17.9 50 23C49.1 17.9 47.1 15.9 42 15C47.1 14.1 49.1 12.1 50 7Z"
          fill="url(#prism-mini-fill)"
          stroke="#FFFFFF"
          strokeOpacity="0.28"
          strokeWidth="0.7"
          strokeLinejoin="round"
        />
        <circle
          className="prism-mini-core"
          cx="50"
          cy="15"
          r="1.35"
          fill="#FFFFFF"
          fillOpacity="0.48"
        />
      </g>
    </svg>
  );
}

export function SelectionButton() {
  const translatingRef = useRef(false);
  const [visible, setVisible] = useState(true);
  const [bloomKey, setBloomKey] = useState(0);
  const [language, setLanguage] = useState<UiLanguage>("zh-CN");
  const [mode, setMode] = useState<TranslationMode>("conversational");
  const revision = useRef(0);

  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];

    void getUiLanguage()
      .then((lang) => {
        if (!disposed) setLanguage(lang);
      })
      .catch(() => {});

    void invoke<{ mode?: string }>("get_model_config")
      .then((cfg) => {
        if (!disposed && cfg?.mode) setMode(normalizeMode(cfg.mode));
      })
      .catch(() => {});

    void onUiLanguageChanged((lang) => {
      if (!disposed) setLanguage(lang);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisteners.push(stop);
      })
      .catch(() => {});

    void listen<string>("translation-mode-changed", ({ payload }) => {
      if (!disposed) setMode(normalizeMode(payload));
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisteners.push(stop);
      })
      .catch(() => {});

    void listen<{ mode?: string }>("model-backend-changed", ({ payload }) => {
      if (!disposed && payload?.mode) setMode(normalizeMode(payload.mode));
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisteners.push(stop);
      })
      .catch(() => {});

    void listen<{ revision: number; visible: boolean }>(
      "selection-button-visibility",
      ({ payload }) => {
        if (disposed || payload.revision <= revision.current) return;
        revision.current = payload.revision;
        setVisible(payload.visible);
        if (payload.visible) {
          setBloomKey(payload.revision);
        }
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlisteners.push(stop);
      })
      .catch((error) =>
        console.error("[Translay] selection visibility listener failed", error),
      );

    return () => {
      disposed = true;
      for (const stop of unlisteners) {
        stop();
      }
    };
  }, []);

  const translateSelection = () => {
    if (translatingRef.current) return;
    translatingRef.current = true;
    void invoke<boolean>("translate_detected_selection")
      .catch((error) => {
        console.error("[Translay] selection button trigger failed", error);
      })
      .finally(() => {
        translatingRef.current = false;
      });
  };

  const label = uiCopy(language).selectionButton.label;

  return (
    <main
      className="selection-button-shell"
      data-visible={visible}
      data-mode={mode}
    >
      <button
        key={bloomKey}
        className="selection-button"
        type="button"
        aria-label={label}
        title={label}
        onClick={translateSelection}
        onContextMenu={(event) => event.preventDefault()}
      >
        <PrismSparkMark mode={mode} />
      </button>
    </main>
  );
}
