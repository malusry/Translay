use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{BufReader, Cursor, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use serde::{Deserialize, Serialize};

const GGUF_MAGIC: &[u8; 4] = b"GGUF";
const HEADER_READ_BYTES: usize = 64 * 1024;
const MAX_METADATA_KV: u64 = 4096;
const MAX_STRING_BYTES: usize = 64 * 1024;
const MAX_TEMPLATE_BYTES: usize = 256 * 1024;
const MAX_TEMPLATE_SCAN_BYTES: u64 = 128 * 1024 * 1024;
const MAX_SCAN_DEPTH: usize = 6;
const MAX_SCANNED_DIRS: usize = 4000;
const MAX_SCAN_ENTRIES: usize = 1000;

/// Reasoning controls detected directly from a GGUF model's `tokenizer.chat_template`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufReasoningProfile {
    /// Whether the template reads an `enable_thinking` boolean variable.
    pub supports_enable_thinking: bool,
    /// Whether thinking can be disabled (`enable_thinking: false` or an explicit disable effort like `"off"`/`"none"`).
    pub can_disable: bool,
    /// Explicit disable token accepted by `reasoning_effort`, if any (e.g. `"off"` or `"none"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_effort: Option<String>,
    /// Whether the template reads `reasoning_effort` (or `reasoning_strength`).
    pub supports_reasoning_effort: bool,
    /// Supported positive effort levels in ascending order (subset of `minimal`, `low`, `medium`, `high`, `xhigh`, `max`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub effort_levels: Vec<String>,
    /// True when the template contains a thinking channel without any disable or effort control.
    pub is_fixed_reasoning: bool,
}

impl GgufReasoningProfile {
    pub fn has_effort_level(&self, level: &str) -> bool {
        self.effort_levels.iter().any(|item| item == level)
    }

