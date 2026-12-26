use reqwest::Url;
use serde::Serialize;

use crate::{
    gguf::GgufReasoningProfile,
    model_config::{EndpointConfig, ModelBackend, ModelConfig},
    translation::TranslationMode,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ChatTemplateKwargs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_thinking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OpenAiReasoningPolicy {
    pub thinking: Option<ThinkingControl>,
    pub reasoning_effort: Option<&'static str>,
    pub chat_template_kwargs: Option<ChatTemplateKwargs>,
    pub prompt_control: Option<&'static str>,
}

impl OpenAiReasoningPolicy {
    pub fn has_request_control(self) -> bool {
        self.thinking.is_some()
            || self.reasoning_effort.is_some()
            || self.chat_template_kwargs.is_some()
    }

    pub fn without_request_control(self) -> Self {
        Self {
            thinking: None,
            reasoning_effort: None,
            chat_template_kwargs: None,
            ..self
        }
    }

    /// Downgrades a rejected effort/disable control (e.g. `"none"` or `"medium"` on a
    /// strict template) to `"low"` before giving up and stripping controls entirely.
    pub fn fallback_low_effort(self) -> Option<Self> {
        let already_low = self.reasoning_effort == Some("low")
            && self.chat_template_kwargs.is_none_or(|kw| {
                kw.enable_thinking.is_none() && kw.reasoning_effort == Some("low")
            });
        if already_low || !self.has_request_control() {
            return None;
        }
        Some(Self {
            thinking: None,
            reasoning_effort: Some("low"),
            chat_template_kwargs: self.chat_template_kwargs.map(|_| ChatTemplateKwargs {
                enable_thinking: None,
                reasoning_effort: Some("low"),
            }),
            prompt_control: self.prompt_control,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct ThinkingControl {
    #[serde(rename = "type")]
    pub kind: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct AnthropicThinkingControl {
    #[serde(rename = "type")]
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub budget_tokens: Option<u32>,
}

pub fn openai_reasoning_policy(
    config: &ModelConfig,
    endpoint: &EndpointConfig,
) -> OpenAiReasoningPolicy {
    let enabled = config.reasoning_enabled;
    let academic = config.mode == TranslationMode::Academic;
    let model = normalized_model(&endpoint.model);

    // When a native local GGUF model's chat template has been probed, follow its
    // exact declared controls rather than guessing from model names.
    if config.backend == ModelBackend::Local
        && let Some(profile) = config.local_reasoning_profile.as_ref()
    {
        return native_gguf_reasoning_policy(profile, enabled, academic, &model);
    }

    let provider = provider_for(config, endpoint);

    match provider {
        Provider::DeepSeek if is_fixed_reasoning_model(&model) => OpenAiReasoningPolicy::default(),
        Provider::DeepSeek => thinking_type_policy(enabled),
        Provider::Zhipu if zhipu_supports_thinking(&model) => thinking_type_policy(enabled),
        Provider::Zhipu => OpenAiReasoningPolicy::default(),
        Provider::Moonshot => moonshot_policy(enabled, academic, &model),
        Provider::Gemini => gemini_policy(enabled, academic, &model),
        Provider::OpenAi => openai_official_policy(enabled, academic, &model),
        Provider::Ollama => ollama_policy(enabled, academic, &model),
        Provider::Vllm => vllm_policy(enabled, academic, &model),
        Provider::LmStudio => lm_studio_policy(enabled, academic, &model),
        Provider::Generic => generic_compatible_policy(config, enabled, academic, &model),
    }
}

/// Maps the two-state thinking switch and translation mode to a probed GGUF chat template:
/// - OFF (Daily & Study): disables thinking when supported, else uses minimum (`low`).
/// - ON + Daily: disableable models use `low` (or boolean `true`); non-disableable models use `medium` if supported, else `high`.
/// - ON + Study: effort-capable models escalate to `high` (boolean-only models stay `true`).
/// - Fixed or non-reasoning: sends no unsupported control parameters.
pub fn native_gguf_reasoning_policy(
    profile: &GgufReasoningProfile,
    enabled: bool,
    academic: bool,
    model: &str,
) -> OpenAiReasoningPolicy {
    let prompt_control = qwen_prompt_control(enabled, model);

    if profile.can_disable {
        if !enabled {
            if profile.supports_enable_thinking {
                return OpenAiReasoningPolicy {
                    chat_template_kwargs: Some(ChatTemplateKwargs {
                        enable_thinking: Some(false),
                        reasoning_effort: None,
                    }),
                    prompt_control,
                    ..OpenAiReasoningPolicy::default()
                };
            }
            let off = profile.disable_effort_str().unwrap_or("none");
            return OpenAiReasoningPolicy {
                reasoning_effort: Some(off),
                chat_template_kwargs: Some(ChatTemplateKwargs {
                    enable_thinking: None,
                    reasoning_effort: Some(off),
                }),
                prompt_control,
                ..OpenAiReasoningPolicy::default()
            };
        }

        let effort = if academic {
            profile.enabled_effort_for_academic()
        } else {
            profile.enabled_effort_when_disableable()
        };
        return OpenAiReasoningPolicy {
            reasoning_effort: effort,
            chat_template_kwargs: Some(ChatTemplateKwargs {
                enable_thinking: profile.supports_enable_thinking.then_some(true),
                reasoning_effort: effort,
            }),
            prompt_control,
            ..OpenAiReasoningPolicy::default()
        };
    }

    if profile.supports_reasoning_effort {
        let effort = if !enabled {
            profile.minimum_effort().unwrap_or("low")
        } else if academic {
            profile.enabled_effort_for_academic().unwrap_or("high")
        } else {
            profile
                .enabled_effort_when_non_disableable()
                .unwrap_or("high")
        };
        return OpenAiReasoningPolicy {
            reasoning_effort: Some(effort),
            chat_template_kwargs: Some(ChatTemplateKwargs {
                enable_thinking: None,
                reasoning_effort: Some(effort),
            }),
            ..OpenAiReasoningPolicy::default()
        };
    }

    OpenAiReasoningPolicy::default()
}

pub fn anthropic_reasoning_policy(model: &str, enabled: bool) -> Option<AnthropicThinkingControl> {
    if !enabled {
        return None;
    }
    let model = normalized_model(model);
    if is_adaptive_claude(&model) {
        Some(AnthropicThinkingControl {
            kind: "adaptive",
            budget_tokens: None,
        })
    } else if is_extended_thinking_claude(&model) {
        Some(AnthropicThinkingControl {
            kind: "enabled",
            budget_tokens: Some(1024),
        })
    } else {
        None
    }
}

fn thinking_type_policy(enabled: bool) -> OpenAiReasoningPolicy {
    OpenAiReasoningPolicy {
        thinking: Some(ThinkingControl {
            kind: if enabled { "enabled" } else { "disabled" },
        }),
        ..OpenAiReasoningPolicy::default()
    }
}

fn effort_policy(
    enabled: bool,
    disabled_effort: &'static str,
    enabled_effort: &'static str,
    prompt_control: Option<&'static str>,
) -> OpenAiReasoningPolicy {
    OpenAiReasoningPolicy {
        reasoning_effort: Some(if enabled {
            enabled_effort
        } else {
            disabled_effort
        }),
        prompt_control,
        ..OpenAiReasoningPolicy::default()
    }
}

fn moonshot_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    if contains_any(model, &["kimi-k2.5", "kimi-k2.6"]) {
        thinking_type_policy(enabled)
    } else if model.contains("kimi-k3") {
        effort_policy(
            enabled,
            "low",
            if academic { "high" } else { "medium" },
            None,
        )
    } else {
        OpenAiReasoningPolicy::default()
    }
}

fn gemini_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    if model.contains("gemini-2.5") && !model.contains("pro") {
        effort_policy(enabled, "none", if academic { "high" } else { "low" }, None)
    } else if model.contains("gemini-2.5-pro") || model_starts_with_major(model, "gemini-", 3) {
        effort_policy(
            enabled,
            "minimal",
            if academic { "high" } else { "medium" },
            None,
        )
    } else {
        OpenAiReasoningPolicy::default()
    }
}

fn openai_official_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    if model.contains("-pro") {
        OpenAiReasoningPolicy::default()
    } else if model.contains("gpt-oss") {
        effort_policy(
            enabled,
            "low",
            if academic { "high" } else { "medium" },
            None,
        )
    } else if openai_model_supports_none(model) {
        effort_policy(enabled, "none", if academic { "high" } else { "low" }, None)
    } else if is_openai_reasoning_model(model) {
        effort_policy(
            enabled,
            "low",
            if academic { "high" } else { "medium" },
            None,
        )
    } else {
        OpenAiReasoningPolicy::default()
    }
}

fn external_local_effort_policy(
    enabled: bool,
    academic: bool,
    model: &str,
) -> OpenAiReasoningPolicy {
    if is_qwen4_model(model) {
        return effort_policy(enabled, "off", if academic { "high" } else { "low" }, None);
    }
    if is_effort_only_non_disableable(model) || is_fixed_reasoning_model(model) {
        return effort_policy(
            enabled,
            "low",
            if academic { "high" } else { "medium" },
            None,
        );
    }
    effort_policy(
        enabled,
        "none",
        if academic { "high" } else { "low" },
        qwen_prompt_control(enabled, model),
    )
}

fn ollama_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    external_local_effort_policy(enabled, academic, model)
}

fn vllm_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    external_local_effort_policy(enabled, academic, model)
}

fn lm_studio_policy(enabled: bool, academic: bool, model: &str) -> OpenAiReasoningPolicy {
    external_local_effort_policy(enabled, academic, model)
}

fn generic_compatible_policy(
    config: &ModelConfig,
    enabled: bool,
    academic: bool,
    model: &str,
) -> OpenAiReasoningPolicy {
    if config.backend != ModelBackend::Local && !is_recognized_reasoning_model(model) {
        return OpenAiReasoningPolicy::default();
    }

    // Native llama.cpp fallback when no GGUF chat-template profile was probed.
    if config.backend == ModelBackend::Local && config.has_native_llama_model() {
        if is_effort_only_non_disableable(model) {
            let effort = if !enabled {
                "low"
            } else if academic {
                "high"
            } else {
                "medium"
            };
            return OpenAiReasoningPolicy {
                reasoning_effort: Some(effort),
                chat_template_kwargs: Some(ChatTemplateKwargs {
                    enable_thinking: None,
                    reasoning_effort: Some(effort),
                }),
                ..OpenAiReasoningPolicy::default()
            };
        }
        if is_qwen4_model(model) {
            return if enabled {
                let effort = if academic { "high" } else { "low" };
                OpenAiReasoningPolicy {
                    reasoning_effort: Some(effort),
                    chat_template_kwargs: Some(ChatTemplateKwargs {
                        enable_thinking: Some(true),
                        reasoning_effort: Some(effort),
                    }),
                    ..OpenAiReasoningPolicy::default()
                }
            } else {
                OpenAiReasoningPolicy {
                    chat_template_kwargs: Some(ChatTemplateKwargs {
                        enable_thinking: Some(false),
                        reasoning_effort: None,
                    }),
                    ..OpenAiReasoningPolicy::default()
                }
            };
        }
        if is_fixed_reasoning_model(model) {
            return effort_policy(
                enabled,
                "low",
                if academic { "high" } else { "medium" },
                None,
            );
        }
        return OpenAiReasoningPolicy {
            chat_template_kwargs: Some(ChatTemplateKwargs {
                enable_thinking: Some(enabled),
                reasoning_effort: None,
            }),
            prompt_control: qwen_prompt_control(enabled, model),
            ..OpenAiReasoningPolicy::default()
        };
    }

    if is_qwen4_model(model) {
        return effort_policy(enabled, "off", if academic { "high" } else { "low" }, None);
    }
    let non_disableable = is_effort_only_non_disableable(model) || is_fixed_reasoning_model(model);
    let (disabled_effort, enabled_effort) = if non_disableable {
        ("low", if academic { "high" } else { "medium" })
    } else {
        ("none", if academic { "high" } else { "low" })
    };
    effort_policy(
        enabled,
        disabled_effort,
        enabled_effort,
        (config.backend == ModelBackend::Local)
            .then(|| qwen_prompt_control(enabled, model))
            .flatten(),
    )
}

fn qwen_prompt_control(enabled: bool, model: &str) -> Option<&'static str> {
    is_qwen_hybrid_model(model).then_some(if enabled { "/think" } else { "/no_think" })
}

