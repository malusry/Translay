use crate::{
    model_config::{EndpointConfig, ModelBackend, ModelConfig, UiLanguage, validate_config},
    reasoning::{
        AnthropicThinkingControl, ChatTemplateKwargs, OpenAiReasoningPolicy, ThinkingControl,
        anthropic_reasoning_policy, openai_reasoning_policy,
    },
};
use reqwest::{Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamChunkEvent<'a> {
    Thinking,
    Text(&'a str),
}

#[derive(Clone, Default)]
pub struct ModelClient {
    client: Client,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub success: bool,
    pub message: String,
    pub elapsed_ms: u128,
}

impl ModelClient {
    pub fn with_client(client: Client) -> Self {
        Self { client }
    }

    pub async fn test_connection_with_config(
        &self,
        config: ModelConfig,
        api_key: Option<String>,
    ) -> ConnectionTestResult {
        let started = Instant::now();
        let language = config.language;
        let result = self
            .send_messages(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "Reply with OK only.".to_owned(),
                }],
                api_key.as_deref(),
            )
            .await;
        ConnectionTestResult {
            success: result.is_ok(),
            message: result
                .map(|_| {
                    if language.is_english() {
                        "Connected, model responded".to_owned()
                    } else {
                        "连接成功，模型已返回响应".to_owned()
                    }
                })
                .unwrap_or_else(|error| error),
            elapsed_ms: started.elapsed().as_millis(),
        }
    }

    pub async fn send_messages_streaming<F>(
        &self,
        config: &ModelConfig,
        messages: Vec<ChatMessage>,
        api_key: Option<&str>,
        mut on_delta: F,
    ) -> Result<String, String>
    where
        F: FnMut(&str),
    {
        self.send_messages_streaming_events(config, messages, api_key, |event| {
            if let StreamChunkEvent::Text(text) = event {
                on_delta(text);
            }
        })
        .await
    }

    pub async fn send_messages_streaming_events<F>(
        &self,
        config: &ModelConfig,
        mut messages: Vec<ChatMessage>,
        api_key: Option<&str>,
        mut on_event: F,
    ) -> Result<String, String>
    where
        F: FnMut(StreamChunkEvent<'_>),
    {
        validate_config(config)?;
        let language = config.language;
        let endpoint = active_endpoint(config);
        let missing_key = || missing_api_key_message(language).to_owned();
        let api_key = if config.backend == ModelBackend::Api {
            Some(
                api_key
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(missing_key)?,
            )
        } else {
            api_key.filter(|value| !value.trim().is_empty())
        };
        if is_anthropic_api(config, endpoint) {
            let api_key = api_key.as_deref().ok_or_else(missing_key)?;
            return self
                .send_anthropic_messages_streaming(
                    config,
                    endpoint,
                    messages,
                    api_key,
                    &mut on_event,
                )
                .await;
        }

        let reasoning = apply_reasoning_policy(config, endpoint, &mut messages);
        let url = chat_completions_url(&endpoint.base_url)?;
        let response = self
            .send_chat_completion_request(
                config,
                endpoint,
                url.clone(),
                &messages,
                api_key.as_deref(),
                reasoning,
                true,
            )
            .await?;
        let response = if response.status().is_success() {
            response
        } else {
            let (mut status, mut body) =
                read_model_response_for(response, config.backend, language).await?;
            let mut recovered = None;
            if should_retry_with_low_effort(status, &body)
                && let Some(low_policy) = reasoning.fallback_low_effort()
            {
                let retry = self
                    .send_chat_completion_request(
                        config,
                        endpoint,
                        url.clone(),
                        &messages,
                        api_key.as_deref(),
                        low_policy,
                        true,
                    )
                    .await?;
                if retry.status().is_success() {
                    recovered = Some(retry);
                } else {
                    (status, body) =
                        read_model_response_for(retry, config.backend, language).await?;
                }
            }
            if let Some(ok) = recovered {
                ok
            } else if reasoning.has_request_control()
                && should_retry_without_reasoning(status, &body)
            {
                let retry = self
                    .send_chat_completion_request(
                        config,
                        endpoint,
                        url,
                        &messages,
                        api_key.as_deref(),
                        reasoning.without_request_control(),
                        true,
                    )
                    .await?;
                if retry.status().is_success() {
                    retry
                } else {
                    let (status, body) =
                        read_model_response_for(retry, config.backend, language).await?;
                    return Err(http_error_message_for(status, &body, language));
                }
            } else {
                return Err(http_error_message_for(status, &body, language));
            }
        };

        if is_json_content_type(&response) {
            let (_, body) = read_model_response_for(response, config.backend, language).await?;
            let output = parse_chat_completion_json(&body, language)?;
            if !output.is_empty() {
                on_event(StreamChunkEvent::Text(&output));
            }
            return Ok(output);
        }

        read_openai_sse_stream(response, config.backend, language, on_event).await
    }

    pub async fn send_messages(
        &self,
        config: &ModelConfig,
        mut messages: Vec<ChatMessage>,
        api_key: Option<&str>,
    ) -> Result<String, String> {
        validate_config(config)?;
        let language = config.language;
        let endpoint = active_endpoint(config);
        let missing_key = || missing_api_key_message(language).to_owned();
        let api_key = if config.backend == ModelBackend::Api {
            Some(
                api_key
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(missing_key)?,
            )
        } else {
            api_key.filter(|value| !value.trim().is_empty())
        };
        if is_anthropic_api(config, endpoint) {
            let api_key = api_key.as_deref().ok_or_else(missing_key)?;
            return self
                .send_anthropic_messages(config, endpoint, messages, api_key)
                .await;
        }

        let reasoning = apply_reasoning_policy(config, endpoint, &mut messages);
        let url = chat_completions_url(&endpoint.base_url)?;
        let (mut status, mut body) = self
            .post_chat_completion(
                config,
                endpoint,
                url.clone(),
                &messages,
                api_key.as_deref(),
                reasoning,
            )
            .await?;
        if !status.is_success()
            && should_retry_with_low_effort(status, &body)
            && let Some(low_policy) = reasoning.fallback_low_effort()
        {
            (status, body) = self
                .post_chat_completion(
                    config,
                    endpoint,
                    url.clone(),
                    &messages,
                    api_key.as_deref(),
                    low_policy,
                )
                .await?;
        }
        if !status.is_success()
            && reasoning.has_request_control()
            && should_retry_without_reasoning(status, &body)
        {
            (status, body) = self
                .post_chat_completion(
                    config,
                    endpoint,
                    url,
                    &messages,
                    api_key.as_deref(),
                    reasoning.without_request_control(),
                )
                .await?;
        }
        if !status.is_success() {
            return Err(http_error_message_for(status, &body, language));
        }
        parse_chat_completion_json(&body, language)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_chat_completion_request(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        url: Url,
        messages: &[ChatMessage],
        api_key: Option<&str>,
        reasoning: OpenAiReasoningPolicy,
        stream: bool,
    ) -> Result<reqwest::Response, String> {
        let mut request = self
            .client
            .post(url)
            .timeout(Duration::from_secs(config.timeout_seconds))
            .json(&ChatCompletionRequest {
                model: endpoint.model.trim(),
                messages,
                stream,
                thinking: reasoning.thinking,
                reasoning_effort: reasoning.reasoning_effort,
                chat_template_kwargs: reasoning.chat_template_kwargs,
            });
        if let Some(api_key) = api_key {
            request = request.bearer_auth(api_key);
        }
        request
            .send()
            .await
            .map_err(|error| request_error_message_for(error, config.backend, config.language))
    }

    async fn post_chat_completion(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        url: Url,
        messages: &[ChatMessage],
        api_key: Option<&str>,
        reasoning: OpenAiReasoningPolicy,
    ) -> Result<(StatusCode, String), String> {
        let response = self
            .send_chat_completion_request(
                config, endpoint, url, messages, api_key, reasoning, false,
            )
            .await?;
        read_model_response_for(response, config.backend, config.language).await
    }

    async fn send_anthropic_messages_streaming<F>(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        messages: Vec<ChatMessage>,
        api_key: &str,
        on_event: &mut F,
    ) -> Result<String, String>
    where
        F: FnMut(StreamChunkEvent<'_>),
    {
        let language = config.language;
        let system = messages
            .iter()
            .filter(|message| message.role == "system")
            .map(|message| message.content.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        let messages = messages
            .into_iter()
            .filter(|message| message.role != "system")
            .collect::<Vec<_>>();
        let url = anthropic_messages_url(&endpoint.base_url)?;
        let thinking = anthropic_reasoning_policy(&endpoint.model, config.reasoning_enabled);
        let mut response = self
            .send_anthropic_request(
                config,
                endpoint,
                url.clone(),
                &messages,
                (!system.is_empty()).then_some(system.as_str()),
                api_key,
                thinking,
                true,
            )
            .await?;
        if !response.status().is_success() {
            let (status, body) =
                read_model_response_for(response, config.backend, language).await?;
            if thinking.is_some() && should_retry_without_reasoning(status, &body) {
                response = self
                    .send_anthropic_request(
                        config,
                        endpoint,
                        url,
                        &messages,
                        (!system.is_empty()).then_some(system.as_str()),
                        api_key,
                        None,
                        true,
                    )
                    .await?;
                if !response.status().is_success() {
                    let (status, body) =
                        read_model_response_for(response, config.backend, language).await?;
                    return Err(http_error_message_for(status, &body, language));
                }
            } else {
                return Err(http_error_message_for(status, &body, language));
            }
        }

        if is_json_content_type(&response) {
            let (_, body) = read_model_response_for(response, config.backend, language).await?;
            let output = parse_anthropic_message_json(&body, language)?;
            if !output.is_empty() {
                on_event(StreamChunkEvent::Text(&output));
            }
            return Ok(output);
        }

        read_anthropic_sse_stream(response, config.backend, language, on_event).await
    }

    async fn send_anthropic_messages(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        messages: Vec<ChatMessage>,
        api_key: &str,
    ) -> Result<String, String> {
        let language = config.language;
        let system = messages
            .iter()
            .filter(|message| message.role == "system")
            .map(|message| message.content.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        let messages = messages
            .into_iter()
            .filter(|message| message.role != "system")
            .collect::<Vec<_>>();
        let url = anthropic_messages_url(&endpoint.base_url)?;
        let thinking = anthropic_reasoning_policy(&endpoint.model, config.reasoning_enabled);
        let (mut status, mut body) = self
            .post_anthropic_messages(
                config,
                endpoint,
                url.clone(),
                &messages,
                (!system.is_empty()).then_some(system.as_str()),
                api_key,
                thinking,
            )
            .await?;
        if thinking.is_some() && should_retry_without_reasoning(status, &body) {
            (status, body) = self
                .post_anthropic_messages(
                    config,
                    endpoint,
                    url,
                    &messages,
                    (!system.is_empty()).then_some(system.as_str()),
                    api_key,
                    None,
                )
                .await?;
        }
        if !status.is_success() {
            return Err(http_error_message_for(status, &body, language));
        }
        parse_anthropic_message_json(&body, language)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_anthropic_request(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        url: Url,
        messages: &[ChatMessage],
        system: Option<&str>,
        api_key: &str,
        thinking: Option<AnthropicThinkingControl>,
        stream: bool,
    ) -> Result<reqwest::Response, String> {
        self.client
            .post(url)
            .timeout(Duration::from_secs(config.timeout_seconds))
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&AnthropicMessageRequest {
                model: endpoint.model.trim(),
                max_tokens: 4096,
                messages,
                system,
                stream,
                thinking,
            })
            .send()
            .await
            .map_err(|error| request_error_message_for(error, config.backend, config.language))
    }

    #[allow(clippy::too_many_arguments)]
    async fn post_anthropic_messages(
        &self,
        config: &ModelConfig,
        endpoint: &EndpointConfig,
        url: Url,
        messages: &[ChatMessage],
        system: Option<&str>,
        api_key: &str,
        thinking: Option<AnthropicThinkingControl>,
    ) -> Result<(StatusCode, String), String> {
        let response = self
            .send_anthropic_request(
                config, endpoint, url, messages, system, api_key, thinking, false,
            )
            .await?;
        read_model_response_for(response, config.backend, config.language).await
    }
}

pub async fn read_model_response(
    response: reqwest::Response,
    backend: ModelBackend,
) -> Result<(StatusCode, String), String> {
    read_model_response_for(response, backend, UiLanguage::ZhCn).await
}

async fn read_model_response_for(
    response: reqwest::Response,
    backend: ModelBackend,
    language: UiLanguage,
) -> Result<(StatusCode, String), String> {
    let status = response.status();
    let body = response.text().await.map_err(|error| {
        if error.is_timeout() {
            timeout_error_message_for(backend, language).to_owned()
        } else {
            interrupted_response_message(language).to_owned()
        }
    })?;
    Ok((status, body))
}

fn is_json_content_type(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().contains("application/json"))
}

fn parse_chat_completion_json(body: &str, language: UiLanguage) -> Result<String, String> {
    let json: serde_json::Value = serde_json::from_str(body).map_err(|_| {
        if language.is_english() {
            "Model returned non-JSON content. Check that the base URL points to an OpenAI-compatible API."
                .to_owned()
        } else {
            "模型返回的内容不是 JSON，请检查服务地址是否指向 OpenAI 兼容接口".to_owned()
        }
    })?;
    if let Some(message) = json
        .get("error")
        .and_then(|error| error.get("message").or(Some(error)))
        .and_then(serde_json::Value::as_str)
    {
        return Err(provider_error_prefix(language, message));
    }
    let completion: ChatCompletionResponse = serde_json::from_value(json).map_err(|_| {
        if language.is_english() {
            "Response is missing choices.message.content. Check OpenAI compatibility.".to_owned()
        } else {
            "模型响应缺少 choices.message.content，请检查模型服务兼容模式".to_owned()
        }
    })?;
    let raw = completion
        .choices
        .into_iter()
        .next()
        .and_then(|choice| choice.message.content)
        .ok_or_else(|| empty_response_message(language).to_owned())?;
    let cleaned = strip_thinking_blocks(&raw);
    if cleaned.trim().is_empty() {
        Err(empty_response_message(language).to_owned())
    } else {
        Ok(cleaned)
    }
}

fn parse_anthropic_message_json(body: &str, language: UiLanguage) -> Result<String, String> {
    let completion: AnthropicMessageResponse = serde_json::from_str(body).map_err(|_| {
        if language.is_english() {
            "Anthropic response is missing content text. Check model name and base URL.".to_owned()
        } else {
            "Anthropic 响应缺少 content 文本，请检查模型名称与服务地址".to_owned()
        }
    })?;
    let output = completion
        .content
        .into_iter()
        .filter(|block| block.kind == "text")
        .filter_map(|block| block.text)
        .collect::<Vec<_>>()
        .join("");
    if output.trim().is_empty() {
        Err(empty_response_message(language).to_owned())
    } else {
        Ok(output)
    }
}

async fn read_openai_sse_stream<F>(
    mut response: reqwest::Response,
    backend: ModelBackend,
    language: UiLanguage,
    mut on_event: F,
) -> Result<String, String>
where
    F: FnMut(StreamChunkEvent<'_>),
{
    let mut buffer = Vec::new();
    let mut raw_fallback = Vec::new();
    let mut accumulated = String::new();
    let mut think_filter = StreamingThinkFilter::default();
    let mut saw_sse_data = false;
    let mut done = false;

    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() {
            timeout_error_message_for(backend, language).to_owned()
        } else {
            interrupted_response_message(language).to_owned()
        }
    })? {
        if !saw_sse_data && raw_fallback.len() < 128 * 1024 {
            raw_fallback.extend_from_slice(&chunk);
        }
        buffer.extend_from_slice(&chunk);
        while let Some(newline) = buffer.iter().position(|&byte| byte == b'\n') {
            let line_bytes: Vec<u8> = buffer.drain(..=newline).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            if process_openai_sse_line(
                &line,
                language,
                &mut think_filter,
                &mut accumulated,
                &mut saw_sse_data,
                &mut on_event,
            )? {
                done = true;
                break;
            }
        }
        if done {
            break;
        }
    }

    if !done && !buffer.is_empty() {
        let line = String::from_utf8_lossy(&buffer);
        let _ = process_openai_sse_line(
            &line,
            language,
            &mut think_filter,
            &mut accumulated,
            &mut saw_sse_data,
            &mut on_event,
        )?;
    }

    let tail = think_filter.finish();
    if !tail.is_empty() {
        accumulated.push_str(&tail);
        on_event(StreamChunkEvent::Text(&tail));
    }

    if !saw_sse_data && accumulated.is_empty() && !raw_fallback.is_empty() {
        let body = String::from_utf8_lossy(&raw_fallback);
        if let Ok(output) = parse_chat_completion_json(&body, language) {
            if !output.is_empty() {
                on_event(StreamChunkEvent::Text(&output));
            }
            return Ok(output);
        }
    }

    let cleaned = strip_thinking_blocks(&accumulated);
    if cleaned.trim().is_empty() {
        Err(empty_response_message(language).to_owned())
    } else {
        Ok(cleaned)
    }
}

fn process_openai_sse_line<F>(
    line: &str,
    language: UiLanguage,
    think_filter: &mut StreamingThinkFilter,
    accumulated: &mut String,
    saw_sse_data: &mut bool,
    on_event: &mut F,
) -> Result<bool, String>
where
    F: FnMut(StreamChunkEvent<'_>),
{
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(false);
    }
    let Some(data) = trimmed.strip_prefix("data:") else {
        return Ok(false);
    };
    *saw_sse_data = true;
    let payload = data.trim();
    if payload.is_empty() {
        return Ok(false);
    }
    if payload == "[DONE]" {
        return Ok(true);
    }
    let json: serde_json::Value = match serde_json::from_str(payload) {
        Ok(value) => value,
        Err(_) => return Ok(false),
    };
    if let Some(message) = json
        .get("error")
        .and_then(|error| error.get("message").or(Some(error)))
        .and_then(serde_json::Value::as_str)
    {
        return Err(provider_error_prefix(language, message));
    }
    let choice = json.get("choices").and_then(|choices| choices.get(0));
    let reasoning_delta = choice
        .and_then(|c| c.get("delta"))
        .and_then(|d| d.get("reasoning_content").or_else(|| d.get("reasoning")))
        .and_then(serde_json::Value::as_str);
    if reasoning_delta.is_some_and(|text| !text.is_empty()) {
        on_event(StreamChunkEvent::Thinking);
    }
    let delta = choice
        .and_then(|choice| {
            choice
                .get("delta")
                .and_then(|delta| delta.get("content"))
                .or_else(|| choice.get("message").and_then(|msg| msg.get("content")))
        })
        .and_then(serde_json::Value::as_str);
    if let Some(text) = delta
        && !text.is_empty()
    {
        let visible = think_filter.push(text);
        if think_filter.is_inside_think() && visible.is_empty() {
            on_event(StreamChunkEvent::Thinking);
        }
        if !visible.is_empty() {
            accumulated.push_str(&visible);
            on_event(StreamChunkEvent::Text(&visible));
        }
    }
    Ok(false)
}

async fn read_anthropic_sse_stream<F>(
    mut response: reqwest::Response,
    backend: ModelBackend,
    language: UiLanguage,
    on_event: &mut F,
) -> Result<String, String>
where
    F: FnMut(StreamChunkEvent<'_>),
{
    let mut buffer = Vec::new();
    let mut raw_fallback = Vec::new();
    let mut accumulated = String::new();
    let mut saw_sse_data = false;
    let mut done = false;

    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() {
            timeout_error_message_for(backend, language).to_owned()
        } else {
            interrupted_response_message(language).to_owned()
        }
    })? {
        if !saw_sse_data && raw_fallback.len() < 128 * 1024 {
            raw_fallback.extend_from_slice(&chunk);
        }
        buffer.extend_from_slice(&chunk);
        while let Some(newline) = buffer.iter().position(|&byte| byte == b'\n') {
            let line_bytes: Vec<u8> = buffer.drain(..=newline).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            if process_anthropic_sse_line(
                &line,
                language,
                &mut accumulated,
                &mut saw_sse_data,
                on_event,
            )? {
                done = true;
                break;
            }
        }
        if done {
            break;
        }
    }

    if !done && !buffer.is_empty() {
        let line = String::from_utf8_lossy(&buffer);
        let _ = process_anthropic_sse_line(
            &line,
            language,
            &mut accumulated,
            &mut saw_sse_data,
            on_event,
        )?;
    }

    if !saw_sse_data && accumulated.is_empty() && !raw_fallback.is_empty() {
        let body = String::from_utf8_lossy(&raw_fallback);
        if let Ok(output) = parse_anthropic_message_json(&body, language) {
            if !output.is_empty() {
                on_event(StreamChunkEvent::Text(&output));
            }
            return Ok(output);
        }
    }

    if accumulated.trim().is_empty() {
        Err(empty_response_message(language).to_owned())
    } else {
        Ok(accumulated)
    }
}

fn process_anthropic_sse_line<F>(
    line: &str,
    language: UiLanguage,
    accumulated: &mut String,
    saw_sse_data: &mut bool,
    on_event: &mut F,
) -> Result<bool, String>
where
    F: FnMut(StreamChunkEvent<'_>),
{
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(false);
    }
    let Some(data) = trimmed.strip_prefix("data:") else {
        return Ok(false);
    };
    *saw_sse_data = true;
    let payload = data.trim();
    if payload.is_empty() {
        return Ok(false);
    }
    let json: serde_json::Value = match serde_json::from_str(payload) {
        Ok(value) => value,
        Err(_) => return Ok(false),
    };
    match json.get("type").and_then(serde_json::Value::as_str) {
        Some("error") => {
            let fallback = if language.is_english() {
                "Anthropic stream failed"
            } else {
                "Anthropic 流式响应失败"
            };
            let message = json
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or(fallback);
            Err(provider_error_prefix(language, message))
        }
        Some("message_stop") => Ok(true),
        Some("content_block_delta") => {
            let delta = json.get("delta");
            match delta.and_then(|d| d.get("type")).and_then(|t| t.as_str()) {
                Some("thinking_delta") => {
                    on_event(StreamChunkEvent::Thinking);
                }
                Some("text_delta") => {
                    if let Some(text) = delta.and_then(|d| d.get("text")).and_then(|t| t.as_str())
                        && !text.is_empty()
                    {
                        accumulated.push_str(text);
                        on_event(StreamChunkEvent::Text(text));
                    }
                }
                _ => {}
            }
            Ok(false)
        }
        _ => Ok(false),
    }
}

pub fn active_endpoint(config: &ModelConfig) -> &EndpointConfig {
    match config.backend {
        ModelBackend::Local => &config.local,
        ModelBackend::Api => &config.api,
    }
}

pub fn apply_reasoning_policy(
    config: &ModelConfig,
    endpoint: &EndpointConfig,
    messages: &mut [ChatMessage],
) -> OpenAiReasoningPolicy {
    let policy = openai_reasoning_policy(config, endpoint);
    let Some(control) = policy.prompt_control else {
        return policy;
    };
    let Some(last_user_message) = messages
        .iter_mut()
        .rev()
        .find(|message| message.role == "user")
    else {
        return policy;
    };
    if !last_user_message.content.contains(control) {
        last_user_message.content.push('\n');
        last_user_message.content.push_str(control);
    }
    policy
}

pub fn is_anthropic_api(config: &ModelConfig, endpoint: &EndpointConfig) -> bool {
    config.backend == ModelBackend::Api
        && Url::parse(endpoint.base_url.trim())
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
            .is_some_and(|host| host.eq_ignore_ascii_case("api.anthropic.com"))
}

pub fn anthropic_messages_url(base_url: &str) -> Result<Url, String> {
    let base = base_url.trim().trim_end_matches('/');
    let parsed = Url::parse(base).ok();
    let value = if base.ends_with("/messages") {
        base.to_owned()
    } else if parsed
        .as_ref()
        .is_some_and(|url| url.path().trim_matches('/').is_empty())
    {
        format!("{base}/v1/messages")
    } else {
        format!("{base}/messages")
    };
    Url::parse(&value).map_err(|_| "无法构建 Anthropic Messages 地址".to_owned())
}

pub fn chat_completions_url(base_url: &str) -> Result<Url, String> {
    let base = base_url.trim().trim_end_matches('/');
    let parsed = Url::parse(base).ok();
    let value = if base.ends_with("/chat/completions") {
        base.to_owned()
    } else if parsed.as_ref().is_some_and(|url| {
        url.host_str()
            .is_some_and(|host| host.eq_ignore_ascii_case("api.deepseek.com"))
            && url.path().trim_matches('/').is_empty()
    }) {
        format!("{base}/chat/completions")
    } else if parsed
        .as_ref()
        .is_some_and(|url| url.path().trim_matches('/').is_empty())
    {
        format!("{base}/v1/chat/completions")
    } else {
        format!("{base}/chat/completions")
    };
    Url::parse(&value).map_err(|_| "无法构建 Chat Completions 地址".to_owned())
}

fn missing_api_key_message(language: UiLanguage) -> &'static str {
    if language.is_english() {
        "API key not saved. Open Settings → Model to add one."
    } else {
        "尚未保存 API Key，请打开“配置”中的模型页面"
    }
}

