import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { UiLanguage } from "./types";

export type { UiLanguage } from "./types";

export function normalizeUiLanguage(value?: string | null): UiLanguage {
  return value === "en" ? "en" : "zh-CN";
}

export function nextUiLanguage(language: UiLanguage): UiLanguage {
  return language === "en" ? "zh-CN" : "en";
}

export function getUiLanguage(): Promise<UiLanguage> {
  return invoke<UiLanguage>("get_ui_language").then(normalizeUiLanguage);
}

export function onUiLanguageChanged(
  handler: (language: UiLanguage) => void,
): Promise<UnlistenFn> {
  return listen<UiLanguage>("ui-language-changed", ({ payload }) =>
    handler(normalizeUiLanguage(payload)),
  );
}

export const zhCopy = {
  overlay: {
    ariaLabel: "翻译浮层",
    ariaResult: "翻译结果",
    ariaNotice: "翻译提示",
    ariaToneNote: "语气说明",
    statusNotice: "提示",
    statusReading: "读取中",
    statusLoadingModel: "加载模型中",
    statusThinking: "思考中",
    statusTranslating: "翻译中",
    statusStillTranslating: "仍在翻译",
    statusDaily: "日常",
    statusStudy: "学习",
    statusFailed: "翻译未完成",
    statusDisconnected: "未连接",
    statusWaiting: "等待",
    statusUnread: "未读取",
    contentSelectText: "请先选择文字",
    contentReading: "正在读取所选文字…",
    contentLoadingModel: "正在拉起本地模型…",
    contentThinking: "正在思考…",
    contentGenerating: "正在生成译文…",
    contentRetry: "请重新选择文字后再试",
    contentWaiting: "在其他应用中选中文字，然后按 Ctrl+Shift+T",
    ipcFailed: "界面通信未连接，请重新启动 Translay",
    retryFailed: "重新翻译失败，请稍后重试",
    modeSwitchFailed: "切换模式重译失败，请稍后重试",
    explainOpenAria: "查看详细解释",
    explainCloseAria: "收起详细解释",
    explainTitle: "详细解释",
    pinAria: "固定浮层",
    unpinAria: "取消固定浮层",
    pinTitle: "固定浮层",
    unpinTitle: "取消固定",
    copyAria: "复制译文",
    copiedAria: "已复制",
    copyFailedAria: "复制失败",
    closeAria: "关闭翻译",
    closeTitle: "关闭",
    retryAria: "重新翻译",
    retryTitle: "重试翻译",
    switchModeAria: (current: string, next: string) =>
      `当前为${current}，点击切换为${next}模式重译`,
    switchModeTitle: (next: string) => `点击切换为「${next}」重译`,
  },
  explanation: {
    ariaLabel: "详细解释",
    title: "详细解释",
    generating: "详细解释 · 生成中",
    keyConcepts: "关键概念",
    caveatHeading: "补充说明",
    copyAria: "复制详细解释",
    copyTitle: "复制解释",
    copied: "已复制",
    copyFailed: "复制失败",
    closeAria: "关闭详细解释",
    closeTitle: "收起详细解释",
    loading: "正在理解选中内容，请稍候…",
    loadingLonger: "仍在生成解释，可随时关闭",
    fallbackError: "暂时无法生成解释",
    retryAria: "重新生成解释",
    retryTitle: "重新解释",
  },
  trayMenu: {
    modesAria: "翻译模式",
    daily: "日常",
    study: "学习",
    selectionIcon: "划词图标",
    languageButton: "中文",
    languageTitle: "点击切换为 English",
    settings: "配置",
    quit: "退出",
    modelDisabledTitle: "请先在配置中完成另一模型的设置",
  },
  selectionButton: {
    label: "翻译选中文字",
  },
  settings: {
    navAria: "设置分类",
    translation: "翻译",
    model: "模型",
    translationSubtitle: "选择使用场景与模型思考方式",
    activeUsing: (summary: string) => `当前使用 ${summary}`,
    modelLoading: "模型配置加载中",
    modelUnconfigured: "未配置模型",
    minimize: "最小化",
    close: "关闭",
    modeTitle: "使用模式",
    modeSubtitle: "选择适合当前内容的翻译方式",
    daily: "日常",
    dailyDesc: "网页、消息与常用词句的快速翻译",
    study: "学习",
    studyDesc: "结合上下文理解论文、教材与专业内容",
    reasoningTitle: "翻译思考",
    reasoningSuffix: "；详细解释会单独优先使用思考模式。",
    languageLabel: "界面语言",
    languageColon: "：",
    languageValue: "中文",
    languageSwitchHint: "点击切换为 English",
    modelSourceTitle: "模型来源",
    modelSourceDesc: "选择后立即切换当前模型来源",
    sourceLocal: "本地",
    sourceApi: "API",
    sourceLocalActiveAria: "当前正在使用本地模型",
    sourceLocalSwitchAria: "切换到本地模型",
    sourceApiActiveAria: "当前正在使用在线 API",
    sourceApiSwitchAria: "切换到在线 API",
    sourceGroupAria: (backend: "local" | "api") =>
      `当前正在使用${backend === "local" ? "本地模型" : "在线 API"}`,
    sourceUnsavedLocalTitle: "切换到本地模型；当前未保存的修改不会应用",
    sourceUnsavedApiTitle: "切换到在线 API；当前未保存的修改不会应用",
    quickConfig: "快速配置",
    quickConfigAria: "快速切换模型服务配置",
    portalApiName: "官方 API 平台",
    portalDocsName: "官方配置文档",
    presetAria: (label: string, portal: string) =>
      `${label}：左键应用预设，右键打开${portal}`,
    presetTitle: (label: string, portal: string) =>
      `左键应用 ${label} 预设 · 右键打开${portal}`,
    openPortal: (label: string, portal: string) => `打开 ${label} ${portal}`,
    baseUrl: "服务地址",
    modelName: "模型名称",
    modelPlaceholderLocal: "例如 qwen3:8b",
    modelPlaceholderApi: "例如模型服务提供的 model id",
    savedKeyFallback: (label: string) => `已保存 ${label}`,
    credentialEditAria: (hint: string) => `${hint}，点击修改`,
    credentialEditPrompt: (label: string) => `点击修改 ${label}`,
    apiKeyPlaceholderNew: (label: string) => `输入新的 ${label}`,
    apiKeyPlaceholder: (label: string) => `输入 ${label}`,
    remove: "移除",
    removeAria: (label: string) => `移除 ${label}`,
    removeTitle: (label: string) => `移除已保存的 ${label}`,
    timeout: "超时时间",
    seconds: (n: number) => `${n} 秒`,
    secondsUnit: "秒",
    testLabel: "测试",
    testWorkingAria: "正在测试连接",
    testIdleAria: "测试连接",
    testRetryAria: "重新测试连接",
    saveLabel: "保存",
    savingLabel: "保存中",
    savedLabel: "已保存",
    saveWorkingAria: "正在保存当前配置",
    savedAria: "当前配置已保存",
    saveAria: "保存当前配置",
    switchingSource: "正在切换模型来源…",
    switchedSource: (backend: "local" | "api", discarded: boolean) => {
      const name = backend === "local" ? "本地模型" : "API";
      return discarded
        ? `已切换至${name}，未保存的修改未应用`
        : `已切换至${name}`;
    },
    openedPortal: (label: string, isApi: boolean) =>
      `已在默认浏览器打开 ${label}${isApi ? " API 平台" : " 配置文档"}`,
    clearedApiKey: "已移除当前服务的 API Key",
    connecting: "正在连接…",
    connectedMs: (ms: number) => `连接成功 · ${ms} ms`,
    connectionFailedEmpty: "连接失败，未收到可用的错误信息",
    connectionFailedPrefix: "连接失败 · ",
    connectionFailedHint: (hint: string, detail: string) =>
      `连接失败 · ${hint}（${detail}）`,
    httpHints: {
      "401": "认证未通过，请检查 API Key",
      "403": "服务拒绝访问，请检查模型权限",
      "404": "服务地址或模型不存在，请检查配置",
      "408": "服务响应超时",
      "429": "请求受限，请稍后再试",
      server: "服务端暂时无法处理请求",
    },
    networkHints: {
      ECONNREFUSED: "服务拒绝连接，请确认服务已启动及地址正确",
      ENOTFOUND: "无法解析服务地址，请检查地址与网络",
      ETIMEDOUT: "连接超时，请检查服务与网络",
    },
    reasoning: {
      exactOn: "当前模型支持按开关启用思考",
      exactLowOn: "当前模型已开启轻度思考（low）",
      exactOff: "当前模型已关闭思考，将优先快速响应",
      minimumOn: "当前模型已使用适中的思考强度",
      minimumOff: "该模型不能完全关闭，已降至最低思考",
      minimumLowOff: "该模型不能完全关闭，已降至最低档（low）",
      minimumMediumOn: "当前模型已开启中档思考（medium）",
      minimumHighOn: "该模型不支持中档，已开启高档思考（high）",
      studyHighOn: "学习模式已开启高档思考（high）",
      fixed: "该模型固定启用思考，无法通过接口关闭",
      unavailable: "该模型没有可用的思考控制，将保持默认行为",
      autoOn: "将自动匹配模型的思考能力",
      autoOff: "将尝试关闭思考，不兼容时保持模型默认行为",
    },
    llama: {
      toolbarTitle: "本地 llama.cpp",
      toolbarDesc: "选择模型文件或目录，自动保存并按需拉起",
      engineLabel: "引擎",
      engineDetected: (accel: string) => (accel ? `${accel} · 已检测` : "已检测"),
      engineMissing: "未检测到 llama-server.exe",
      engineCustomMissing: "指定的引擎文件不存在",
      pickEngineTip: "选择 llama-server.exe",
      modelLabel: "模型",
      modelEmpty: "拖入 .gguf 文件或目录，或点击右侧图标",
      pickFileTip: "选择单个 .gguf 文件",
      pickDirTip: "选择模型目录（自动扫描）",
      rescanTip: "重新扫描目录",
      scanningDir: "正在扫描目录中的模型…",
      scanningSummary: "正在扫描…",
      dirSummary: (count: number) => `${count} 个可用模型`,
      dirEmpty: "此目录下未找到有效的 .gguf 模型",
      ignoredAux: (count: number, first?: string) =>
        first
          ? `已自动忽略 ${count} 个辅助文件（${first}）`
          : `已自动忽略 ${count} 个辅助文件`,
      runningTag: "运行中",
      shardsTag: (count: number) => `${count} 分片`,
      reasoningTag: "推理",
      advancedLabel: "高级",
      gpuLabel: "GPU 卸载",
      gpuAll: "全部 GPU",
      gpuCpu: "仅 CPU",
      gpuCustom: "自定义",
      gpuLayersUnit: "层",
      ctxLabel: "上下文长度",
      ctxRecommended: "4096 (推荐)",
      idleLabel: "空闲释放显存",
      idleNever: "不自动释放",
      idleMinutes: (minutes: number) => `${minutes} 分钟`,
      argsLabel: "附加参数",
      argsPlaceholder: "例如 --flash-attn on",
      advSummary: (gpuLayers: number, ctxSize: number, idleMinutes: number) => {
        const gpu =
          gpuLayers < 0
            ? "全部 GPU"
            : gpuLayers === 0
              ? "仅 CPU"
              : `${gpuLayers} 层 GPU`;
        const ctx =
          ctxSize % 1024 === 0 ? `${ctxSize / 1024}K` : String(ctxSize);
        const idle = idleMinutes === 0 ? "不自动释放" : `${idleMinutes} 分钟释放`;
        return `${gpu} · ${ctx} · ${idle}`;
      },
      startButton: "启动模型",
      loadingButton: "加载中…",
      stopButton: "停止模型",
      restartButton: "重启生效",
      retryButton: "重试启动",
      cancelTitle: "点击取消加载",
      autoSaved: "已自动保存",
      rescanned: (count: number) => `扫描完成 · 找到 ${count} 个模型`,
      stoppedFeedback: "已停止并释放显存",
      startedFeedback: (port?: number | null) =>
        port ? `模型已就绪 · 127.0.0.1:${port}` : "模型已就绪",
      pendingModelNotice: (running: string, next: string) =>
        `后台仍在运行 ${running}，点击「重启生效」或下次划词时自动切换至 ${next}`,
      pendingConfigNotice:
        "运行参数已更改，点击「重启生效」或下次划词时自动应用",
      oomActionHalf: "改为 24 层 GPU",
      oomActionCpu: "改为仅 CPU",
      statusUnconfigured: "未选择本地模型",
      statusStopped: (name: string) => `未启动 · ${name}`,
      statusStarting: (name: string) => `正在加载模型 · ${name}…`,
      statusRunning: (name: string, accel: string, port?: number | null) =>
        [
          `运行中 · ${name}`,
          accel || null,
          port ? `127.0.0.1:${port}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      statusPending: (running: string, next: string) =>
        `运行中 (${running}) · 待切换至 ${next}`,
      statusError: "启动失败",
      pickerGroupAria: "选择模型文件或目录",
    },
  },
};

export type UiCopy = typeof zhCopy;

export const enCopy: UiCopy = {
  overlay: {
    ariaLabel: "Translation overlay",
    ariaResult: "Translation result",
    ariaNotice: "Translation notice",
    ariaToneNote: "Tone note",
    statusNotice: "Notice",
    statusReading: "Reading",
    statusLoadingModel: "Loading model",
    statusThinking: "Thinking",
    statusTranslating: "Translating",
    statusStillTranslating: "Still translating",
    statusDaily: "Daily",
    statusStudy: "Study",
    statusFailed: "Failed",
    statusDisconnected: "Disconnected",
    statusWaiting: "Waiting",
    statusUnread: "Unread",
    contentSelectText: "Select text first",
    contentReading: "Reading selected text…",
    contentLoadingModel: "Starting local model…",
    contentThinking: "Thinking…",
    contentGenerating: "Generating translation…",
    contentRetry: "Select text again and retry",
    contentWaiting: "Select text in any app and press Ctrl+Shift+T",
    ipcFailed: "Overlay IPC disconnected. Restart Translay.",
    retryFailed: "Retry failed. Please try again.",
    modeSwitchFailed: "Could not retranslate in the selected mode.",
    explainOpenAria: "Show detailed explanation",
    explainCloseAria: "Collapse detailed explanation",
    explainTitle: "Explain",
    pinAria: "Pin overlay",
    unpinAria: "Unpin overlay",
    pinTitle: "Pin",
    unpinTitle: "Unpin",
    copyAria: "Copy translation",
    copiedAria: "Copied",
    copyFailedAria: "Copy failed",
    closeAria: "Close overlay",
    closeTitle: "Close",
    retryAria: "Retry translation",
    retryTitle: "Retry",
    switchModeAria: (current: string, next: string) =>
      `Current mode: ${current}. Click to retranslate in ${next} mode`,
    switchModeTitle: (next: string) => `Switch to ${next} and retranslate`,
  },
  explanation: {
    ariaLabel: "Detailed explanation",
    title: "Explanation",
    generating: "Explanation · Generating",
    keyConcepts: "Key Concepts",
    caveatHeading: "Note",
    copyAria: "Copy explanation",
    copyTitle: "Copy",
    copied: "Copied",
    copyFailed: "Copy failed",
    closeAria: "Close explanation",
    closeTitle: "Collapse",
    loading: "Analyzing selected text…",
    loadingLonger: "Still generating explanation…",
    fallbackError: "Unable to generate explanation",
    retryAria: "Retry explanation",
    retryTitle: "Retry",
  },
  trayMenu: {
    modesAria: "Translation mode",
    daily: "Daily",
    study: "Study",
    selectionIcon: "Selection Icon",
    languageButton: "English",
    languageTitle: "Click to switch to 中文",
    settings: "Settings",
    quit: "Quit",
    modelDisabledTitle: "Configure the other model in Settings first",
  },
  selectionButton: {
    label: "Translate selected text",
  },
  settings: {
    navAria: "Settings sections",
    translation: "Translation",
    model: "Model",
    translationSubtitle: "Choose reading mode and reasoning behavior",
    activeUsing: (summary: string) => `Active: ${summary}`,
    modelLoading: "Loading configuration…",
    modelUnconfigured: "No model configured",
    minimize: "Minimize",
    close: "Close",
    modeTitle: "Mode",
    modeSubtitle: "Pick the translation style for your current reading",
    daily: "Daily",
    dailyDesc: "Fast translation for web pages, messages, and phrases",
    study: "Study",
    studyDesc: "Context-aware translation for papers and technical reading",
    reasoningTitle: "Thinking",
    reasoningSuffix: "; detailed explanations always prefer thinking.",
    languageLabel: "Language",
    languageColon: ": ",
    languageValue: "English",
    languageSwitchHint: "Click to switch to 中文",
    modelSourceTitle: "Model Source",
    modelSourceDesc: "Switches the active model source immediately",
    sourceLocal: "Local",
    sourceApi: "API",
    sourceLocalActiveAria: "Using local model",
    sourceLocalSwitchAria: "Switch to local model",
    sourceApiActiveAria: "Using online API",
    sourceApiSwitchAria: "Switch to online API",
    sourceGroupAria: (backend: "local" | "api") =>
      backend === "local" ? "Using local model" : "Using online API",
    sourceUnsavedLocalTitle:
      "Switch to local model; unsaved edits will not be applied",
    sourceUnsavedApiTitle:
      "Switch to online API; unsaved edits will not be applied",
    quickConfig: "Presets",
    quickConfigAria: "Quick provider presets",
    portalApiName: "API portal",
    portalDocsName: "setup docs",
    presetAria: (label: string, portal: string) =>
      `${label}: left-click to apply preset, right-click to open ${portal}`,
    presetTitle: (label: string, portal: string) =>
      `Left-click to apply ${label} · Right-click to open ${portal}`,
    openPortal: (label: string, portal: string) => `Open ${label} ${portal}`,
    baseUrl: "Base URL",
    modelName: "Model",
    modelPlaceholderLocal: "e.g. qwen3:8b",
    modelPlaceholderApi: "e.g. provider model ID",
    savedKeyFallback: (label: string) => `Saved ${label}`,
    credentialEditAria: (hint: string) => `${hint}, click to edit`,
    credentialEditPrompt: (label: string) => `Click to edit ${label}`,
    apiKeyPlaceholderNew: (label: string) => `Enter new ${label}`,
    apiKeyPlaceholder: (label: string) => `Enter ${label}`,
    remove: "Remove",
    removeAria: (label: string) => `Remove ${label}`,
    removeTitle: (label: string) => `Remove saved ${label}`,
    timeout: "Timeout",
    seconds: (n: number) => `${n} s`,
    secondsUnit: "s",
    testLabel: "Test",
    testWorkingAria: "Testing connection",
    testIdleAria: "Test connection",
    testRetryAria: "Retest connection",
    saveLabel: "Save",
    savingLabel: "Saving",
    savedLabel: "Saved",
    saveWorkingAria: "Saving configuration",
    savedAria: "Configuration saved",
    saveAria: "Save configuration",
    switchingSource: "Switching model source…",
    switchedSource: (backend: "local" | "api", discarded: boolean) => {
      const name = backend === "local" ? "Local" : "API";
      return discarded
        ? `Switched to ${name}; unsaved edits were discarded`
        : `Switched to ${name}`;
    },
    openedPortal: (label: string, isApi: boolean) =>
      `Opened ${label} ${isApi ? "API portal" : "docs"} in browser`,
    clearedApiKey: "Removed API key for this provider",
    connecting: "Connecting…",
    connectedMs: (ms: number) => `Connected · ${ms} ms`,
    connectionFailedEmpty: "Connection failed with no diagnostic detail",
    connectionFailedPrefix: "Failed · ",
    connectionFailedHint: (hint: string, detail: string) =>
      `Failed · ${hint} (${detail})`,
    httpHints: {
      "401": "Authentication failed — check your API key",
      "403": "Access denied — check account or model permissions",
      "404": "Endpoint or model not found — check configuration",
      "408": "Request timed out",
      "429": "Rate limited — try again shortly",
      server: "Provider temporarily unavailable",
    },
    networkHints: {
      ECONNREFUSED: "Connection refused — check that the service is running",
      ENOTFOUND: "Could not resolve host — check URL and network",
      ETIMEDOUT: "Connection timed out — check service and network",
    },
    reasoning: {
      exactOn: "Thinking enabled for this model",
      exactLowOn: "Light thinking enabled (low)",
      exactOff: "Thinking disabled for faster responses",
      minimumOn: "Using balanced thinking effort",
      minimumOff: "Model cannot fully disable thinking; set to minimum",
      minimumLowOff: "Cannot disable thinking; set to minimum (low)",
      minimumMediumOn: "Medium thinking enabled (medium)",
      minimumHighOn: "No medium tier available; high thinking enabled (high)",
      studyHighOn: "Study mode: high thinking enabled (high)",
      fixed: "This model always thinks and cannot disable it via API",
      unavailable: "No thinking control available; using model default",
      autoOn: "Automatically matches model thinking capabilities",
      autoOff: "Attempts to disable thinking when supported",
    },
    llama: {
      toolbarTitle: "Native llama.cpp",
      toolbarDesc: "Pick a GGUF file or folder — auto-saved, starts on demand",
      engineLabel: "Engine",
      engineDetected: (accel: string) => (accel ? `${accel} · Found` : "Found"),
      engineMissing: "llama-server.exe not found",
      engineCustomMissing: "Configured engine not found",
      pickEngineTip: "Select llama-server.exe",
      modelLabel: "Model",
      modelEmpty: "Drop a .gguf file or folder, or use icons →",
      pickFileTip: "Pick a single .gguf file",
      pickDirTip: "Pick a models folder (auto-scan)",
      rescanTip: "Rescan folder",
      scanningDir: "Scanning folder for models…",
      scanningSummary: "Scanning…",
      dirSummary: (count: number) =>
        `${count} ${count === 1 ? "model" : "models"}`,
      dirEmpty: "No valid .gguf models found in this folder",
      ignoredAux: (count: number, first?: string) =>
        first
          ? `Ignored ${count} auxiliary file${count === 1 ? "" : "s"} (${first})`
          : `Ignored ${count} auxiliary file${count === 1 ? "" : "s"}`,
      runningTag: "Active",
      shardsTag: (count: number) => `${count} shards`,
      reasoningTag: "Reasoning",
      advancedLabel: "Advanced",
      gpuLabel: "GPU Offload",
      gpuAll: "All GPU",
      gpuCpu: "CPU Only",
      gpuCustom: "Custom",
      gpuLayersUnit: "layers",
      ctxLabel: "Context Size",
      ctxRecommended: "4096 (Rec)",
      idleLabel: "Idle Unload",
      idleNever: "Keep loaded",
      idleMinutes: (minutes: number) => `${minutes} min`,
      argsLabel: "Extra Args",
      argsPlaceholder: "e.g. --flash-attn on",
      advSummary: (gpuLayers: number, ctxSize: number, idleMinutes: number) => {
        const gpu =
          gpuLayers < 0
            ? "All GPU"
            : gpuLayers === 0
              ? "CPU Only"
              : `${gpuLayers} GPU layers`;
        const ctx =
          ctxSize % 1024 === 0 ? `${ctxSize / 1024}K` : String(ctxSize);
        const idle = idleMinutes === 0 ? "Keep loaded" : `${idleMinutes}m unload`;
        return `${gpu} · ${ctx} · ${idle}`;
      },
      startButton: "Start Model",
      loadingButton: "Loading…",
      stopButton: "Stop Model",
      restartButton: "Apply & Restart",
      retryButton: "Retry Start",
      cancelTitle: "Click to cancel loading",
      autoSaved: "Auto-saved",
      rescanned: (count: number) => `Scanned · ${count} models`,
      stoppedFeedback: "Stopped · VRAM released",
      startedFeedback: (port?: number | null) =>
        port ? `Ready · 127.0.0.1:${port}` : "Model ready",
      pendingModelNotice: (running: string, next: string) =>
        `${running} is still loaded. Click "Apply & Restart" or switch automatically on next translation.`,
      pendingConfigNotice:
        "Launch settings changed. Click \"Apply & Restart\" or apply on next translation.",
      oomActionHalf: "Use 24 GPU layers",
      oomActionCpu: "Use CPU only",
      statusUnconfigured: "No local model selected",
      statusStopped: (name: string) => `Stopped · ${name}`,
      statusStarting: (name: string) => `Loading · ${name}…`,
      statusRunning: (name: string, accel: string, port?: number | null) =>
        [
          `Running · ${name}`,
          accel || null,
          port ? `127.0.0.1:${port}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      statusPending: (running: string, next: string) =>
        `Running (${running}) · Pending ${next}`,
      statusError: "Start failed",
      pickerGroupAria: "Choose model file or folder",
    },
  },
};

export function uiCopy(language: UiLanguage = "zh-CN") {
  return language === "en" ? enCopy : zhCopy;
}

export function presetDisplayLabel(
  id: string,
  fallback: string,
  language: UiLanguage = "zh-CN",
): string {
  if (language === "en") {
    if (id === "zhipu") return "Zhipu AI";
    if (id === "moonshot") return "Moonshot";
  }
  return fallback;
}