fn normalized_model(model: &str) -> String {
    model.trim().to_ascii_lowercase()
}

fn zhipu_supports_thinking(model: &str) -> bool {
    contains_any(
        model,
        &["glm-4.5", "glm-4.6", "glm-4.7", "glm-5", "glm-6", "glm-z1"],
    )
}

fn is_adaptive_claude(model: &str) -> bool {
    contains_any(
        model,
        &[
            "claude-opus-4-6",
            "claude-sonnet-4-6",
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-haiku-5",
        ],
    )
}

fn is_extended_thinking_claude(model: &str) -> bool {
    contains_any(
        model,
        &[
            "claude-3-7",
            "claude-sonnet-4",
            "claude-opus-4",
            "claude-haiku-4",
        ],
    )
}

fn is_qwen_hybrid_model(model: &str) -> bool {
    contains_any(model, &["qwen3", "qwen-3"])
}

fn is_qwen4_model(model: &str) -> bool {
    contains_any(model, &["qwen4", "qwen-4"])
}

fn is_effort_only_non_disableable(model: &str) -> bool {
    contains_any(model, &["muse-glimmer", "muse_glimmer", "gpt-oss"])
}

fn openai_model_supports_none(model: &str) -> bool {
    if !model.starts_with("gpt-5") || model.contains("gpt-5-pro") {
        return false;
    }
    model
        .strip_prefix("gpt-5.")
        .and_then(|suffix| suffix.split(['-', '_']).next())
        .and_then(|minor| minor.parse::<u32>().ok())
        .is_some_and(|minor| minor >= 1)
}