    pub fn disable_effort_str(&self) -> Option<&'static str> {
        match self.disable_effort.as_deref() {
            Some("off") => Some("off"),
            Some("none") => Some("none"),
            _ => None,
        }
    }

    /// Minimum positive reasoning effort when thinking cannot be turned off (`low` preferred).
    pub fn minimum_effort(&self) -> Option<&'static str> {
        for candidate in ["low", "minimal", "medium", "high", "xhigh", "max"] {
            if self.has_effort_level(candidate) {
                return Some(candidate);
            }
        }
        None
    }

    /// Reasoning effort when thinking is turned ON for a model that CAN disable thinking (`low` preferred).
    pub fn enabled_effort_when_disableable(&self) -> Option<&'static str> {
        if !self.supports_reasoning_effort {
            return None;
        }
        self.minimum_effort()
    }

    /// Reasoning effort when thinking is turned ON for a model that CANNOT disable thinking
    /// in Daily/Conversational mode: prefers `medium` if supported, otherwise falls back to `high`.
    pub fn enabled_effort_when_non_disableable(&self) -> Option<&'static str> {
        if !self.supports_reasoning_effort {
            return None;
        }
        for candidate in ["medium", "high", "xhigh", "max", "low", "minimal"] {
            if self.has_effort_level(candidate) {
                return Some(candidate);
            }
        }
        None
    }

    /// Reasoning effort when thinking is turned ON in Study/Academic mode:
    /// prefers `high` whenever supported, falling back safely to the strongest compatible tier.
    pub fn enabled_effort_for_academic(&self) -> Option<&'static str> {
        if !self.supports_reasoning_effort {
            return None;
        }
        for candidate in ["high", "medium", "xhigh", "max", "low", "minimal"] {
            if self.has_effort_level(candidate) {
                return Some(candidate);
            }
        }
        None
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufModelInfo {
    /// Launch path passed to `llama-server -m` (first shard for multi-part GGUFs).
    pub path: String,
    pub file_name: String,
    pub display_name: String,
    /// Relative subfolder under the scanned root (e.g. `"Qwen/Qwen3-8B"`), if nested.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_dir: Option<String>,
    pub architecture: Option<String>,
    pub quantization: Option<String>,
    pub size_bytes: u64,
    pub shard_count: u16,
    pub is_reasoning_hint: bool,
    /// Detailed chat-template reasoning profile (populated by single-file `inspect_gguf_file`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_profile: Option<GgufReasoningProfile>,
    pub modified_ms: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufDirectoryScan {
    pub directory: String,
    pub models: Vec<GgufModelInfo>,
    pub ignored_auxiliary: Vec<String>,
}

/// Inspect a single `.gguf` file (including shard-size aggregation if it belongs
/// to a multi-part `*-00001-of-0000N.gguf` set).
pub fn inspect_gguf_file(path: &Path) -> Result<GgufModelInfo, String> {
    if !path.is_file() {
        return Err("指定的 GGUF 模型文件不存在".to_owned());
    }
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("gguf"));
    if !ext_ok {
        return Err("请选择扩展名为 .gguf 的模型文件".to_owned());
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    if is_auxiliary_gguf_name(&file_name) {
        return Err("该文件是视觉/投影辅助权重（mmproj），不是独立语言模型".to_owned());
    }

    let (launch_path, shard_count, total_size, modified_ms) = resolve_shard_group(path)?;
    let header = read_gguf_header(&launch_path)?;
    let reasoning_profile = read_gguf_chat_template(&launch_path)
        .as_deref()
        .map(parse_chat_template_reasoning_profile);
    Ok(build_model_info(
        &launch_path,
        None,
        header,
        total_size,
        shard_count,
        modified_ms,
        reasoning_profile,
    ))
}

/// Recursively scan a directory (up to depth 6, safely following symlinks/junctions)
/// for usable `.gguf` language models across company/org/model/quant folder trees.
/// Auxiliary files (`mmproj`, `projector`, `clip`) are automatically skipped
/// and multi-part GGUF shards (`*-00001-of-0000N.gguf`) are merged into one entry.
pub fn scan_gguf_directory(dir: &Path) -> Result<GgufDirectoryScan, String> {
    if !dir.is_dir() {
        return Err("指定的模型目录不存在".to_owned());
    }

    let mut raw_files = Vec::new();
    let mut visited_dirs = HashSet::new();
    let mut dirs_scanned = 0usize;
    if let Ok(canon) = fs::canonicalize(dir) {
        visited_dirs.insert(canon);
    }
    collect_gguf_files(dir, 0, &mut visited_dirs, &mut dirs_scanned, &mut raw_files);

    let mut ignored_auxiliary = Vec::new();
    let mut single_files = Vec::new();
    let mut shard_groups: BTreeMap<(PathBuf, String, u16), Vec<(u16, PathBuf)>> = BTreeMap::new();

    for path in raw_files {
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_auxiliary_gguf_name(file_name) {
            ignored_auxiliary.push(file_name.to_owned());
            continue;
        }
        if let Some(shard) = parse_shard_filename(file_name) {
            let parent = path.parent().unwrap_or(dir).to_path_buf();
            shard_groups
                .entry((parent, shard.base.to_ascii_lowercase(), shard.total))
                .or_default()
                .push((shard.index, path));
        } else {
            single_files.push(path);
        }
    }

    let mut models = Vec::new();
    let mut seen_paths = HashSet::new();

    for path in single_files {
        let dedupe_key = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if !seen_paths.insert(dedupe_key) {
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let Ok(header) = read_gguf_header(&path) else {
            continue;
        };
        models.push(build_model_info(
            &path,
            Some(dir),
            header,
            meta.len(),
            1,
            file_modified_ms(&meta),
            None,
        ));
    }

    for (_, mut entries) in shard_groups {
        entries.sort_by_key(|(idx, _)| *idx);
        let Some((_, primary_path)) = entries.first().cloned() else {
            continue;
        };
        let dedupe_key = fs::canonicalize(&primary_path).unwrap_or_else(|_| primary_path.clone());
        if !seen_paths.insert(dedupe_key) {
            continue;
        }
        let Ok(header) = read_gguf_header(&primary_path) else {
            continue;
        };
        let mut total_size = 0u64;
        let mut latest_mtime = 0u64;
        for (_, shard_path) in &entries {
            if let Ok(meta) = fs::metadata(shard_path) {
                total_size = total_size.saturating_add(meta.len());
                latest_mtime = latest_mtime.max(file_modified_ms(&meta));
            }
        }
        let shard_count = entries.len().clamp(1, u16::MAX as usize) as u16;
        models.push(build_model_info(
            &primary_path,
            Some(dir),
            header,
            total_size,
            shard_count,
            latest_mtime,
            None,
        ));
    }

    models.sort_by(|a, b| {
        a.relative_dir
            .as_deref()
            .unwrap_or("")
            .to_ascii_lowercase()
            .cmp(&b.relative_dir.as_deref().unwrap_or("").to_ascii_lowercase())
            .then_with(|| {
                a.display_name
                    .to_ascii_lowercase()
                    .cmp(&b.display_name.to_ascii_lowercase())
            })
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
    ignored_auxiliary.sort_by_key(|name| name.to_ascii_lowercase());

    Ok(GgufDirectoryScan {
        directory: dir.to_string_lossy().into_owned(),
        models,
        ignored_auxiliary,
    })
}

/// Stable file fingerprint for translation cache isolation across ephemeral ports.
pub fn model_cache_fingerprint(path: &Path) -> Option<(u64, u64)> {
    let (_, _, size_bytes, modified_ms) = resolve_shard_group(path).ok()?;
    Some((size_bytes, modified_ms))
}

fn should_skip_directory_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with('.') && lower != ".cache" {
        return true;
    }
    matches!(
        lower.as_str(),
        "node_modules"
            | "__pycache__"
            | "venv"
            | ".venv"
            | "target"
            | "$recycle.bin"
            | "system volume information"
            | "windows"
            | "programdata"
            | "blobs"
    )
}

fn collect_gguf_files(
    dir: &Path,
    depth: usize,
    visited_dirs: &mut HashSet<PathBuf>,
    dirs_scanned: &mut usize,
    out: &mut Vec<PathBuf>,
) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_SCAN_ENTRIES || *dirs_scanned >= MAX_SCANNED_DIRS
    {
        return;
    }
    *dirs_scanned += 1;
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        if out.len() >= MAX_SCAN_ENTRIES {
            break;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let is_symlink = file_type.is_symlink();
        // Follow symlinks/junctions safely (common in HuggingFace hub caches and Windows mklink setups).
        let (is_dir, is_file) = if is_symlink {
            match fs::metadata(&path) {
                Ok(meta) => (meta.is_dir(), meta.is_file()),
                Err(_) => continue,
            }
        } else {
            (file_type.is_dir(), file_type.is_file())
        };

        if is_file {
            if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
            {
                out.push(path);
            }
        } else if is_dir && depth < MAX_SCAN_DEPTH {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if should_skip_directory_name(&name_str) {
                continue;
            }
            if let Ok(canon) = fs::canonicalize(&path) {
                if !visited_dirs.insert(canon) {
                    continue;
                }
            }
            subdirs.push(path);
        }
    }

    for subdir in subdirs {
        if out.len() >= MAX_SCAN_ENTRIES || *dirs_scanned >= MAX_SCANNED_DIRS {
            break;
        }
        collect_gguf_files(&subdir, depth + 1, visited_dirs, dirs_scanned, out);
    }
}

fn resolve_shard_group(path: &Path) -> Result<(PathBuf, u16, u64, u64), String> {
    let meta = fs::metadata(path).map_err(|e| format!("无法读取模型文件信息：{e}"))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let Some(shard) = parse_shard_filename(file_name) else {
        return Ok((path.to_path_buf(), 1, meta.len(), file_modified_ms(&meta)));
    };
    let Some(parent) = path.parent() else {
        return Ok((path.to_path_buf(), 1, meta.len(), file_modified_ms(&meta)));
    };
    let mut siblings = Vec::new();
    if let Ok(entries) = fs::read_dir(parent) {
        for entry in entries.flatten() {
            let sibling_path = entry.path();
            let Some(name) = sibling_path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if let Some(other) = parse_shard_filename(name)
                && other.total == shard.total
                && other.base.eq_ignore_ascii_case(&shard.base)
            {
                siblings.push((other.index, sibling_path));
            }
        }
    }
    if siblings.is_empty() {
        return Ok((path.to_path_buf(), 1, meta.len(), file_modified_ms(&meta)));
    }
    siblings.sort_by_key(|(idx, _)| *idx);
    let primary_path = siblings[0].1.clone();
    let mut total_size = 0u64;
    let mut latest_mtime = 0u64;
    for (_, sibling_path) in &siblings {
        if let Ok(m) = fs::metadata(sibling_path) {
            total_size = total_size.saturating_add(m.len());
            latest_mtime = latest_mtime.max(file_modified_ms(&m));
        }
    }
    let shard_count = siblings.len().clamp(1, u16::MAX as usize) as u16;
    Ok((primary_path, shard_count, total_size, latest_mtime))
}

fn file_modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

pub fn is_auxiliary_gguf_name(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    lower.contains("mmproj")
        || lower.contains("projector")
        || lower.starts_with("clip-")
        || lower.contains("-clip-")
        || lower.contains("vision-encoder")
        || lower.contains("vocab-only")
}

struct ShardFilename {
    base: String,
    index: u16,
    total: u16,
}

fn parse_shard_filename(file_name: &str) -> Option<ShardFilename> {
    let lower = file_name.to_ascii_lowercase();
    let stem_len = lower.strip_suffix(".gguf")?.len();
    let stem = &file_name[..stem_len];
    let stem_lower = &lower[..stem_len];
    // Matches `...-00001-of-00003` (4 or 5 digit shard counters).
    let of_pos = stem_lower.rfind("-of-")?;
    let total_str = &stem[of_pos + 4..];
    if total_str.is_empty() || !total_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let before_of = &stem[..of_pos];
    let dash_pos = before_of.rfind('-')?;
    let index_str = &before_of[dash_pos + 1..];
    if index_str.len() < 4 || !index_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let index: u16 = index_str.parse().ok()?;
    let total: u16 = total_str.parse().ok()?;
    if index == 0 || total < 2 || index > total {
        return None;
    }
    let base = before_of[..dash_pos].to_owned();
    if base.is_empty() {
        return None;
    }
    Some(ShardFilename { base, index, total })
}

#[derive(Default)]
struct GgufHeaderMeta {
    general_name: Option<String>,
    architecture: Option<String>,
    file_type: Option<u32>,
}

/// Reads at most 64 KB in a single sequential read and parses GGUF metadata
/// purely in memory (zero per-entry seek syscalls, immune to 150K-token arrays).
fn read_gguf_header(path: &Path) -> Result<GgufHeaderMeta, String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开 GGUF 文件：{e}"))?;
    let mut buf = vec![0u8; HEADER_READ_BYTES];
    let mut total_read = 0usize;
    while total_read < buf.len() {
        match file.read(&mut buf[total_read..]) {
            Ok(0) => break,
            Ok(n) => total_read += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(format!("读取 GGUF 文件头失败：{err}")),
        }
    }
    buf.truncate(total_read);
    parse_gguf_header_slice(&buf)
}

fn parse_gguf_header_slice(bytes: &[u8]) -> Result<GgufHeaderMeta, String> {
    let mut reader = Cursor::new(bytes);

    let mut magic = [0u8; 4];
    reader
        .read_exact(&mut magic)
        .map_err(|_| "文件过短，不是有效的 GGUF 模型".to_owned())?;
    if &magic != GGUF_MAGIC {
        return Err("文件头不是有效的 GGUF 格式".to_owned());
    }

    let version = read_u32(&mut reader)?;
    if !(2..=3).contains(&version) {
        return Err(format!("不支持的 GGUF 版本：{version}"));
    }
    let _tensor_count = read_u64(&mut reader)?;
    let kv_count = read_u64(&mut reader)?;

    let mut meta = GgufHeaderMeta::default();
    let limit = kv_count.min(MAX_METADATA_KV);
    for _ in 0..limit {
        let key = match read_gguf_string(&mut reader) {
            Ok(key) => key,
            Err(_) => break,
        };
        let value_type = match read_u32(&mut reader) {
            Ok(v) => v,
            Err(_) => break,
        };
        match (key.as_str(), value_type) {
            ("general.name", 8) => {
                if let Ok(name) = read_gguf_string(&mut reader) {
                    let trimmed = name.trim().to_owned();
                    if !trimmed.is_empty() {
                        meta.general_name = Some(trimmed);
                    }
                } else {
                    break;
                }
            }
            ("general.architecture", 8) => {
                if let Ok(arch) = read_gguf_string(&mut reader) {
                    let trimmed = arch.trim().to_owned();
                    if !trimmed.is_empty() {
                        meta.architecture = Some(trimmed);
                    }
                } else {
                    break;
                }
            }
            ("general.file_type", 4) => {
                if let Ok(ft) = read_u32(&mut reader) {
                    meta.file_type = Some(ft);
                } else {
                    break;
                }
            }
            _ => {
                if skip_gguf_value(&mut reader, value_type).is_err() {
                    break;
                }
            }
        }
        if meta.general_name.is_some() && meta.architecture.is_some() && meta.file_type.is_some() {
            break;
        }
    }

    Ok(meta)
}

fn read_u32(reader: &mut Cursor<&[u8]>) -> Result<u32, String> {
    let mut buf = [0u8; 4];
    reader
        .read_exact(&mut buf)
        .map_err(|_| "GGUF 元数据读取中断".to_owned())?;
    Ok(u32::from_le_bytes(buf))
}

fn read_u64(reader: &mut Cursor<&[u8]>) -> Result<u64, String> {
    let mut buf = [0u8; 8];
    reader
        .read_exact(&mut buf)
        .map_err(|_| "GGUF 元数据读取中断".to_owned())?;
    Ok(u64::from_le_bytes(buf))
}

fn advance_cursor(reader: &mut Cursor<&[u8]>, bytes: u64) -> Result<(), String> {
    let next = reader
        .position()
        .checked_add(bytes)
        .ok_or_else(|| "GGUF 偏移溢出".to_owned())?;
    if next > reader.get_ref().len() as u64 {
        return Err("超出头部读取范围".to_owned());
    }
    reader
        .seek(SeekFrom::Start(next))
        .map_err(|_| "GGUF 跳过失败".to_owned())?;
    Ok(())
}

fn read_gguf_string(reader: &mut Cursor<&[u8]>) -> Result<String, String> {
    let len = read_u64(reader)?;
    if len as usize > MAX_STRING_BYTES {
        advance_cursor(reader, len)?;
        return Ok(String::new());
    }
    let start = reader.position() as usize;
    let end = start
        .checked_add(len as usize)
        .ok_or_else(|| "GGUF 字符串长度溢出".to_owned())?;
    let slice = reader.get_ref();
    if end > slice.len() {
        return Err("GGUF 字符串超出读取窗口".to_owned());
    }
    let text = String::from_utf8_lossy(&slice[start..end]).into_owned();
    reader.set_position(end as u64);
    Ok(text)
}

fn scalar_byte_size(value_type: u32) -> Option<u64> {
    match value_type {
        0 | 1 | 7 => Some(1),    // UINT8, INT8, BOOL
        2 | 3 => Some(2),        // UINT16, INT16
        4 | 5 | 6 => Some(4),    // UINT32, INT32, FLOAT32
        10 | 11 | 12 => Some(8), // UINT64, INT64, FLOAT64
        _ => None,
    }
}

fn skip_gguf_value(reader: &mut Cursor<&[u8]>, value_type: u32) -> Result<(), String> {
    if let Some(size) = scalar_byte_size(value_type) {
        return advance_cursor(reader, size);
    }
    match value_type {
        8 => {
            let len = read_u64(reader)?;
            advance_cursor(reader, len)
        }
        9 => {
            let elem_type = read_u32(reader)?;
            let count = read_u64(reader)?;
            if let Some(elem_size) = scalar_byte_size(elem_type) {
                let total = elem_size
                    .checked_mul(count)
                    .ok_or_else(|| "GGUF 数组长度溢出".to_owned())?;
                return advance_cursor(reader, total);
            }
            // Large non-scalar arrays (like 150K tokenizer strings) quickly exceed our
            // 64KB header slice; bail cleanly after the slice boundary instead of looping.
            if count > 4096 {
                return Err("跳过大型词表数组".to_owned());
            }
            for _ in 0..count {
                skip_gguf_value(reader, elem_type)?;
            }
            Ok(())
        }
        _ => Err(format!("未知的 GGUF 值类型：{value_type}")),
    }
}

/// Reads `tokenizer.chat_template` from a single selected `.gguf` file using a buffered
/// streaming scan so vocabulary arrays can be skipped in a few milliseconds without
/// loading them into memory. Returns `None` on missing/truncated templates.
pub fn read_gguf_chat_template(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    let max_offset = file_len.min(MAX_TEMPLATE_SCAN_BYTES);
    let mut reader = BufReader::with_capacity(64 * 1024, file);

    let mut magic = [0u8; 4];
    reader.read_exact(&mut magic).ok()?;
    if &magic != GGUF_MAGIC {
        return None;
    }
    let version = read_u32_stream(&mut reader)?;
    if !(2..=3).contains(&version) {
        return None;
    }
    let _tensor_count = read_u64_stream(&mut reader)?;
    let kv_count = read_u64_stream(&mut reader)?.min(MAX_METADATA_KV);

    let mut pos: u64 = 24;
    for _ in 0..kv_count {
        if pos >= max_offset {
            break;
        }
        let key = read_gguf_string_stream(&mut reader, &mut pos, max_offset, MAX_STRING_BYTES)?;
        let value_type = read_u32_stream(&mut reader)?;
        pos = pos.checked_add(4)?;
        if key == "tokenizer.chat_template" && value_type == 8 {
            let template =
                read_gguf_string_stream(&mut reader, &mut pos, max_offset, MAX_TEMPLATE_BYTES)?;
            let trimmed = template.trim();
            return (!trimmed.is_empty()).then(|| template);
        }
        if !skip_gguf_value_stream(&mut reader, value_type, &mut pos, max_offset) {
            break;
        }
    }
    None
}

fn read_u32_stream(reader: &mut BufReader<File>) -> Option<u32> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf).ok()?;
    Some(u32::from_le_bytes(buf))
}