fn interrupted_response_message(language: UiLanguage) -> &'static str {
    if language.is_english() {
        "Model response was interrupted. Please try again."
    } else {
        "模型响应接收中断，请重试"
    }
}

fn empty_response_message(language: UiLanguage) -> &'static str {
    if language.is_english() {
        "No usable text in model response."
    } else {
        "模型响应中没有可用文本"
    }
}

fn provider_error_prefix(language: UiLanguage, message: &str) -> String {
    if language.is_english() {
        format!("Provider error: {message}")
    } else {
        format!("模型服务错误：{message}")
    }
}

pub fn request_error_message(error: reqwest::Error, backend: ModelBackend) -> String {
    request_error_message_for(error, backend, UiLanguage::ZhCn)
}

pub fn request_error_message_for(
    error: reqwest::Error,
    backend: ModelBackend,
    language: UiLanguage,
) -> String {
    if error.is_timeout() {
        timeout_error_message_for(backend, language).to_owned()
    } else if error.is_connect() {
        connect_error_message_for(backend, language).to_owned()
    } else if language.is_english() {
        "Model request failed. Check the service and try again.".to_owned()
    } else {
        "模型请求未完成，请检查服务后重试".to_owned()
    }
}

pub fn timeout_error_message(backend: ModelBackend) -> &'static str {
    timeout_error_message_for(backend, UiLanguage::ZhCn)
}