fn is_openai_reasoning_model(model: &str) -> bool {
    model.starts_with("o1")
        || model.starts_with("o3")
        || model.starts_with("o4")
        || model.starts_with("gpt-5")
        || model.contains("gpt-oss")
}

fn is_fixed_reasoning_model(model: &str) -> bool {
    contains_any(
        model,
        &[
            "gpt-oss",
            "deepseek-r1",
            "deepseek-reasoner",
            "kimi-k2.7-code",
            "kimi-k3",
            "command-a-reasoning",
        ],
    )
}

fn is_recognized_reasoning_model(model: &str) -> bool {
    is_openai_reasoning_model(model)
        || is_qwen_hybrid_model(model)
        || is_qwen4_model(model)
        || is_effort_only_non_disableable(model)
        || contains_any(
            model,
            &[
                "deepseek-r1",
                "deepseek-v3.1",
                "deepseek-v4",
                "deepseek-reasoner",
                "gemma-4",
                "granite-3.2",
                "nemotron",
                "command-a-reasoning",
                "glm-4.5",
                "glm-4.6",
                "glm-4.7",
                "glm-5",
                "kimi-k2.5",
                "kimi-k2.6",
                "kimi-k2.7-code",
                "kimi-k3",
            ],
        )
}

fn model_starts_with_major(model: &str, prefix: &str, minimum: u32) -> bool {
    model
        .strip_prefix(prefix)
        .and_then(|suffix| suffix.split(['.', '-', '_']).next())
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= minimum)
}

