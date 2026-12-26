use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
    time::Duration,
};
use translay_core::{
    model_config::{ModelBackend, ModelConfig},
    model_transport::ModelClient,
};

#[test]
fn connection_test_uses_real_http_auth_payload_and_shared_failure_messages() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let mut requests = Vec::new();
        for status in [401, 200] {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0; 2048];
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(index) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&bytes[..index]);
                    let length: usize = header
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|n| n.trim().parse().unwrap())
                        })
                        .unwrap();
                    if bytes.len() >= index + 4 + length {
                        break;
                    }
                }
            }
            requests.push(String::from_utf8(bytes).unwrap());
            let body = if status == 401 {
                r#"{"error":{"message":"fake-fixture-secret-must-not-echo"}}"#
            } else {
                r#"{"choices":[{"message":{"content":"OK"}}]}"#
            };
            write!(stream, "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
        requests
    });
    let mut config = ModelConfig::default();
    config.backend = ModelBackend::Api;
    config.api.base_url = format!("http://{address}");
    config.api.model = "fixture-model".into();
    let client = ModelClient::with_client(reqwest::Client::builder().no_proxy().build().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let (failed, recovered) = runtime.block_on(async {
        let failed = client
            .test_connection_with_config(config.clone(), Some("fake-fixture-secret".into()))
            .await;
        let recovered = client
            .test_connection_with_config(config, Some("fake-fixture-secret".into()))
            .await;
        (failed, recovered)
    });
    assert!(!failed.success);
    assert!(failed.message.contains("检查 API Key"));
    assert!(!failed.message.contains("must-not-echo"));
    assert!(recovered.success);
    let requests = server.join().unwrap();
    for request in requests {
        assert!(request.starts_with("POST /v1/chat/completions HTTP/1.1"));
        let (headers, body) = request.split_once("\r\n\r\n").unwrap();
        assert!(
            headers
                .to_ascii_lowercase()
                .contains("authorization: bearer fake-fixture-secret")
        );
        let payload: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(payload["model"], "fixture-model");
        assert_eq!(payload["stream"], false);
        assert_eq!(payload["messages"][0]["content"], "Reply with OK only.");
    }
}

#[test]
fn streaming_reads_openai_sse_chunks_ignores_reasoning_and_falls_back_to_json() {
    use translay_core::model_transport::ChatMessage;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for mode in ["sse", "json"] {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0; 2048];
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(index) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&bytes[..index]);
                    let length: usize = header
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|n| n.trim().parse().unwrap())
                        })
                        .unwrap();
                    if bytes.len() >= index + 4 + length {
                        break;
                    }
                }
            }
            let body_text = String::from_utf8_lossy(&bytes);
            let (_, req_body) = body_text.split_once("\r\n\r\n").unwrap();
            let req_json: serde_json::Value = serde_json::from_str(req_body).unwrap();
            assert_eq!(req_json["stream"], true);

            if mode == "sse" {
                let header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
                stream.write_all(header.as_bytes()).unwrap();
                let parts = [
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"secret thought\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"你好",
                    "，\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"世界\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ];
                for part in parts {
                    stream.write_all(part.as_bytes()).unwrap();
                    stream.flush().unwrap();
                    thread::sleep(Duration::from_millis(10));
                }
            } else {
                let body = r#"{"choices":[{"message":{"content":"回退成功"}}]}"#;
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        }
    });

    let mut config = ModelConfig::default();
    config.backend = ModelBackend::Local;
    config.local.base_url = format!("http://{address}");
    config.local.model = "fixture-local".into();
    let client = ModelClient::with_client(reqwest::Client::builder().no_proxy().build().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let (sse_result, sse_chunks, json_result, json_chunks) = runtime.block_on(async {
        let mut sse_chunks = Vec::new();
        let sse_result = client
            .send_messages_streaming(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "hi".into(),
                }],
                None,
                |delta| sse_chunks.push(delta.to_owned()),
            )
            .await
            .unwrap();
        let mut json_chunks = Vec::new();
        let json_result = client
            .send_messages_streaming(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "hi".into(),
                }],
                None,
                |delta| json_chunks.push(delta.to_owned()),
            )
            .await
            .unwrap();
        (sse_result, sse_chunks, json_result, json_chunks)
    });

    assert_eq!(sse_result, "你好，世界");
    assert_eq!(sse_chunks, vec!["你好，", "世界"]);
    assert_eq!(json_result, "回退成功");
    assert_eq!(json_chunks, vec!["回退成功"]);
    server.join().unwrap();
}