fn read_u64_stream(reader: &mut BufReader<File>) -> Option<u64> {
    let mut buf = [0u8; 8];
    reader.read_exact(&mut buf).ok()?;
    Some(u64::from_le_bytes(buf))
}

fn skip_bytes_stream(
    reader: &mut BufReader<File>,
    bytes: u64,
    pos: &mut u64,
    max_offset: u64,
) -> bool {
    let Some(next) = pos.checked_add(bytes) else {
        return false;
    };
    if next > max_offset {
        return false;
    }
    let Ok(delta) = i64::try_from(bytes) else {
        return false;
    };
    if reader.seek_relative(delta).is_err() {
        return false;
    }
    *pos = next;
    true
}

fn read_gguf_string_stream(
    reader: &mut BufReader<File>,
    pos: &mut u64,
    max_offset: u64,
    max_len: usize,
) -> Option<String> {
    let len = read_u64_stream(reader)?;
    *pos = pos.checked_add(8)?;
    if len as usize > max_len {
        if !skip_bytes_stream(reader, len, pos, max_offset) {
            return None;
        }
        return Some(String::new());
    }
    let next = pos.checked_add(len)?;
    if next > max_offset {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    reader.read_exact(&mut buf).ok()?;
    *pos = next;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn skip_gguf_value_stream(
    reader: &mut BufReader<File>,
    value_type: u32,
    pos: &mut u64,
    max_offset: u64,
) -> bool {
    if let Some(size) = scalar_byte_size(value_type) {
        return skip_bytes_stream(reader, size, pos, max_offset);
    }
    match value_type {
        8 => {
            let Some(len) = read_u64_stream(reader) else {
                return false;
            };
            let Some(after_len) = pos.checked_add(8) else {
                return false;
            };
            *pos = after_len;
            skip_bytes_stream(reader, len, pos, max_offset)
        }
        9 => {
            let Some(elem_type) = read_u32_stream(reader) else {
                return false;
            };
            let Some(count) = read_u64_stream(reader) else {
                return false;
            };
            let Some(after_hdr) = pos.checked_add(12) else {
                return false;
            };
            *pos = after_hdr;
            if let Some(elem_size) = scalar_byte_size(elem_type) {
                let Some(total) = elem_size.checked_mul(count) else {
                    return false;
                };
                return skip_bytes_stream(reader, total, pos, max_offset);
            }
            if count > 1_000_000 {
                return false;
            }
            for _ in 0..count {
                if !skip_gguf_value_stream(reader, elem_type, pos, max_offset) {
                    return false;
                }
            }
            true
        }
        _ => false,
    }
}

/// Inspects a Jinja `tokenizer.chat_template` string and extracts exact thinking controls:
/// whether thinking can be disabled (`enable_thinking` or `off`/`none`) and which
/// `reasoning_effort` levels the template actually accepts.
pub fn parse_chat_template_reasoning_profile(template: &str) -> GgufReasoningProfile {
    let supports_enable_thinking = has_jinja_identifier(template, "enable_thinking");
    let supports_reasoning_effort = has_jinja_identifier(template, "reasoning_effort")
        || has_jinja_identifier(template, "reasoning_strength");

    let mut disable_effort: Option<String> = None;
    let mut found_efforts: HashSet<&'static str> = HashSet::new();

    if supports_reasoning_effort {
        for tag in iter_jinja_tags(template) {
            let lower = tag.to_ascii_lowercase();
            if !(lower.contains("effort") || lower.contains("reasoning_strength")) {
                continue;
            }
            if lower.contains("raise_exception") {
                continue;
            }
            for literal in iter_quoted_literals(tag) {
                let token = literal.trim().to_ascii_lowercase();
                match token.as_str() {
                    "off" => disable_effort = Some("off".to_owned()),
                    "none" => {
                        if disable_effort.is_none() {
                            disable_effort = Some("none".to_owned());
                        }
                    }
                    "minimal" => {
                        found_efforts.insert("minimal");
                    }
                    "low" => {
                        found_efforts.insert("low");
                    }
                    "medium" => {
                        found_efforts.insert("medium");
                    }
                    "high" => {
                        found_efforts.insert("high");
                    }
                    "xhigh" => {
                        found_efforts.insert("xhigh");
                    }
                    "max" => {
                        found_efforts.insert("max");
                    }
                    _ => {}
                }
            }
        }
    }

    let total_found = found_efforts.len() + usize::from(disable_effort.is_some());
    let effort_levels: Vec<String> = if !supports_reasoning_effort {
        Vec::new()
    } else if total_found >= 2 {
        ["minimal", "low", "medium", "high", "xhigh", "max"]
            .into_iter()
            .filter(|level| found_efforts.contains(level))
            .map(str::to_owned)
            .collect()
    } else {
        // Open pass-through template (e.g. Harmony / GPT-OSS default('medium') without
        // an explicit validation allowlist) supports standard low/medium/high tiers.
        vec!["low".to_owned(), "medium".to_owned(), "high".to_owned()]
    };

    let can_disable = supports_enable_thinking || disable_effort.is_some();
    let has_thinking_marker = template.contains("<think>")
        || template.contains("<|think|>")
        || template.contains("<thought>")
        || template.contains("<|thought|>")
        || template.contains("to=self")
        || has_jinja_identifier(template, "reasoning_content");
    let is_fixed_reasoning = !can_disable && !supports_reasoning_effort && has_thinking_marker;

    GgufReasoningProfile {
        supports_enable_thinking,
        can_disable,
        disable_effort,
        supports_reasoning_effort,
        effort_levels,
        is_fixed_reasoning,
    }
}

fn has_jinja_identifier(haystack: &str, ident: &str) -> bool {
    let bytes = haystack.as_bytes();
    let mut offset = 0usize;
    while let Some(rel) = haystack[offset..].find(ident) {
        let start = offset + rel;
        let end = start + ident.len();
        let left_ok = start == 0 || !is_ident_byte(bytes[start - 1]);
        let right_ok = end == bytes.len() || !is_ident_byte(bytes[end]);
        if left_ok && right_ok {
            return true;
        }
        offset = end;
    }
    false
}

fn is_ident_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn iter_jinja_tags(template: &str) -> Vec<&str> {
    let mut tags = Vec::new();
    let bytes = template.as_bytes();
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        if bytes[i] == b'{' && (bytes[i + 1] == b'%' || bytes[i + 1] == b'{') {
            let close = if bytes[i + 1] == b'%' { "%}" } else { "}}" };
            let body_start = i + 2;
            if let Some(rel_end) = template[body_start..].find(close) {
                tags.push(&template[body_start..body_start + rel_end]);
                i = body_start + rel_end + 2;
                continue;
            }
        }
        i += 1;
    }
    tags
}

fn iter_quoted_literals(tag: &str) -> Vec<&str> {
    let mut literals = Vec::new();
    let bytes = tag.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let quote = bytes[i];
        if quote == b'\'' || quote == b'"' {
            let start = i + 1;
            let mut j = start;
            while j < bytes.len() {
                if bytes[j] == b'\\' && j + 1 < bytes.len() {
                    j += 2;
                    continue;
                }
                if bytes[j] == quote {
                    literals.push(&tag[start..j]);
                    i = j + 1;
                    break;
                }
                j += 1;
            }
            if j >= bytes.len() {
                break;
            }
        } else {
            i += 1;
        }
    }
    literals
}