fn contains_any(value: &str, candidates: &[&str]) -> bool {
    candidates.iter().any(|candidate| value.contains(candidate))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Provider {
    DeepSeek,
    OpenAi,
    Zhipu,
    Moonshot,
    Gemini,
    Ollama,
    Vllm,
    LmStudio,
    Generic,
}

fn provider_for(config: &ModelConfig, endpoint: &EndpointConfig) -> Provider {
    let Ok(url) = Url::parse(endpoint.base_url.trim()) else {
        return Provider::Generic;
    };
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    match host.as_str() {
        "api.deepseek.com" => Provider::DeepSeek,
        "api.openai.com" => Provider::OpenAi,
        "open.bigmodel.cn" => Provider::Zhipu,
        "api.moonshot.cn" | "api.kimi.com" => Provider::Moonshot,
        "generativelanguage.googleapis.com" => Provider::Gemini,
        _ if config.backend == ModelBackend::Local => {
            let port = url.port_or_known_default();
            if port == Some(11434) || host.contains("ollama") {
                Provider::Ollama
            } else if port == Some(1234) || host.contains("lmstudio") {
                Provider::LmStudio
            } else if port == Some(8000) || host.contains("vllm") {
                Provider::Vllm
            } else {
                Provider::Generic
            }
        }
        _ => Provider::Generic,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn api_config(base_url: &str, model: &str, enabled: bool) -> ModelConfig {
        let mut config = ModelConfig::default();
        config.backend = ModelBackend::Api;
        config.api.base_url = base_url.to_owned();
        config.api.model = model.to_owned();
        config.reasoning_enabled = enabled;
        config
    }

    fn local_config(base_url: &str, model: &str, enabled: bool) -> ModelConfig {
        let mut config = ModelConfig::default();
        config.local.base_url = base_url.to_owned();
        config.local.model = model.to_owned();
        config.reasoning_enabled = enabled;
        config
    }

    fn policy(config: &ModelConfig) -> OpenAiReasoningPolicy {
        let endpoint = match config.backend {
            ModelBackend::Local => &config.local,
            ModelBackend::Api => &config.api,
        };
        openai_reasoning_policy(config, endpoint)
    }

    #[test]
    fn official_thinking_type_providers_use_their_native_switch() {
        for (base_url, model) in [
            ("https://api.deepseek.com", "deepseek-v4-flash"),
            ("https://open.bigmodel.cn/api/paas/v4", "glm-5.2"),
            ("https://api.moonshot.cn/v1", "kimi-k2.6"),
        ] {
            let disabled = policy(&api_config(base_url, model, false));
            let enabled = policy(&api_config(base_url, model, true));
            assert_eq!(disabled.thinking.unwrap().kind, "disabled");
            assert_eq!(enabled.thinking.unwrap().kind, "enabled");
        }
    }

    #[test]
    fn official_openai_distinguishes_none_from_minimum_effort() {
        let modern = policy(&api_config(
            "https://api.openai.com/v1",
            "gpt-5.6-terra",
            false,
        ));
        let legacy = policy(&api_config("https://api.openai.com/v1", "o3", false));
        let fixed = policy(&api_config(
            "https://api.openai.com/v1",
            "gpt-oss-120b",
            false,
        ));
        let pro = policy(&api_config(
            "https://api.openai.com/v1",
            "gpt-5.6-pro",
            false,
        ));
        assert_eq!(modern.reasoning_effort, Some("none"));
        assert_eq!(legacy.reasoning_effort, Some("low"));
        assert_eq!(fixed.reasoning_effort, Some("low"));
        assert!(!pro.has_request_control());
    }

    #[test]
    fn gemini_uses_none_only_for_models_that_can_stop_thinking() {
        let flash = policy(&api_config(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
            false,
        ));
        let pro = policy(&api_config(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-pro",
            false,
        ));
        let gemini_three = policy(&api_config(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-3.6-flash",
            false,
        ));
        assert_eq!(flash.reasoning_effort, Some("none"));
        assert_eq!(pro.reasoning_effort, Some("minimal"));
        assert_eq!(gemini_three.reasoning_effort, Some("minimal"));
    }

    #[test]
    fn ollama_and_vllm_receive_structured_controls() {
        let ollama = policy(&local_config(
            "http://127.0.0.1:11434/v1",
            "qwen3:14b",
            false,
        ));
        let vllm = policy(&local_config(
            "http://127.0.0.1:8000/v1",
            "Qwen/Qwen3-32B",
            true,
        ));
        let muse_off = policy(&local_config(
            "http://127.0.0.1:1234/v1",
            "Muse-Glimmer-1.5-30B",
            false,
        ));
        let muse_on = policy(&local_config(
            "http://127.0.0.1:1234/v1",
            "Muse-Glimmer-1.5-30B",
            true,
        ));
        assert_eq!(ollama.reasoning_effort, Some("none"));
        assert_eq!(ollama.prompt_control, Some("/no_think"));
        assert_eq!(vllm.reasoning_effort, Some("low"));
        assert_eq!(vllm.prompt_control, Some("/think"));
        assert_eq!(muse_off.reasoning_effort, Some("low"));
        assert_eq!(muse_on.reasoning_effort, Some("medium"));
    }

    #[test]
    fn generic_unknown_models_do_not_receive_risky_extra_fields() {
        let config = api_config("https://example.com/v1", "ordinary-chat-model", false);
        assert_eq!(policy(&config), OpenAiReasoningPolicy::default());
    }

    #[test]
    fn anthropic_uses_adaptive_or_budgeted_thinking_by_generation() {
        assert_eq!(
            anthropic_reasoning_policy("claude-sonnet-5", true)
                .unwrap()
                .kind,
            "adaptive"
        );
        assert_eq!(
            anthropic_reasoning_policy("claude-3-7-sonnet-latest", true)
                .unwrap()
                .budget_tokens,
            Some(1024)
        );
        assert!(anthropic_reasoning_policy("claude-sonnet-5", false).is_none());
    }

    #[test]
    fn native_llama_sends_chat_template_enable_thinking_even_for_abliterated_models() {
        let mut config = local_config(
            "http://127.0.0.1:54321/v1",
            "MyCustom-Abliterated-8B qwen3",
            false,
        );
        config.local_llama.selected_model_path =
            r"D:\Models\Qwen\MyCustom-Abliterated-8B-Q4_K_M.gguf".into();

        let off = policy(&config);
        assert_eq!(off.reasoning_effort, None);
        assert_eq!(
            off.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(false),
                reasoning_effort: None,
            })
        );
        assert_eq!(off.prompt_control, Some("/no_think"));

        config.reasoning_enabled = true;
        let on = policy(&config);
        assert_eq!(on.reasoning_effort, None);
        assert_eq!(
            on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(true),
                reasoning_effort: None,
            })
        );
        assert_eq!(on.prompt_control, Some("/think"));

        // Fixed-reasoning models (e.g. DeepSeek-R1) should not force enable_thinking: false.
        config.local.model = "DeepSeek-R1-Distill-Abliterated-7B".into();
        config.reasoning_enabled = false;
        let r1 = policy(&config);
        assert_eq!(r1.reasoning_effort, Some("low"));
        assert_eq!(r1.chat_template_kwargs, None);
    }

    #[test]
    fn probed_gguf_profile_follows_exact_off_low_medium_high_rules() {
        // 1. Qwen 4: can disable, has low/high/xhigh (no medium) -> OFF disables, ON uses low.
        let qwen4_profile = GgufReasoningProfile {
            supports_enable_thinking: true,
            can_disable: true,
            disable_effort: Some("off".into()),
            supports_reasoning_effort: true,
            effort_levels: vec!["low".into(), "high".into(), "xhigh".into()],
            is_fixed_reasoning: false,
        };
        let mut config = local_config(
            "http://127.0.0.1:54321/v1",
            "Qwen4-35B-A3B-Heretic qwen4exp",
            false,
        );
        config.local_llama.selected_model_path = r"D:\Models\Qwen4.gguf".into();
        config.local_reasoning_profile = Some(qwen4_profile);

        let q4_off = policy(&config);
        assert_eq!(q4_off.reasoning_effort, None);
        assert_eq!(
            q4_off.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(false),
                reasoning_effort: None,
            })
        );
        assert_eq!(q4_off.prompt_control, None);

        config.reasoning_enabled = true;
        let q4_on = policy(&config);
        assert_eq!(q4_on.reasoning_effort, Some("low"));
        assert_eq!(
            q4_on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(true),
                reasoning_effort: Some("low"),
            })
        );

        // Study/Academic mode + ON escalates Qwen 4 to high; Study + OFF still disables.
        config.mode = TranslationMode::Academic;
        let q4_study_on = policy(&config);
        assert_eq!(q4_study_on.reasoning_effort, Some("high"));
        assert_eq!(
            q4_study_on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(true),
                reasoning_effort: Some("high"),
            })
        );
        config.reasoning_enabled = false;
        let q4_study_off = policy(&config);
        assert_eq!(q4_study_off.reasoning_effort, None);
        assert_eq!(
            q4_study_off.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(false),
                reasoning_effort: None,
            })
        );

        // 2. Muse Glimmer 1.5: cannot disable, has low/medium/high/xhigh.
        // Daily: OFF -> low, ON -> medium. Study: OFF -> low, ON -> high.
        config.mode = TranslationMode::Conversational;
        config.local.model = "Muse-Glimmer-1.5-30B muse-glimmer".into();
        config.local_reasoning_profile = Some(GgufReasoningProfile {
            supports_enable_thinking: false,
            can_disable: false,
            disable_effort: None,
            supports_reasoning_effort: true,
            effort_levels: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
            is_fixed_reasoning: false,
        });
        config.reasoning_enabled = false;
        let muse_off = policy(&config);
        assert_eq!(muse_off.reasoning_effort, Some("low"));
        assert_eq!(
            muse_off.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: None,
                reasoning_effort: Some("low"),
            })
        );

        config.reasoning_enabled = true;
        let muse_on = policy(&config);
        assert_eq!(muse_on.reasoning_effort, Some("medium"));
        assert_eq!(
            muse_on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: None,
                reasoning_effort: Some("medium"),
            })
        );

        config.mode = TranslationMode::Academic;
        let muse_study_on = policy(&config);
        assert_eq!(muse_study_on.reasoning_effort, Some("high"));
        assert_eq!(
            muse_study_on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: None,
                reasoning_effort: Some("high"),
            })
        );
        config.reasoning_enabled = false;
        assert_eq!(policy(&config).reasoning_effort, Some("low"));

        // 3. Cannot disable & NO medium (only low/high/xhigh) -> OFF low, Daily/Study ON high.
        config.mode = TranslationMode::Conversational;
        config.local_reasoning_profile = Some(GgufReasoningProfile {
            supports_enable_thinking: false,
            can_disable: false,
            disable_effort: None,
            supports_reasoning_effort: true,
            effort_levels: vec!["low".into(), "high".into(), "xhigh".into()],
            is_fixed_reasoning: false,
        });
        config.reasoning_enabled = false;
        assert_eq!(policy(&config).reasoning_effort, Some("low"));
        config.reasoning_enabled = true;
        assert_eq!(policy(&config).reasoning_effort, Some("high"));
        config.mode = TranslationMode::Academic;
        assert_eq!(policy(&config).reasoning_effort, Some("high"));

        // 4. Pure boolean enable_thinking (Gemma 4 / Nemotron) -> OFF false, ON true, no effort.
        config.local_reasoning_profile = Some(GgufReasoningProfile {
            supports_enable_thinking: true,
            can_disable: true,
            disable_effort: None,
            supports_reasoning_effort: false,
            effort_levels: Vec::new(),
            is_fixed_reasoning: false,
        });
        config.reasoning_enabled = false;
        let gemma_off = policy(&config);
        assert_eq!(gemma_off.reasoning_effort, None);
        assert_eq!(
            gemma_off.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(false),
                reasoning_effort: None,
            })
        );
        config.reasoning_enabled = true;
        let gemma_on = policy(&config);
        assert_eq!(gemma_on.reasoning_effort, None);
        assert_eq!(
            gemma_on.chat_template_kwargs,
            Some(ChatTemplateKwargs {
                enable_thinking: Some(true),
                reasoning_effort: None,
            })
        );
    }
}