pub fn timeout_error_message_for(backend: ModelBackend, language: UiLanguage) -> &'static str {
    match (backend, language) {
        (ModelBackend::Local, UiLanguage::En) => "Connection timed out. Check your local service.",
        (ModelBackend::Api, UiLanguage::En) => "Connection timed out. Please try again later.",
        (ModelBackend::Local, UiLanguage::ZhCn) => "连接超时，请检查本地服务",
        (ModelBackend::Api, UiLanguage::ZhCn) => "连接超时，请稍后重试",
    }
}

pub fn connect_error_message(backend: ModelBackend) -> &'static str {
    connect_error_message_for(backend, UiLanguage::ZhCn)
}

pub fn connect_error_message_for(backend: ModelBackend, language: UiLanguage) -> &'static str {
    match (backend, language) {
        (ModelBackend::Local, UiLanguage::En) => "Connection failed. Start your local model.",
        (ModelBackend::Api, UiLanguage::En) => "Connection failed. Check network or base URL.",
        (ModelBackend::Local, UiLanguage::ZhCn) => "连接失败，请启动本地模型",
        (ModelBackend::Api, UiLanguage::ZhCn) => "连接失败，请检查网络或地址",
    }
}

pub fn http_error_message(status: StatusCode, body: &str) -> String {
    http_error_message_for(status, body, UiLanguage::ZhCn)
}