fn build_model_info(
    path: &Path,
    scan_root: Option<&Path>,
    header: GgufHeaderMeta,
    size_bytes: u64,
    shard_count: u16,
    modified_ms: u64,
    reasoning_profile: Option<GgufReasoningProfile>,
) -> GgufModelInfo {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_owned();
    let relative_dir = scan_root.and_then(|root| compute_relative_dir(root, path));
    let quantization = parse_quant_from_filename(&file_name)
        .or_else(|| {
            header
                .file_type
                .and_then(file_type_quant_label)
                .map(str::to_owned)
        })
        .or_else(|| parse_quant_from_parent(path));

    let display_name = resolve_display_name(
        path,
        &file_name,
        quantization.as_deref(),
        header.general_name.as_deref(),
    );
    let profile_is_reasoning = reasoning_profile
        .as_ref()
        .is_some_and(|p| p.can_disable || p.supports_reasoning_effort || p.is_fixed_reasoning);
    let is_reasoning_hint = profile_is_reasoning
        || looks_like_reasoning_model(&display_name, &file_name, header.architecture.as_deref());

    GgufModelInfo {
        path: path.to_string_lossy().into_owned(),
        file_name,
        display_name,
        relative_dir,
        architecture: header.architecture,
        quantization,
        size_bytes,
        shard_count,
        is_reasoning_hint,
        reasoning_profile,
        modified_ms,
    }
}

