/// A translation and its optional, deliberately secondary conversational note.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranslationOutput {
    pub text: String,
    pub tone_note: Option<String>,
}

impl From<String> for TranslationOutput {
    fn from(text: String) -> Self {
        Self {
            text,
            tone_note: None,
        }
    }
}

/// Normalizes Windows CRLF/CR line endings before sending source text to models
/// so local open-source models are not baited into echoing literal `\r\n` escapes.
pub fn normalize_line_endings(input: &str) -> String {
    if !input.contains('\r') {
        return input.to_owned();
    }
    input.replace("\r\n", "\n").replace('\r', "\n")
}

/// Cleans literal escaped linebreaks (`\r\n`, `\n`) that local open-source models
/// often echo or double-escape in plain text or JSON strings, while preserving
/// code spans, Windows paths (`C:\new`), and LaTeX commands (`\neq`, `\nu`, `\nabla`, `\rightarrow`).
pub fn sanitize_model_text(input: &str) -> String {
    let normalized = normalize_line_endings(input);
    let bytes = normalized.as_bytes();
    let mut out = String::with_capacity(normalized.len());
    let mut i = 0usize;
    let mut code_ticks = 0usize;
    let mut math_dollars = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        // Track inline/fenced backtick code spans verbatim.
        if b == b'`' && math_dollars == 0 {
            let run = bytes[i..].iter().take_while(|&&c| c == b'`').count();
            out.push_str(&normalized[i..i + run]);
            if code_ticks == 0 {
                code_ticks = run;
            } else if run == code_ticks {
                code_ticks = 0;
            }
            i += run;
            continue;
        }
        // Track $...$ and $$...$$ LaTeX spans verbatim.
        if b == b'$' && code_ticks == 0 && (i == 0 || bytes[i - 1] != b'\\') {
            let run = bytes[i..].iter().take_while(|&&c| c == b'$').count().min(2);
            out.push_str(&normalized[i..i + run]);
            if math_dollars == 0 {
                math_dollars = run;
            } else if run == math_dollars {
                math_dollars = 0;
            }
            i += run;
            continue;
        }

        if code_ticks == 0 && math_dollars == 0 && b == b'\\' {
            // Literal `\r\n` (4 ASCII chars) is never prose or LaTeX -> real newline.
            if bytes.get(i + 1..i + 4) == Some(b"r\\n") {
                out.push('\n');
                i += 4;
                continue;
            }
            // Literal `\n` not followed by an ASCII letter (protects `\neq`, `\nu`, `\nabla`, `C:\new`).
            if bytes.get(i + 1) == Some(&b'n')
                && !bytes.get(i + 2).is_some_and(u8::is_ascii_alphabetic)
            {
                out.push('\n');
                i += 2;
                continue;
            }
            // Stray literal `\r` not followed by an ASCII letter (protects `\rho`, `\rightarrow`).
            if bytes.get(i + 1) == Some(&b'r')
                && !bytes.get(i + 2).is_some_and(u8::is_ascii_alphabetic)
            {
                if bytes.get(i + 2) != Some(&b'\n') {
                    out.push('\n');
                }
                i += 2;
                continue;
            }
        }

        let Some(ch) = normalized[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    // Collapse runs of 3+ blank lines down to one clean paragraph separator.
    let mut collapsed = String::with_capacity(out.len());
    let mut newline_run = 0usize;
    for ch in out.chars() {
        if ch == '\n' {
            newline_run += 1;
            if newline_run <= 2 {
                collapsed.push(ch);
            }
        } else {
            newline_run = 0;
            collapsed.push(ch);
        }
    }
    collapsed.trim().to_owned()
}

/// Unwraps a bare JSON string literal (e.g. `"Hello\r\nWorld"`) that local models
/// sometimes return when echoing the JSON-string user prompt.
pub fn unwrap_json_string_literal(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        serde_json::from_str::<String>(trimmed).ok()
    } else {
        None
    }
}