pub fn http_error_message_for(status: StatusCode, body: &str, language: UiLanguage) -> String {
    // Inspect only error fields. Never expose raw HTML/JSON or a provider's
    // echoed prompt, URL or credentials in the reading overlay.
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let error = parsed.as_ref().map(|v| v.get("error").unwrap_or(v));
    let field = |name: &str| {
        error
            .and_then(|v| v.get(name))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    let code = field("code");
    let kind = field("type");
    let message = field("message");
    let is_code = |values: &[&str]| values.iter().any(|v| code == *v || kind == *v);
    let en = language.is_english();
    if status == StatusCode::UNAUTHORIZED {
        return if en {
            "Authentication failed. Check your API key in Settings.".to_owned()
        } else {
            "身份验证失败，请在配置中检查 API Key".to_owned()
        };
    }
    if status == StatusCode::FORBIDDEN {
        return if en {
            "Access denied. Check your account or model permissions.".to_owned()
        } else {
            "服务拒绝访问，请检查账户或模型权限".to_owned()
        };
    }
    if status.is_server_error() {
        return if en {
            format!(
                "Model service temporarily unavailable (HTTP {}).",
                status.as_u16()
            )
        } else {
            format!("模型服务暂时不可用，请稍后重试（HTTP {}）", status.as_u16())
        };
    }
    if status == StatusCode::PAYMENT_REQUIRED
        || (status.is_client_error()
            && is_code(&[
                "insufficient_quota",
                "insufficient_balance",
                "credit_balance_too_low",
                "billing_hard_limit_reached",
            ]))
    {
        return if en {
            "Insufficient account balance or quota. Check your provider account.".to_owned()
        } else {
            "账户余额或可用额度不足，请在模型服务商处检查".to_owned()
        };
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return if en {
            "Rate limit reached. Please try again later.".to_owned()
        } else {
            "请求过于频繁或已达速率限制，请稍后重试".to_owned()
        };
    }
    if status == StatusCode::REQUEST_TIMEOUT {
        return if en {
            "Model service timed out. Please try again later.".to_owned()
        } else {
            "模型服务等待超时，请稍后重试".to_owned()
        };
    }
    if status == StatusCode::PAYLOAD_TOO_LARGE
        || (status == StatusCode::BAD_REQUEST
            && (is_code(&["context_length_exceeded"])
                || message.contains("exceeds the maximum context length")
                || message.contains("exceeds the context window")))
    {
        return if en {
            "Selection exceeds the model's context length. Select a shorter passage.".to_owned()
        } else {
            "内容超过模型可处理长度，请缩小选取范围后重试".to_owned()
        };
    }
    if status.is_client_error() && is_code(&["model_not_found", "model_not_available"]) {
        return if en {
            "Model not found or unavailable. Check the model name and permissions.".to_owned()
        } else {
            "模型不存在或当前账户不可用，请在配置中检查模型名称与权限".to_owned()
        };
    }
    match status {
        StatusCode::NOT_FOUND => if en {
            "Model or endpoint not found. Check model name and base URL."
        } else {
            "找不到模型或服务接口，请在配置中检查模型名称与地址"
        }
        .to_owned(),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => if en {
            "Request rejected by provider. Check model and API compatibility."
        } else {
            "模型服务不接受当前请求，请在配置中检查模型与服务是否兼容"
        }
        .to_owned(),
        _ => {
            if en {
                format!("Provider returned an error (HTTP {}).", status.as_u16())
            } else {
                format!(
                    "模型服务返回异常，请检查服务状态（HTTP {}）",
                    status.as_u16()
                )
            }
        }
    }
}

pub fn should_retry_with_low_effort(status: StatusCode, body: &str) -> bool {
    if !matches!(
        status,
        StatusCode::BAD_REQUEST
            | StatusCode::UNPROCESSABLE_ENTITY
            | StatusCode::INTERNAL_SERVER_ERROR
    ) {
        return false;
    }
    let body = body.to_ascii_lowercase();
    body.contains("unsupported reasoning_effort")
        || body.contains("unsupported reasoning effort")
        || body.contains("unexpected reasoning_effort")
        || body.contains("unexpected reasoning effort")
        || body.contains("invalid reasoning_effort")
        || body.contains("invalid reasoning effort")
        || body.contains("conflicting thinking")
        || body.contains("reasoning_effort_rejected")
}

pub fn should_retry_without_reasoning(status: StatusCode, body: &str) -> bool {
    if !matches!(
        status,
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
    ) {
        return false;
    }
    let body = body.to_ascii_lowercase();
    body.contains("reasoning")
        || body.contains("thinking")
        || body.contains("chat_template_kwargs")
        || body.contains("unknown field")
        || body.contains("unexpected field")
        || body.contains("extra inputs")
        || body.contains("not permitted")
}

const THINK_TAG_PAIRS: &[(&str, &str)] = &[("<think>", "</think>"), ("<thought>", "</thought>")];

/// Strips inline `<think>...</think>` and `<thought>...</thought>` blocks (and
/// handles chat templates that pre-fill `<think>` in the prompt so only a closing
/// `</think>` appears in the completion).
pub fn strip_thinking_blocks(text: &str) -> String {
    let mut filter = StreamingThinkFilter::default();
    let mut out = filter.push(text);
    out.push_str(&filter.finish());
    strip_unmatched_closing_think(&out)
}

fn strip_unmatched_closing_think(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    for &(_, close) in THINK_TAG_PAIRS {
        if let Some(pos) = lower.rfind(close) {
            let after = text[pos + close.len()..].trim_start_matches(['\r', '\n', ' ', '\t']);
            if !after.is_empty() {
                return after.to_owned();
            }
        }
    }
    text.to_owned()
}

/// Incremental SSE filter that strips `<think>...</think>` and `<thought>...</thought>`
/// even when tags are split across arbitrary UTF-8 chunk boundaries, while leaving
/// ordinary `<` expressions (e.g. `a < b`) untouched.
#[derive(Default)]
struct StreamingThinkFilter {
    pending: String,
    inside_close_tag: Option<&'static str>,
    trim_leading_after_close: bool,
}

impl StreamingThinkFilter {
    fn is_inside_think(&self) -> bool {
        self.inside_close_tag.is_some()
    }

    fn push(&mut self, chunk: &str) -> String {
        self.pending.push_str(chunk);
        let mut output = String::new();

        loop {
            if let Some(close_tag) = self.inside_close_tag {
                let lower = self.pending.to_ascii_lowercase();
                if let Some(end_idx) = lower.find(close_tag) {
                    self.pending.drain(..end_idx + close_tag.len());
                    self.inside_close_tag = None;
                    self.trim_leading_after_close = true;
                    continue;
                }
                // Keep only enough tail bytes to recognize a closing tag split across chunks.
                let keep = close_tag.len().saturating_sub(1);
                if self.pending.len() > keep {
                    let mut cut = self.pending.len() - keep;
                    while cut > 0 && !self.pending.is_char_boundary(cut) {
                        cut -= 1;
                    }
                    self.pending.drain(..cut);
                }
                break;
            }

            if self.trim_leading_after_close {
                let trimmed_len = self
                    .pending
                    .bytes()
                    .take_while(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
                    .count();
                if trimmed_len > 0 {
                    self.pending.drain(..trimmed_len);
                }
                if self.pending.is_empty() {
                    break;
                }
                self.trim_leading_after_close = false;
            }

            let lower = self.pending.to_ascii_lowercase();
            let earliest_open = THINK_TAG_PAIRS
                .iter()
                .filter_map(|&(open, close)| lower.find(open).map(|pos| (pos, open.len(), close)))
                .min_by_key(|&(pos, _, _)| pos);

            if let Some((pos, open_len, close_tag)) = earliest_open {
                if pos > 0 {
                    output.push_str(&self.pending[..pos]);
                }
                self.pending.drain(..pos + open_len);
                self.inside_close_tag = Some(close_tag);
                continue;
            }

            // Hold any trailing partial opening tag prefix (`<`, `<t`, `<think`, etc.).
            let hold = trailing_open_tag_prefix_len(&lower);
            let flush_len = self.pending.len() - hold;
            if flush_len > 0 {
                output.push_str(&self.pending[..flush_len]);
                self.pending.drain(..flush_len);
            }
            break;
        }

        output
    }

    fn finish(mut self) -> String {
        if self.inside_close_tag.is_some() {
            return String::new();
        }
        if self.trim_leading_after_close {
            let trimmed = self
                .pending
                .trim_start_matches([' ', '\t', '\r', '\n'])
                .to_owned();
            return trimmed;
        }
        std::mem::take(&mut self.pending)
    }
}

fn trailing_open_tag_prefix_len(lower: &str) -> usize {
    let max_open = THINK_TAG_PAIRS
        .iter()
        .map(|&(open, _)| open.len())
        .max()
        .unwrap_or(0);
    let max_check = lower.len().min(max_open.saturating_sub(1));
    for len in (1..=max_check).rev() {
        let start = lower.len() - len;
        if !lower.is_char_boundary(start) {
            continue;
        }
        let suffix = &lower[start..];
        if THINK_TAG_PAIRS
            .iter()
            .any(|&(open, _)| open.starts_with(suffix))
        {
            return len;
        }
    }
    0
}

#[derive(Serialize)]
pub struct ChatCompletionRequest<'a> {
    pub model: &'a str,
    pub messages: &'a [ChatMessage],
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<ThinkingControl>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_template_kwargs: Option<ChatTemplateKwargs>,
}

#[derive(Serialize)]
pub struct AnthropicMessageRequest<'a> {
    pub model: &'a str,
    pub max_tokens: u32,
    pub messages: &'a [ChatMessage],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system: Option<&'a str>,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<AnthropicThinkingControl>,
}