fn compute_relative_dir(root: &Path, file_path: &Path) -> Option<String> {
    let parent = file_path.parent()?;
    let rel = parent.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| {
            let s = c.as_os_str().to_str()?.trim();
            (!s.is_empty()).then(|| s.to_owned())
        })
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn is_informative_model_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.len() < 2 || trimmed.len() > 96 {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if KNOWN_QUANTS.iter().any(|q| *q == lower) {
        return false;
    }
    // Reject pure hex hashes (e.g., HuggingFace Hub snapshot commit SHAs).
    if trimmed.len() >= 32 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return false;
    }
    !matches!(
        lower.as_str(),
        "model"
            | "models"
            | "gguf"
            | "ggml"
            | "llm"
            | "weights"
            | "weight"
            | "hf_src"
            | "hf-src"
            | "hfsrc"
            | "hf_model"
            | "hf-model"
            | "hfmodel"
            | "hf"
            | "src"
            | "source"
            | "output"
            | "out"
            | "converted"
            | "convert"
            | "merged"
            | "merge"
            | "checkpoint"
            | "ckpt"
            | "work"
            | "tmp"
            | "temp"
            | "local"
            | "repo"
            | "snapshot"
            | "snapshots"
            | "base"
            | "instruct"
            | "chat"
            | "quant"
            | "quantized"
            | "fp16"
            | "bf16"
            | "f16"
            | "f32"
    )
}

fn normalized_name_key(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn file_type_quant_label(file_type: u32) -> Option<&'static str> {
    match file_type {
        0 => Some("F32"),
        1 => Some("F16"),
        2 => Some("Q4_0"),
        3 => Some("Q4_1"),
        7 => Some("Q8_0"),
        8 => Some("Q5_0"),
        9 => Some("Q5_1"),
        10 => Some("Q2_K"),
        11 => Some("Q3_K_S"),
        12 => Some("Q3_K_M"),
        13 => Some("Q3_K_L"),
        14 => Some("Q4_K_S"),
        15 => Some("Q4_K_M"),
        16 => Some("Q5_K_S"),
        17 => Some("Q5_K_M"),
        18 => Some("Q6_K"),
        19 => Some("IQ2_XXS"),
        20 => Some("IQ2_XS"),
        21 => Some("Q2_K_S"),
        22 => Some("IQ3_XS"),
        23 => Some("IQ3_XXS"),
        24 => Some("IQ1_S"),
        25 => Some("IQ4_NL"),
        26 => Some("IQ3_S"),
        27 => Some("IQ3_M"),
        28 => Some("IQ2_S"),
        29 => Some("IQ2_M"),
        30 => Some("IQ4_XS"),
        31 => Some("IQ1_M"),
        32 => Some("BF16"),
        36 => Some("TQ1_0"),
        37 => Some("TQ2_0"),
        _ => None,
    }
}

const KNOWN_QUANTS: &[&str] = &[
    "ud-iq1_s",
    "ud-iq1_m",
    "ud-iq2_xxs",
    "ud-iq2_xs",
    "ud-iq2_s",
    "ud-iq2_m",
    "ud-iq3_xxs",
    "ud-iq3_xs",
    "ud-iq3_s",
    "ud-iq3_m",
    "ud-iq4_xs",
    "ud-iq4_nl",
    "ud-q2_k_xl",
    "ud-q3_k_xl",
    "ud-q4_k_xl",
    "ud-q4_k_m",
    "ud-q5_k_xl",
    "ud-q6_k_xl",
    "ud-q8_k_xl",
    "iq2_xxs",
    "iq3_xxs",
    "iq2_xs",
    "iq3_xs",
    "iq4_xs",
    "iq4_nl_l",
    "iq4_nl_s",
    "iq4_nl",
    "smx2_xl",
    "smx3_xl",
    "smx4_xl",
    "iq1_s",
    "iq1_m",
    "iq2_s",
    "iq2_m",
    "iq3_s",
    "iq3_m",
    "q2_k_s",
    "q2_k_l",
    "q2_k_xl",
    "q2_k",
    "q3_k_xs",
    "q3_k_s",
    "q3_k_m",
    "q3_k_l",
    "q3_k_xl",
    "q4_k_s",
    "q4_k_m",
    "q4_k_l",
    "q4_k_xl",
    "q4_k",
    "q5_k_s",
    "q5_k_m",
    "q5_k_l",
    "q5_k_xl",
    "q5_k",
    "q6_k_l",
    "q6_k_xl",
    "q6_k",
    "q8_k_xl",
    "q8_0",
    "q4_0",
    "q4_1",
    "q5_0",
    "q5_1",
    "bf16",
    "f16",
    "f32",
    "tq1_0",
    "tq2_0",
    "mxfp4",
];