#[test]
fn native_llama_sends_enable_thinking_and_strips_inline_think_tags_during_streaming() {
    use translay_core::model_transport::ChatMessage;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut bytes = Vec::new();
        loop {
            let mut chunk = [0; 2048];
            let count = stream.read(&mut chunk).unwrap();
            assert!(count > 0);
            bytes.extend_from_slice(&chunk[..count]);
            if let Some(index) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                let header = String::from_utf8_lossy(&bytes[..index]);
                let length: usize = header
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|n| n.trim().parse().unwrap())
                    })
                    .unwrap();
                if bytes.len() >= index + 4 + length {
                    break;
                }
            }
        }
        let body_text = String::from_utf8_lossy(&bytes);
        let (_, req_body) = body_text.split_once("\r\n\r\n").unwrap();
        let req_json: serde_json::Value = serde_json::from_str(req_body).unwrap();
        assert_eq!(req_json["chat_template_kwargs"]["enable_thinking"], false);
        assert!(req_json.get("reasoning_effort").is_none());

        let header =
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
        stream.write_all(header.as_bytes()).unwrap();
        for part in [
            "data: {\"choices\":[{\"delta\":{\"content\":\"<th\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"ink>hidden thoughts</th\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"ink>\\n\\n干净译文\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"，x < y。\"}}]}\n\n",
            "data: [DONE]\n\n",
        ] {
            stream.write_all(part.as_bytes()).unwrap();
            stream.flush().unwrap();
        }
    });

    let mut config = ModelConfig::default();
    config.backend = ModelBackend::Local;
    config.local.base_url = format!("http://{address}/v1");
    config.local.model = "Qwen3-8B-Abliterated qwen3".into();
    config.local_llama.selected_model_path = r"D:\Models\Qwen3-8B-Abliterated.gguf".into();
    config.reasoning_enabled = false;

    let client = ModelClient::with_client(reqwest::Client::builder().no_proxy().build().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let (result, streamed) = runtime.block_on(async {
        let mut chunks = Vec::new();
        let out = client
            .send_messages_streaming(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "Translate".into(),
                }],
                Some("ephemeral-token"),
                |delta| chunks.push(delta.to_owned()),
            )
            .await
            .unwrap();
        (out, chunks.concat())
    });

    assert_eq!(result, "干净译文，x < y。");
    assert_eq!(streamed, "干净译文，x < y。");
    assert!(!streamed.contains("hidden thoughts"));
    server.join().unwrap();
}

#[test]
fn streaming_events_emit_thinking_for_reasoning_field_and_inline_think_tags() {
    use translay_core::model_transport::{ChatMessage, StreamChunkEvent};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for mode in ["reasoning_field", "inline_tag"] {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0; 2048];
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(index) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&bytes[..index]);
                    let length: usize = header
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|n| n.trim().parse().unwrap())
                        })
                        .unwrap();
                    if bytes.len() >= index + 4 + length {
                        break;
                    }
                }
            }
            let header =
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
            stream.write_all(header.as_bytes()).unwrap();
            let parts: &[&str] = if mode == "reasoning_field" {
                &[
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"analyzing...\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"推理完成\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ]
            } else {
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"<think>deep thought\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"</think>内联完成\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ]
            };
            for part in parts {
                stream.write_all(part.as_bytes()).unwrap();
                stream.flush().unwrap();
            }
        }
    });

    let mut config = ModelConfig::default();
    config.backend = ModelBackend::Local;
    config.local.base_url = format!("http://{address}/v1");
    config.local.model = "Qwen3-8B".into();
    let client = ModelClient::with_client(reqwest::Client::builder().no_proxy().build().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let ((r1, t1), (r2, t2)) = runtime.block_on(async {
        let mut thinking_1 = 0usize;
        let r1 = client
            .send_messages_streaming_events(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "hi".into(),
                }],
                None,
                |ev| {
                    if matches!(ev, StreamChunkEvent::Thinking) {
                        thinking_1 += 1;
                    }
                },
            )
            .await
            .unwrap();

        let mut thinking_2 = 0usize;
        let r2 = client
            .send_messages_streaming_events(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "hi".into(),
                }],
                None,
                |ev| {
                    if matches!(ev, StreamChunkEvent::Thinking) {
                        thinking_2 += 1;
                    }
                },
            )
            .await
            .unwrap();

        ((r1, thinking_1), (r2, thinking_2))
    });

    assert_eq!(r1, "推理完成");
    assert!(t1 >= 1);
    assert_eq!(r2, "内联完成");
    assert!(t2 >= 1);
    server.join().unwrap();
}

#[test]
fn streaming_downgrades_rejected_effort_to_low_instead_of_stripping_to_default() {
    use translay_core::model_transport::ChatMessage;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        // Request 1: receives reasoning_effort="none", rejects like Muse Glimmer template.
        // Request 2: must retry with reasoning_effort="low" (NOT stripped).
        for attempt in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0; 2048];
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(index) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&bytes[..index]);
                    let length: usize = header
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|n| n.trim().parse().unwrap())
                        })
                        .unwrap();
                    if bytes.len() >= index + 4 + length {
                        break;
                    }
                }
            }
            let body_text = String::from_utf8_lossy(&bytes);
            let (_, req_body) = body_text.split_once("\r\n\r\n").unwrap();
            let req_json: serde_json::Value = serde_json::from_str(req_body).unwrap();
            if attempt == 0 {
                assert_eq!(req_json["reasoning_effort"], "none");
                let err = r#"{"error":{"message":"Unsupported reasoning_effort: none. Expected one of: low, medium, high, xhigh."}}"#;
                let resp = format!(
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    err.len(),
                    err
                );
                stream.write_all(resp.as_bytes()).unwrap();
            } else {
                assert_eq!(req_json["reasoning_effort"], "low");
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"低档快译\"}}]}\n\ndata: [DONE]\n\n";
                stream.write_all(resp.as_bytes()).unwrap();
            }
            stream.flush().unwrap();
        }
    });

    let mut config = ModelConfig::default();
    config.backend = ModelBackend::Local;
    config.local.base_url = format!("http://{address}/v1");
    config.local.model = "unrecognized-strict-effort-model".into();
    config.reasoning_enabled = false;

    let client = ModelClient::with_client(reqwest::Client::builder().no_proxy().build().unwrap());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();

    let result = runtime.block_on(async {
        client
            .send_messages_streaming(
                &config,
                vec![ChatMessage {
                    role: "user",
                    content: "Translate".into(),
                }],
                None,
                |_| {},
            )
            .await
            .unwrap()
    });
    assert_eq!(result, "低档快译");
    server.join().unwrap();
}