#[derive(Serialize)]
pub struct ChatMessage {
    pub role: &'static str,
    pub content: String,
}

#[derive(Deserialize)]
pub struct ChatCompletionResponse {
    pub choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
pub struct ChatChoice {
    pub message: ChatResponseMessage,
}

#[derive(Deserialize)]
pub struct ChatResponseMessage {
    pub content: Option<String>,
}

#[derive(Deserialize)]
pub struct AnthropicMessageResponse {
    pub content: Vec<AnthropicContentBlock>,
}

#[derive(Deserialize)]
pub struct AnthropicContentBlock {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_think_filter_strips_split_tags_and_preserves_math_lt() {
        let mut filter = StreamingThinkFilter::default();
        let chunks = [
            "<th",
            "ink>\nLet me reason about a < b...\n</th",
            "ink>\n\n当 ",
            "x <",
            " y 时成立。",
        ];
        let mut emitted = String::new();
        for chunk in chunks {
            emitted.push_str(&filter.push(chunk));
        }
        emitted.push_str(&filter.finish());
        assert_eq!(emitted, "当 x < y 时成立。");
    }

    #[test]
    fn strip_thinking_blocks_handles_thought_tags_and_prefilled_closing_tags() {
        assert_eq!(
            strip_thinking_blocks("<THOUGHT>internal plan</THOUGHT>\nFinal answer."),
            "Final answer."
        );
        // Pre-filled prompt template: opening `<think>` was in the prompt, so only `</think>` appears.
        assert_eq!(
            strip_thinking_blocks("reasoning about translation...\n</think>\n这是最终译文。"),
            "这是最终译文。"
        );
        // Ordinary text without think tags stays verbatim.
        assert_eq!(
            strip_thinking_blocks("if a < b && c > d"),
            "if a < b && c > d"
        );
    }
}