fn parse_quant_from_filename(file_name: &str) -> Option<String> {
    let lower = file_name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".gguf").unwrap_or(&lower);
    let stem = parse_shard_filename(file_name)
        .map(|s| s.base.to_ascii_lowercase())
        .unwrap_or_else(|| stem.to_owned());

    for quant in KNOWN_QUANTS {
        if stem == *quant {
            return Some(quant.to_ascii_uppercase());
        }
        for sep in ['-', '_', '.'] {
            let suffix = format!("{sep}{quant}");
            if stem.ends_with(&suffix) {
                return Some(quant.to_ascii_uppercase());
            }
            let middle = format!("{sep}{quant}{sep}");
            if stem.contains(&middle) {
                return Some(quant.to_ascii_uppercase());
            }
        }
    }
    None
}

fn parse_quant_from_parent(path: &Path) -> Option<String> {
    let parent_name = path.parent()?.file_name()?.to_str()?;
    let lower = parent_name.to_ascii_lowercase();
    KNOWN_QUANTS
        .iter()
        .find(|q| lower == **q)
        .map(|q| q.to_ascii_uppercase())
}

fn resolve_display_name(
    path: &Path,
    file_name: &str,
    quant: Option<&str>,
    general_name: Option<&str>,
) -> String {
    let file_stem = clean_stem_from_filename(file_name, quant);
    let valid_header = general_name
        .map(str::trim)
        .filter(|name| is_informative_model_name(name));

    if is_informative_model_name(&file_stem) {
        // Prefer the cleaned filename so converter placeholders like `hf_src`
        // never override the real model name, and custom variants (e.g. Abliterated)
        // remain distinct. If `general.name` matches the filename ignoring casing/separators,
        // keep its nicer capitalization (e.g. `Gemma-3-4B-IT`).
        if let Some(header_name) = valid_header
            && normalized_name_key(header_name) == normalized_name_key(&file_stem)
        {
            return header_name.to_owned();
        }
        return file_stem;
    }

    if let Some(header_name) = valid_header {
        return header_name.to_owned();
    }

    // Generic filename (e.g. `Q4_K_M.gguf` or `model.gguf`): walk up to the first
    // meaningful parent directory, skipping quant-only and converter staging folders.
    let mut cur = path.parent();
    for _ in 0..4 {
        let Some(dir) = cur else { break };
        if let Some(folder) = dir.file_name().and_then(|n| n.to_str()) {
            let trimmed = folder.trim();
            if is_informative_model_name(trimmed) {
                return trimmed.to_owned();
            }
        }
        cur = dir.parent();
    }

    if file_stem.is_empty() {
        file_name
            .strip_suffix(".gguf")
            .or_else(|| file_name.strip_suffix(".GGUF"))
            .unwrap_or(file_name)
            .to_owned()
    } else {
        file_stem
    }
}

fn clean_stem_from_filename(file_name: &str, quant: Option<&str>) -> String {
    let mut base = if let Some(shard) = parse_shard_filename(file_name) {
        shard.base
    } else {
        file_name
            .strip_suffix(".gguf")
            .or_else(|| file_name.strip_suffix(".GGUF"))
            .unwrap_or(file_name)
            .to_owned()
    };
    if let Some(q) = quant {
        let lower = base.to_ascii_lowercase();
        let q_lower = q.to_ascii_lowercase();
        if lower == q_lower {
            base.clear();
        } else {
            for sep in ['-', '_', '.'] {
                let suffix = format!("{sep}{q_lower}");
                if lower.ends_with(&suffix) && base.len() > suffix.len() {
                    base.truncate(base.len() - suffix.len());
                    break;
                }
            }
        }
    }
    base.trim_matches(['-', '_', '.', ' ']).to_owned()
}