pub fn parse_conversational_output(output: &str) -> Result<TranslationOutput, String> {
    let output = output.trim();
    let json = output
        .strip_prefix("```json")
        .or_else(|| output.strip_prefix("```"))
        .and_then(|s| s.trim().strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(output);

    let parsed = serde_json::from_str::<serde_json::Value>(json).or_else(|err| {
        // Recover valid JSON object embedded inside chatty local-model wrapper prose.
        if let (Some(start), Some(end)) = (json.find('{'), json.rfind('}'))
            && end > start
            && (start > 0 || end + 1 < json.len())
        {
            serde_json::from_str::<serde_json::Value>(&json[start..=end])
        } else {
            Err(err)
        }
    });

    match parsed {
        Ok(serde_json::Value::String(plain)) => {
            let cleaned = sanitize_model_text(&plain);
            if cleaned.is_empty() {
                return Err("模型返回了空译文".to_owned());
            }
            Ok(cleaned.into())
        }
        Ok(value) => {
            let raw_text = value
                .get("translation")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "模型未返回有效译文，请重试".to_owned())?;
            let text = sanitize_model_text(raw_text);
            if text.is_empty() {
                return Err("模型未返回有效译文，请重试".to_owned());
            }
            // Invalid optional notes never discard an otherwise valid translation.
            let tone_note = value
                .get("toneNote")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| {
                    !s.is_empty()
                        && s.chars().count() <= 48
                        && !s.contains(['\n', '\r'])
                        && *s != text
                })
                .map(str::to_owned);
            Ok(TranslationOutput { text, tone_note })
        }
        Err(_) if json.starts_with('{') || json.starts_with('[') => {
            // Never expose a broken response envelope as the visible translation.
            Err("模型返回的译文格式不完整，请重试".to_owned())
        }
        Err(_) if output.is_empty() => Err("模型返回了空译文".to_owned()),
        // Older/local providers may still obey the former plain-text contract.
        Err(_) => {
            let cleaned = sanitize_model_text(json);
            if cleaned.is_empty() {
                Err("模型返回了空译文".to_owned())
            } else {
                Ok(cleaned.into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_translation_separate_and_preserves_paragraphs() {
        let result = parse_conversational_output(
            r#"{"translation":"有道理。\n下一段。","toneNote":"口语中表示认可对方的判断。"}"#,
        )
        .unwrap();
        assert_eq!(result.text, "有道理。\n下一段。");
        assert_eq!(
            result.tone_note.as_deref(),
            Some("口语中表示认可对方的判断。")
        );
    }

    #[test]
    fn optional_note_failure_does_not_lose_translation() {
        for note in [
            serde_json::Value::Null,
            serde_json::json!(42),
            serde_json::json!(""),
            serde_json::json!("译文"),
            serde_json::json!("一\n二"),
            serde_json::json!("字".repeat(49)),
        ] {
            let input = serde_json::json!({"translation":"译文", "toneNote":note});
            let result = parse_conversational_output(&input.to_string()).unwrap();
            assert_eq!(result.text, "译文");
            assert_eq!(result.tone_note, None);
        }
        assert_eq!(
            parse_conversational_output(r#"{"translation":"译文"}"#)
                .unwrap()
                .tone_note,
            None
        );
    }

    #[test]
    fn accepts_fenced_json_and_legacy_plain_text() {
        assert_eq!(
            parse_conversational_output(
                "```json\n{\"translation\":\"有道理。\",\"toneNote\":null}\n```"
            )
            .unwrap()
            .text,
            "有道理。"
        );
        assert_eq!(
            parse_conversational_output("1. [名词] 路径\n2. [动词] 追踪")
                .unwrap()
                .tone_note,
            None
        );
    }

    #[test]
    fn rejects_broken_envelopes_and_missing_translation() {
        for output in [
            "",
            "{\"translation\":",
            "{}",
            "[]",
            "{\"translation\":42}",
            "{\"translation\":\" \"}",
        ] {
            assert!(parse_conversational_output(output).is_err(), "{output}");
        }
    }

    #[test]
    fn sanitizes_local_model_escaped_crlf_and_protects_latex_and_code() {
        let leaked = r#"我刚刚完成了我的第一次 FSD V15.2 纯语音驾驶。\r\n“嘿，Grok，开车去杂货店。”\r\n\r\n接着，Grok 启动了自动驾驶。"#;
        let parsed = parse_conversational_output(leaked).unwrap();
        assert_eq!(
            parsed.text,
            "我刚刚完成了我的第一次 FSD V15.2 纯语音驾驶。\n“嘿，Grok，开车去杂货店。”\n\n接着，Grok 启动了自动驾驶。"
        );

        let double_escaped_json =
            r#"{"translation":"第一段。\\r\\n\\r\\n第二段。\\n第三行。","toneNote":null}"#;
        assert_eq!(
            parse_conversational_output(double_escaped_json)
                .unwrap()
                .text,
            "第一段。\n\n第二段。\n第三行。"
        );

        let bare_json_string = r#""第一行\r\n\r\n第二行""#;
        assert_eq!(
            parse_conversational_output(bare_json_string).unwrap().text,
            "第一行\n\n第二行"
        );

        // Must preserve LaTeX commands, Windows paths, and code spans verbatim.
        let mixed = r#"满足 $\nabla f \neq 0$ 且路径 `C:\new\r\n` 不变。\n下一行。"#;
        assert_eq!(
            sanitize_model_text(mixed),
            "满足 $\\nabla f \\neq 0$ 且路径 `C:\\new\\r\\n` 不变。\n下一行。"
        );
    }
}
