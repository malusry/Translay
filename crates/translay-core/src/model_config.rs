use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::{Arc, RwLock},
};

use serde::{Deserialize, Serialize};

use crate::{gguf::GgufReasoningProfile, translation::TranslationMode};

pub const MODEL_CONFIG_FILENAME: &str = "model-config.json";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub enum UiLanguage {
    #[default]
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en")]
    En,
}

impl UiLanguage {
    pub fn is_english(self) -> bool {
        matches!(self, Self::En)
    }

    pub fn toggle(self) -> Self {
        match self {
            Self::ZhCn => Self::En,
            Self::En => Self::ZhCn,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelBackend {
    #[default]
    Local,
    Api,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointConfig {
    pub base_url: String,
    pub model: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalModelSourceKind {
    #[default]
    None,
    File,
    Directory,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLlamaConfig {
    /// Empty means auto-detect `llama-server.exe` from PATH or standard folders.
    #[serde(default)]
    pub server_path: String,
    #[serde(default)]
    pub source_kind: LocalModelSourceKind,
    /// Single `.gguf` path in `File` mode, or directory path in `Directory` mode.
    #[serde(default)]
    pub source_path: String,
    /// Active `.gguf` launch target (equals `source_path` in `File` mode, or selected model in `Directory` mode).
    #[serde(default)]
    pub selected_model_path: String,
    /// `-1` = offload all layers to GPU (default), `0` = CPU only, `>0` = explicit layer count.
    #[serde(default = "default_llama_gpu_layers")]
    pub gpu_layers: i32,
    /// Context length in tokens (`4096` default).
    #[serde(default = "default_llama_ctx_size")]
    pub ctx_size: u32,
    /// `0` = keep model loaded until stopped/exited (default); `>0` = idle minutes before unloading.
    #[serde(default)]
    pub idle_unload_minutes: u32,
    /// Optional additional CLI arguments forwarded to `llama-server`.
    #[serde(default)]
    pub extra_args: String,
}

impl Default for LocalLlamaConfig {
    fn default() -> Self {
        Self {
            server_path: String::new(),
            source_kind: LocalModelSourceKind::None,
            source_path: String::new(),
            selected_model_path: String::new(),
            gpu_layers: default_llama_gpu_layers(),
            ctx_size: default_llama_ctx_size(),
            idle_unload_minutes: 0,
            extra_args: String::new(),
        }
    }
}

fn default_llama_gpu_layers() -> i32 {
    -1
}

fn default_llama_ctx_size() -> u32 {
    4096
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelConfig {
    pub backend: ModelBackend,
    pub mode: TranslationMode,
    #[serde(default)]
    pub language: UiLanguage,
    #[serde(default = "selection_icon_enabled_by_default")]
    pub selection_icon_enabled: bool,
    #[serde(default)]
    pub reasoning_enabled: bool,
    pub local: EndpointConfig,
    #[serde(default)]
    pub local_llama: LocalLlamaConfig,
    pub api: EndpointConfig,
    #[serde(default)]
    pub local_models: BTreeMap<String, String>,
    #[serde(default)]
    pub api_models: BTreeMap<String, String>,
    pub timeout_seconds: u64,
    /// Runtime-probed chat-template reasoning profile for the active native GGUF model.
    /// Never serialized to disk; attached when resolving the local llama-server target.
    #[serde(skip)]
    pub local_reasoning_profile: Option<GgufReasoningProfile>,
}

impl Default for ModelConfig {
    fn default() -> Self {
        Self {
            backend: ModelBackend::Local,
            mode: TranslationMode::Conversational,
            language: UiLanguage::ZhCn,
            selection_icon_enabled: true,
            reasoning_enabled: false,
            local: EndpointConfig {
                base_url: "http://127.0.0.1:11434/v1".to_owned(),
                model: String::new(),
            },
            local_llama: LocalLlamaConfig::default(),
            api: EndpointConfig {
                base_url: "https://api.openai.com/v1".to_owned(),
                model: String::new(),
            },
            local_models: BTreeMap::new(),
            api_models: BTreeMap::new(),
            timeout_seconds: 60,
            local_reasoning_profile: None,
        }
    }
}

impl ModelConfig {
    pub fn has_native_llama_model(&self) -> bool {
        !self.local_llama.selected_model_path.trim().is_empty()
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveModelConfig {
    pub backend: ModelBackend,
    pub mode: TranslationMode,
    #[serde(default)]
    pub language: UiLanguage,
    pub reasoning_enabled: bool,
    pub local: EndpointConfig,
    #[serde(default)]
    pub local_llama: Option<LocalLlamaConfig>,
    pub api: EndpointConfig,
    pub timeout_seconds: u64,
    pub api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub has_api_key: bool,
    pub api_key_hint: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelConfigView {
    #[serde(flatten)]
    pub config: ModelConfig,
    pub has_api_key: bool,
    pub api_key_hint: Option<String>,
}

#[derive(Clone)]
pub struct ModelConfigStore {
    path: PathBuf,
    inner: Arc<RwLock<ModelConfig>>,
}

impl ModelConfigStore {
    #[cfg(debug_assertions)]
    pub fn isolated_for_acceptance(path: PathBuf, config: ModelConfig) -> Result<Self, String> {
        let store = Self {
            path,
            inner: Arc::new(RwLock::new(config.clone())),
        };
        store.write_config(&config)?;
        Ok(store)
    }
    pub fn load_from_path(path: PathBuf) -> Result<Self, String> {
        let mut config = if path.exists() {
            let bytes = fs::read(&path).map_err(|error| format!("无法读取模型配置：{error}"))?;
            serde_json::from_slice(&bytes).map_err(|error| format!("模型配置格式无效：{error}"))?
        } else {
            ModelConfig::default()
        };
        // Each new process starts enabled; tray toggles still apply for the current session.
        config.selection_icon_enabled = true;
        remember_local_model(&mut config);
        remember_api_model(&mut config);
        Ok(Self {
            path,
            inner: Arc::new(RwLock::new(config)),
        })
    }

    pub fn get(&self) -> ModelConfig {
        self.inner
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn save(&self, config: ModelConfig) -> Result<(), String> {
        validate_config(&config)?;
        self.persist(config)
    }

    pub fn select_backend(&self, backend: ModelBackend) -> Result<ModelConfig, String> {
        let mut config = self.get();
        if config.backend == backend {
            return Ok(config);
        }
        config.backend = backend;
        validate_config_without_active_model(&config)?;
        self.persist(config)?;
        Ok(self.get())
    }

    pub fn set_selection_icon_enabled(&self, enabled: bool) -> Result<(), String> {
        let mut current = self
            .inner
            .write()
            .unwrap_or_else(|error| error.into_inner());
        if current.selection_icon_enabled == enabled {
            return Ok(());
        }
        let mut next = current.clone();
        next.selection_icon_enabled = enabled;
        self.write_config(&next)?;
        *current = next;
        Ok(())
    }

    /// Menu mode changes are allowed before a model has been configured.
    pub fn set_mode(&self, mode: TranslationMode) -> Result<(), String> {
        let mut current = self
            .inner
            .write()
            .unwrap_or_else(|error| error.into_inner());
        if current.mode == mode {
            return Ok(());
        }
        let mut next = current.clone();
        next.mode = mode;
        validate_config_without_active_model(&next)?;
        self.write_config(&next)?;
        *current = next;
        Ok(())
    }

    /// UI language switches are allowed before a model has been configured.
    pub fn set_language(&self, language: UiLanguage) -> Result<(), String> {
        let mut current = self
            .inner
            .write()
            .unwrap_or_else(|error| error.into_inner());
        if current.language == language {
            return Ok(());
        }
        let mut next = current.clone();
        next.language = language;
        validate_config_without_active_model(&next)?;
        self.write_config(&next)?;
        *current = next;
        Ok(())
    }

    /// Auto-saves native local `llama.cpp` settings immediately on edit.
    pub fn save_local_llama(
        &self,
        mut local_llama: LocalLlamaConfig,
    ) -> Result<ModelConfig, String> {
        local_llama.server_path = local_llama.server_path.trim().to_owned();
        local_llama.source_path = local_llama.source_path.trim().to_owned();
        local_llama.selected_model_path = local_llama.selected_model_path.trim().to_owned();
        local_llama.extra_args = local_llama.extra_args.trim().to_owned();
        let mut current = self
            .inner
            .write()
            .unwrap_or_else(|error| error.into_inner());
        validate_local_llama_config(&local_llama, current.language)?;
        let mut next = current.clone();
        next.local_llama = local_llama;
        self.write_config(&next)?;
        *current = next.clone();
        Ok(next)
    }

    fn persist(&self, mut config: ModelConfig) -> Result<(), String> {
        let mut current = self
            .inner
            .write()
            .unwrap_or_else(|error| error.into_inner());
        // Settings and mode saves may have been prepared before a tray toggle.
        config.selection_icon_enabled = current.selection_icon_enabled;
        self.write_config(&config)?;
        *current = config;
        Ok(())
    }

    fn write_config(&self, config: &ModelConfig) -> Result<(), String> {
        let data = serde_json::to_vec_pretty(&config)
            .map_err(|error| format!("无法序列化模型配置：{error}"))?;
        fs::write(&self.path, data).map_err(|error| format!("无法保存模型配置：{error}"))?;
        Ok(())
    }
}

fn selection_icon_enabled_by_default() -> bool {
    true
}

pub fn remember_api_model(config: &mut ModelConfig) {
    let model = config.api.model.trim().to_owned();
    if model.is_empty() {
        return;
    }
    if let Some(provider) = api_provider_id(&config.api.base_url) {
        config.api_models.insert(provider.to_owned(), model);
    }
}

pub fn remember_local_model(config: &mut ModelConfig) {
    let model = config.local.model.trim().to_owned();
    if model.is_empty() {
        return;
    }
    if let Some(provider) = local_provider_id(&config.local.base_url) {
        config.local_models.insert(provider.to_owned(), model);
    }
}

fn local_provider_id(base_url: &str) -> Option<&'static str> {
    let url = reqwest::Url::parse(base_url.trim()).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return None;
    }
    match url.port()? {
        11434 => Some("ollama"),
        1234 => Some("lmstudio"),
        1337 => Some("jan"),
        8080 => Some("llamacpp"),
        8000 => Some("vllm"),
        _ => None,
    }
}

fn api_provider_id(base_url: &str) -> Option<&'static str> {
    let host = reqwest::Url::parse(base_url.trim())
        .ok()?
        .host_str()?
        .to_ascii_lowercase();
    match host.as_str() {
        "api.deepseek.com" => Some("deepseek"),
        "api.openai.com" => Some("openai"),
        "api.anthropic.com" => Some("anthropic"),
        "open.bigmodel.cn" => Some("zhipu"),
        "api.moonshot.cn" => Some("moonshot"),
        "generativelanguage.googleapis.com" => Some("gemini"),
        _ => None,
    }
}

pub fn validate_local_llama_config(
    llama: &LocalLlamaConfig,
    language: UiLanguage,
) -> Result<(), String> {
    if llama.gpu_layers < -1 {
        return Err(if language.is_english() {
            "GPU layers must be -1 (all GPU), 0 (CPU only), or a positive number.".to_owned()
        } else {
            "GPU 卸载层数必须为 -1（全部 GPU）、0（仅 CPU）或正整数".to_owned()
        });
    }
    if !(512..=131_072).contains(&llama.ctx_size) {
        return Err(if language.is_english() {
            "Context size must be between 512 and 131072 tokens.".to_owned()
        } else {
            "上下文长度必须在 512 到 131072 之间".to_owned()
        });
    }
    if llama.idle_unload_minutes > 1440 {
        return Err(if language.is_english() {
            "Idle unload minutes cannot exceed 1440.".to_owned()
        } else {
            "空闲自动释放时间不能超过 1440 分钟".to_owned()
        });
    }
    Ok(())
}

pub fn validate_config(config: &ModelConfig) -> Result<(), String> {
    validate_config_without_active_model(config)?;
    match config.backend {
        ModelBackend::Local => {
            if config.local_llama.selected_model_path.trim().is_empty()
                && config.local.model.trim().is_empty()
            {
                return Err(if config.language.is_english() {
                    "Right-click the tray icon to open Settings and select a local GGUF model first."
                        .to_owned()
                } else {
                    "请先右键托盘打开“配置”，在模型页面选择本地 GGUF 模型".to_owned()
                });
            }
        }
        ModelBackend::Api => {
            if config.api.model.trim().is_empty() {
                return Err(if config.language.is_english() {
                    "Right-click the tray icon to open Settings and enter a model name first."
                        .to_owned()
                } else {
                    "请先右键托盘打开“配置”，在模型页面填写模型名称".to_owned()
                });
            }
        }
    }
    Ok(())
}

fn validate_config_without_active_model(config: &ModelConfig) -> Result<(), String> {
    if !(5..=180).contains(&config.timeout_seconds) {
        return Err(if language_is_en(config.language) {
            "Request timeout must be between 5 and 180 seconds.".to_owned()
        } else {
            "请求超时必须在 5 到 180 秒之间".to_owned()
        });
    }
    validate_local_llama_config(&config.local_llama, config.language)?;
    validate_endpoint(&config.local, false, config.language)?;
    validate_endpoint(&config.api, true, config.language)?;
    Ok(())
}

fn language_is_en(language: UiLanguage) -> bool {
    language.is_english()
}

fn validate_endpoint(
    endpoint: &EndpointConfig,
    require_https: bool,
    language: UiLanguage,
) -> Result<(), String> {
    let url = reqwest::Url::parse(endpoint.base_url.trim()).map_err(|_| {
        if language.is_english() {
            "Base URL is not a valid URL.".to_owned()
        } else {
            "服务地址不是有效 URL".to_owned()
        }
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(if language.is_english() {
            "Base URL must use http or https.".to_owned()
        } else {
            "服务地址只支持 http 或 https".to_owned()
        });
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(if language.is_english() {
            "Base URL must not contain a username or password.".to_owned()
        } else {
            "服务地址中不能包含用户名或密码".to_owned()
        });
    }
    let is_loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
    if require_https && url.scheme() != "https" && !is_loopback {
        return Err(if language.is_english() {
            "API services must use HTTPS; HTTP is only allowed for loopback addresses.".to_owned()
        } else {
            "API 服务必须使用 HTTPS；仅本机地址可以使用 HTTP".to_owned()
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicU64, Ordering},
        time::{SystemTime, UNIX_EPOCH},
    };

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

    fn valid() -> ModelConfig {
        ModelConfig {
            local: EndpointConfig {
                base_url: "http://localhost:11434/v1".to_owned(),
                model: "qwen".to_owned(),
            },
            api: EndpointConfig {
                base_url: "https://example.com/v1".to_owned(),
                model: "model".to_owned(),
            },
            ..ModelConfig::default()
        }
    }

    #[test]
    fn default_uses_confirmed_product_terms() {
        assert_eq!(ModelConfig::default().mode, TranslationMode::Conversational);
        assert!(ModelConfig::default().selection_icon_enabled);
    }

    #[test]
    fn validates_local_and_secure_api_endpoints() {
        assert!(validate_config(&valid()).is_ok());
    }

    #[test]
    fn rejects_plain_http_remote_api_with_credentials() {
        let mut config = valid();
        config.api.base_url = "http://user:pass@example.com/v1".to_owned();
        assert!(validate_config(&config).is_err());
    }

    #[test]
    fn source_selection_can_open_an_unconfigured_backend() {
        let root = temporary_test_directory("select-unconfigured-backend");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(MODEL_CONFIG_FILENAME);
        let store = ModelConfigStore {
            path: path.clone(),
            inner: Arc::new(RwLock::new(ModelConfig::default())),
        };

        let selected = store.select_backend(ModelBackend::Api).unwrap();

        assert_eq!(selected.backend, ModelBackend::Api);
        assert!(selected.api.model.is_empty());
        let persisted: ModelConfig = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(persisted.backend, ModelBackend::Api);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn remembers_model_names_for_each_official_api_provider() {
        let mut config = valid();
        config.api.base_url = "https://api.anthropic.com/v1".to_owned();
        config.api.model = "claude-sonnet-5".to_owned();

        remember_api_model(&mut config);

        assert_eq!(
            config.api_models.get("anthropic").map(String::as_str),
            Some("claude-sonnet-5")
        );
    }

    #[test]
    fn remembers_model_names_for_each_local_tool() {
        let mut config = valid();
        config.local.base_url = "http://127.0.0.1:1234/v1".to_owned();
        config.local.model = "qwen3-14b".to_owned();

        remember_local_model(&mut config);

        assert_eq!(
            config.local_models.get("lmstudio").map(String::as_str),
            Some("qwen3-14b")
        );
    }

    #[test]
    fn older_configs_without_api_model_history_still_load() {
        let value = serde_json::json!({
            "backend": "api",
            "mode": "conversational",
            "reasoningEnabled": false,
            "local": { "baseUrl": "http://localhost:11434/v1", "model": "qwen" },
            "api": { "baseUrl": "https://api.openai.com/v1", "model": "gpt-5.6-terra" },
            "timeoutSeconds": 60
        });

        let config: ModelConfig = serde_json::from_value(value).unwrap();

        assert!(config.api_models.is_empty());
        assert!(config.local_models.is_empty());
        assert!(config.selection_icon_enabled);
    }

    #[test]
    fn selection_icon_preference_survives_other_config_saves_within_session() {
        let root = temporary_test_directory("selection-icon-preference");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(MODEL_CONFIG_FILENAME);
        let store = ModelConfigStore {
            path: path.clone(),
            inner: Arc::new(RwLock::new(valid())),
        };
        store.set_selection_icon_enabled(false).unwrap();
        let mut stale_model_edit = valid();
        stale_model_edit.local.model = "new-model".to_owned();
        store.save(stale_model_edit).unwrap();
        let mut mode_edit = store.get();
        mode_edit.mode = TranslationMode::Academic;
        store.save(mode_edit).unwrap();
        store.select_backend(ModelBackend::Api).unwrap();

        let reloaded: ModelConfig = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(!reloaded.selection_icon_enabled);
        assert_eq!(reloaded.local.model, "new-model");
        assert_eq!(reloaded.mode, TranslationMode::Academic);
        assert_eq!(reloaded.backend, ModelBackend::Api);
        assert!(!store.get().selection_icon_enabled);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn startup_enables_selection_icon_without_rewriting_saved_config() {
        let root = temporary_test_directory("selection-icon-startup");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(MODEL_CONFIG_FILENAME);
        let mut saved = valid();
        saved.selection_icon_enabled = false;
        saved.backend = ModelBackend::Api;
        saved.mode = TranslationMode::Academic;
        saved.reasoning_enabled = true;
        saved.timeout_seconds = 90;
        saved.api.base_url = "https://api.anthropic.com/v1".to_owned();
        saved
            .local_models
            .insert("lmstudio".into(), "other-local".into());
        saved.api_models.insert("openai".into(), "other-api".into());
        remember_local_model(&mut saved);
        remember_api_model(&mut saved);
        let original = serde_json::to_vec_pretty(&saved).unwrap();
        fs::write(&path, &original).unwrap();

        let loaded = ModelConfigStore::load_from_path(path.clone())
            .unwrap()
            .get();
        let bytes_after_load = fs::read(&path).unwrap();
        fs::remove_dir_all(root).unwrap();

        saved.selection_icon_enabled = true;
        assert_eq!(loaded, saved);
        assert_eq!(bytes_after_load, original);
    }

    #[test]
    fn startup_without_config_stays_enabled_without_creating_a_file() {
        let root = temporary_test_directory("selection-icon-first-startup");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(MODEL_CONFIG_FILENAME);
        let loaded = ModelConfigStore::load_from_path(path.clone())
            .unwrap()
            .get();
        let file_created = path.exists();
        fs::remove_dir_all(root).unwrap();

        assert_eq!(loaded, ModelConfig::default());
        assert!(!file_created);
    }

    #[test]
    fn startup_keeps_invalid_config_errors_and_contents() {
        let root = temporary_test_directory("selection-icon-invalid-config");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(MODEL_CONFIG_FILENAME);
        let original = b"invalid synthetic configuration";
        fs::write(&path, original).unwrap();
        let result = ModelConfigStore::load_from_path(path.clone());
        let bytes_after_load = fs::read(&path).unwrap();
        fs::remove_dir_all(root).unwrap();

        assert!(matches!(result, Err(error) if error.starts_with("模型配置格式无效：")));
        assert_eq!(bytes_after_load, original);
    }

    #[test]
    fn failed_preference_save_keeps_the_previous_state() {
        let root = temporary_test_directory("selection-icon-write-failure");
        fs::create_dir_all(&root).unwrap();
        let store = ModelConfigStore {
            path: root.clone(), // Writing a file over a directory always fails.
            inner: Arc::new(RwLock::new(valid())),
        };
        assert!(store.set_selection_icon_enabled(false).is_err());
        assert!(store.get().selection_icon_enabled);
        fs::remove_dir_all(root).unwrap();
    }

    fn temporary_test_directory(name: &str) -> PathBuf {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "translay-{name}-{}-{timestamp}-{sequence}",
            std::process::id()
        ))
    }
}