fn looks_like_reasoning_model(display: &str, file_name: &str, arch: Option<&str>) -> bool {
    let combined = format!(
        "{} {} {}",
        display.to_ascii_lowercase(),
        file_name.to_ascii_lowercase(),
        arch.unwrap_or_default().to_ascii_lowercase()
    );
    [
        "qwen3",
        "qwen-3",
        "qwen4",
        "qwen-4",
        "qwq",
        "deepseek-r1",
        "deepseek_r1",
        "nemotron",
        "muse-glimmer",
        "muse_glimmer",
        "reasoner",
        "thinking",
        "gemma-4",
        "gemma4",
        "gpt-oss",
        "glm-4.5",
        "glm-4.6",
        "glm-4.7",
        "glm-5",
    ]
    .iter()
    .any(|needle| combined.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicU64, Ordering},
        time::SystemTime,
    };

    static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "translay-gguf-{label}-{}-{stamp}-{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_synthetic_gguf(
        path: &Path,
        name: Option<&str>,
        arch: Option<&str>,
        file_type: Option<u32>,
        extra_pad: usize,
    ) {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(GGUF_MAGIC);
        bytes.extend_from_slice(&3u32.to_le_bytes()); // version 3
        bytes.extend_from_slice(&0u64.to_le_bytes()); // tensor count

        let mut kv_count = 0u64;
        if name.is_some() {
            kv_count += 1;
        }
        if arch.is_some() {
            kv_count += 1;
        }
        if file_type.is_some() {
            kv_count += 1;
        }
        // Include an array metadata KV before general.file_type to verify skipping!
        kv_count += 1;
        bytes.extend_from_slice(&kv_count.to_le_bytes());

        let push_str = |buf: &mut Vec<u8>, s: &str| {
            buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
            buf.extend_from_slice(s.as_bytes());
        };

        if let Some(arch) = arch {
            push_str(&mut bytes, "general.architecture");
            bytes.extend_from_slice(&8u32.to_le_bytes());
            push_str(&mut bytes, arch);
        }
        if let Some(name) = name {
            push_str(&mut bytes, "general.name");
            bytes.extend_from_slice(&8u32.to_le_bytes());
            push_str(&mut bytes, name);
        }
        // Synthetic string array (e.g. tokenizer tokens) to verify array skipping.
        push_str(&mut bytes, "tokenizer.ggml.tokens");
        bytes.extend_from_slice(&9u32.to_le_bytes()); // ARRAY
        bytes.extend_from_slice(&8u32.to_le_bytes()); // STRING elements
        bytes.extend_from_slice(&2u64.to_le_bytes()); // 2 elements
        push_str(&mut bytes, "<bos>");
        push_str(&mut bytes, "<eos>");

        if let Some(ft) = file_type {
            push_str(&mut bytes, "general.file_type");
            bytes.extend_from_slice(&4u32.to_le_bytes()); // UINT32
            bytes.extend_from_slice(&ft.to_le_bytes());
        }

        bytes.resize(bytes.len() + extra_pad, 0);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn parses_single_gguf_metadata_and_reasoning_hint() {
        let dir = temp_dir("single");
        let file = dir.join("Qwen3-8B-Q4_K_M.gguf");
        write_synthetic_gguf(&file, Some("Qwen3-8B"), Some("qwen3"), Some(15), 1024);

        let info = inspect_gguf_file(&file).unwrap();
        assert_eq!(info.display_name, "Qwen3-8B");
        assert_eq!(info.architecture.as_deref(), Some("qwen3"));
        assert_eq!(info.quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(info.shard_count, 1);
        assert!(info.is_reasoning_hint);
        assert!(info.size_bytes >= 1024);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scans_deep_company_folders_merges_shards_and_filters_mmproj() {
        let dir = temp_dir("scan-deep");
        // Flat file
        write_synthetic_gguf(
            &dir.join("gemma-3-4b-it-Q8_0.gguf"),
            Some("Gemma-3-4B-IT"),
            Some("gemma3"),
            Some(7),
            500,
        );
        // 4-level company -> family -> model -> quant folder with 3 shards
        let deep_shards = dir
            .join("Qwen")
            .join("Qwen3")
            .join("Qwen3-14B")
            .join("Q4_K_M");
        write_synthetic_gguf(
            &deep_shards.join("Qwen3-14B-Q4_K_M-00001-of-00003.gguf"),
            Some("Qwen3-14B"),
            Some("qwen3"),
            Some(15),
            1000,
        );
        write_synthetic_gguf(
            &deep_shards.join("Qwen3-14B-Q4_K_M-00002-of-00003.gguf"),
            None,
            None,
            None,
            1200,
        );
        write_synthetic_gguf(
            &deep_shards.join("Qwen3-14B-Q4_K_M-00003-of-00003.gguf"),
            None,
            None,
            None,
            800,
        );
        // Company folder where file is simply named `Q4_K_M.gguf` inside `DeepSeek/DeepSeek-R1-8B/`
        let generic_name = dir
            .join("DeepSeek")
            .join("DeepSeek-R1-8B")
            .join("Q4_K_M.gguf");
        write_synthetic_gguf(&generic_name, None, Some("qwen2"), None, 600);

        // Auxiliary mmproj nested inside a company folder
        write_synthetic_gguf(
            &dir.join("Qwen").join("mmproj-model-f16.gguf"),
            Some("mmproj"),
            Some("clip"),
            Some(1),
            100,
        );
        // Corrupt non-GGUF file should be ignored cleanly
        fs::write(dir.join("broken.gguf"), b"not a gguf file").unwrap();

        let scan = scan_gguf_directory(&dir).unwrap();
        assert_eq!(scan.models.len(), 3);
        assert_eq!(scan.ignored_auxiliary, vec!["mmproj-model-f16.gguf"]);

        let gemma = scan
            .models
            .iter()
            .find(|m| m.display_name == "Gemma-3-4B-IT")
            .unwrap();
        assert_eq!(gemma.relative_dir, None);

        let deepseek = scan
            .models
            .iter()
            .find(|m| m.display_name == "DeepSeek-R1-8B")
            .unwrap();
        assert_eq!(deepseek.quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(
            deepseek.relative_dir.as_deref(),
            Some("DeepSeek/DeepSeek-R1-8B")
        );
        assert!(deepseek.is_reasoning_hint);

        let qwen = scan
            .models
            .iter()
            .find(|m| m.display_name == "Qwen3-14B")
            .unwrap();
        assert_eq!(qwen.shard_count, 3);
        assert!(qwen.path.ends_with("00001-of-00003.gguf"));
        assert!(qwen.size_bytes >= 3000);
        assert_eq!(
            qwen.relative_dir.as_deref(),
            Some("Qwen/Qwen3/Qwen3-14B/Q4_K_M")
        );

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn handles_massive_tokenizer_arrays_in_single_header_read() {
        let dir = temp_dir("huge-vocab");
        let file = dir.join("Qwen3-32B-Q4_K_M.gguf");
        let mut bytes = Vec::new();
        bytes.extend_from_slice(GGUF_MAGIC);
        bytes.extend_from_slice(&3u32.to_le_bytes());
        bytes.extend_from_slice(&0u64.to_le_bytes());
        bytes.extend_from_slice(&3u64.to_le_bytes()); // 3 KVs

        let push_str = |buf: &mut Vec<u8>, s: &str| {
            buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
            buf.extend_from_slice(s.as_bytes());
        };
        push_str(&mut bytes, "general.architecture");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut bytes, "qwen3");

        push_str(&mut bytes, "general.name");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut bytes, "Qwen3-32B");

        // Simulated 150,000-entry tokenizer string array
        push_str(&mut bytes, "tokenizer.ggml.tokens");
        bytes.extend_from_slice(&9u32.to_le_bytes());
        bytes.extend_from_slice(&8u32.to_le_bytes());
        bytes.extend_from_slice(&150_000u64.to_le_bytes());
        bytes.resize(bytes.len() + 128 * 1024, b'a');
        fs::write(&file, bytes).unwrap();

        let info = inspect_gguf_file(&file).unwrap();
        assert_eq!(info.display_name, "Qwen3-32B");
        assert_eq!(info.architecture.as_deref(), Some("qwen3"));
        assert_eq!(info.quantization.as_deref(), Some("Q4_K_M"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_mmproj_and_invalid_gguf_on_single_file_inspect() {
        let dir = temp_dir("reject");
        let mmproj = dir.join("mmproj-f16.gguf");
        write_synthetic_gguf(&mmproj, None, None, None, 10);
        assert!(inspect_gguf_file(&mmproj).is_err());

        let bad = dir.join("fake.gguf");
        fs::write(&bad, b"BAD!").unwrap();
        assert!(inspect_gguf_file(&bad).is_err());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn prefers_real_filename_over_converter_placeholder_like_hf_src() {
        let dir = temp_dir("hf-src");
        let nv_dir = dir.join("NVIDIA").join("Nemotron-3-Nano");
        let nv_file = nv_dir.join("NVIDIA-Nemotron-3-Nano-30B-A3B-UD-Q4_K_XL.gguf");
        write_synthetic_gguf(&nv_file, Some("hf_src"), Some("nemotron"), Some(15), 256);

        let qwen_dir = dir.join("Qwen").join("Qwen3-8B-Abliterated").join("hf_src");
        let qwen_file = qwen_dir.join("Q4_K_M.gguf");
        write_synthetic_gguf(&qwen_file, Some("hf_src"), Some("qwen3"), Some(15), 256);

        let scan = scan_gguf_directory(&dir).unwrap();
        assert_eq!(scan.models.len(), 2);

        let nv = scan
            .models
            .iter()
            .find(|m| m.file_name.contains("Nemotron"))
            .unwrap();
        assert_eq!(nv.display_name, "NVIDIA-Nemotron-3-Nano-30B-A3B");
        assert_eq!(nv.quantization.as_deref(), Some("UD-Q4_K_XL"));
        assert!(nv.is_reasoning_hint);

        let qwen = scan
            .models
            .iter()
            .find(|m| m.file_name == "Q4_K_M.gguf")
            .unwrap();
        assert_eq!(qwen.display_name, "Qwen3-8B-Abliterated");
        assert_eq!(qwen.quantization.as_deref(), Some("Q4_K_M"));

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn parses_real_world_chat_template_reasoning_profiles() {
        // 1. Muse Glimmer 1.5: cannot disable, supports low/medium/high/xhigh (defaults to xhigh).
        let muse_tpl = r#"
{%- set reasoning_effort = reasoning_effort | default('xhigh', true) -%}
{%- set reasoning_effort_map = {'low': 8, 'medium': 32, 'high': 256, 'xhigh': 512} -%}
{%- if not (reasoning_effort is string and reasoning_effort in reasoning_effort_map) -%}
    {{- raise_exception('Unsupported reasoning_effort: ' ~ reasoning_effort ~ '. Expected one of: low, medium, high, xhigh.') -}}
{%- endif -%}
"#;
        let muse = parse_chat_template_reasoning_profile(muse_tpl);
        assert!(!muse.supports_enable_thinking);
        assert!(!muse.can_disable);
        assert!(muse.supports_reasoning_effort);
        assert_eq!(muse.disable_effort, None);
        assert_eq!(muse.effort_levels, vec!["low", "medium", "high", "xhigh"]);
        assert_eq!(muse.minimum_effort(), Some("low"));
        assert_eq!(muse.enabled_effort_when_non_disableable(), Some("medium"));

        // 2. Qwen 4: can disable via enable_thinking or 'off', only has low/high/xhigh (no medium).
        let qwen4_tpl = r#"
{%- set enable_thinking = enable_thinking | default(none) -%}
{%- set reasoning_effort = reasoning_effort | default(none) -%}
{%- if reasoning_effort is not none and reasoning_effort not in ('xhigh', 'high', 'low', 'off') -%}
    {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported efforts are xhigh, high, low and off.') -}}
{%- endif -%}
"#;
        let qwen4 = parse_chat_template_reasoning_profile(qwen4_tpl);
        assert!(qwen4.supports_enable_thinking);
        assert!(qwen4.can_disable);
        assert!(qwen4.supports_reasoning_effort);
        assert_eq!(qwen4.disable_effort.as_deref(), Some("off"));
        assert_eq!(qwen4.effort_levels, vec!["low", "high", "xhigh"]);
        assert_eq!(qwen4.enabled_effort_when_disableable(), Some("low"));

        // 3. Gemma 4 / Nemotron: pure boolean enable_thinking switch, no effort levels.
        let gemma_tpl = r#"
{%- set enable_thinking = enable_thinking | default(false) -%}
{%- if enable_thinking -%}<|think|>{%- endif -%}
"#;
        let gemma = parse_chat_template_reasoning_profile(gemma_tpl);
        assert!(gemma.supports_enable_thinking);
        assert!(gemma.can_disable);
        assert!(!gemma.supports_reasoning_effort);
        assert!(gemma.effort_levels.is_empty());
        assert_eq!(gemma.enabled_effort_when_disableable(), None);

        // 4. Cannot-disable model with only low/high/xhigh (no medium) -> ON must use high.
        let low_high_only_tpl = r#"
{%- set reasoning_effort = reasoning_effort | default('high') -%}
{%- if reasoning_effort not in ('low', 'high', 'xhigh') -%}{{- raise_exception('bad') -}}{%- endif -%}
"#;
        let low_high = parse_chat_template_reasoning_profile(low_high_only_tpl);
        assert!(!low_high.can_disable);
        assert!(low_high.supports_reasoning_effort);
        assert_eq!(low_high.effort_levels, vec!["low", "high", "xhigh"]);
        assert_eq!(low_high.minimum_effort(), Some("low"));
        assert_eq!(low_high.enabled_effort_when_non_disableable(), Some("high"));

        // 5. Fixed reasoning (DeepSeek-R1 style: <think> tag, no controls).
        let r1_tpl = r#"<|User|>{{ message['content'] }}<|Assistant|><think>"#;
        let r1 = parse_chat_template_reasoning_profile(r1_tpl);
        assert!(!r1.can_disable);
        assert!(!r1.supports_reasoning_effort);
        assert!(r1.is_fixed_reasoning);

        // 6. Plain chat model (no thinking controls or markers).
        let plain_tpl = r#"<|user|>{{ message['content'] }}<|assistant|>"#;
        let plain = parse_chat_template_reasoning_profile(plain_tpl);
        assert!(!plain.can_disable);
        assert!(!plain.supports_reasoning_effort);
        assert!(!plain.is_fixed_reasoning);
    }

    #[test]
    fn inspect_gguf_file_reads_chat_template_past_tokenizer_array() {
        let dir = temp_dir("template-stream");
        let file = dir.join("Qwen4-35B-A3B-Heretic-SMX3_XL.gguf");
        let mut bytes = Vec::new();
        bytes.extend_from_slice(GGUF_MAGIC);
        bytes.extend_from_slice(&3u32.to_le_bytes());
        bytes.extend_from_slice(&0u64.to_le_bytes());
        bytes.extend_from_slice(&4u64.to_le_bytes());

        let push_str = |buf: &mut Vec<u8>, s: &str| {
            buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
            buf.extend_from_slice(s.as_bytes());
        };
        push_str(&mut bytes, "general.architecture");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut bytes, "qwen4exp");

        push_str(&mut bytes, "general.name");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut bytes, "Hf_Model");

        // 6,000-entry tokenizer array exceeding the 64KB fast header slice.
        push_str(&mut bytes, "tokenizer.ggml.tokens");
        bytes.extend_from_slice(&9u32.to_le_bytes());
        bytes.extend_from_slice(&8u32.to_le_bytes());
        bytes.extend_from_slice(&6000u64.to_le_bytes());
        for i in 0..6000u32 {
            push_str(&mut bytes, &format!("tok_{i:06}_abcdef"));
        }

        push_str(&mut bytes, "tokenizer.chat_template");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        push_str(
            &mut bytes,
            "{%- set enable_thinking = enable_thinking | default(none) -%}\
             {%- if reasoning_effort not in ('off', 'low', 'high', 'xhigh') -%}{%- endif -%}",
        );

        fs::write(&file, bytes).unwrap();
        let info = inspect_gguf_file(&file).unwrap();
        assert_eq!(info.display_name, "Qwen4-35B-A3B-Heretic");
        assert_eq!(info.quantization.as_deref(), Some("SMX3_XL"));
        assert!(info.is_reasoning_hint);
        let profile = info
            .reasoning_profile
            .expect("chat_template should be probed");
        assert!(profile.can_disable);
        assert!(profile.supports_enable_thinking);
        assert_eq!(profile.disable_effort.as_deref(), Some("off"));
        assert_eq!(profile.effort_levels, vec!["low", "high", "xhigh"]);

        fs::remove_dir_all(dir).unwrap();
    }
}
