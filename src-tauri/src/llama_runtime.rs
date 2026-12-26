use std::{
    collections::{HashMap, VecDeque, hash_map::RandomState},
    env, fs,
    hash::{BuildHasher, Hasher},
    io::{BufRead, BufReader},
    net::TcpListener,
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tracing::{info, warn};
use translay_core::{
    gguf::{GgufModelInfo, GgufReasoningProfile, inspect_gguf_file},
    model_config::{LocalLlamaConfig, UiLanguage, validate_local_llama_config},
};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    },
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(160);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_STDERR_LINES: usize = 80;
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(20);
pub const LLAMA_RUNTIME_STATUS_EVENT: &str = "llama-runtime-status";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaServerInfo {
    pub found: bool,
    pub path: Option<String>,
    pub accelerator: String,
    pub source: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LlamaRuntimePhase {
    #[default]
    Stopped,
    Starting,
    Running,
    Error,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LlamaErrorKind {
    #[default]
    None,
    EngineMissing,
    ModelMissing,
    Oom,
    IncompatibleModel,
    InvalidArgs,
    ProcessExited,
    Timeout,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaRuntimeSnapshot {
    pub phase: LlamaRuntimePhase,
    pub port: Option<u16>,
    pub active_model_path: Option<String>,
    pub active_model_name: Option<String>,
    pub active_launch_signature: Option<String>,
    pub accelerator: String,
    pub error_kind: LlamaErrorKind,
    pub error_message: Option<String>,
    pub log_tail: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct ResolvedLlamaEndpoint {
    pub base_url: String,
    pub api_key: String,
    pub model_name: String,
    pub reasoning_profile: Option<GgufReasoningProfile>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchSpec {
    pub server_path: PathBuf,
    pub accelerator: String,
    pub supports_auto_fit: bool,
    pub model_path: PathBuf,
    pub model_display_name: String,
    pub model_reasoning_name: String,
    pub reasoning_profile: Option<GgufReasoningProfile>,
    pub gpu_layers: i32,
    pub ctx_size: u32,
    pub extra_args: Vec<String>,
    pub signature: String,
}

/// Ensures Windows terminates `llama-server.exe` automatically if Translay exits
/// unexpectedly or is force-killed from Task Manager.
struct KillOnCloseJob(HANDLE);

// SAFETY: A Win32 Job Object handle is process-wide and safe to send/share across threads
// when access to lifecycle operations is synchronized.
unsafe impl Send for KillOnCloseJob {}
unsafe impl Sync for KillOnCloseJob {}

impl KillOnCloseJob {
    fn create() -> Option<Self> {
        let handle = unsafe { CreateJobObjectW(None, None) }.ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let result = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if result.is_err() {
            unsafe {
                let _ = CloseHandle(handle);
            }
            return None;
        }
        Some(Self(handle))
    }

    fn assign(&self, child: &Child) {
        let process_handle = HANDLE(child.as_raw_handle() as *mut _);
        if let Err(error) = unsafe { AssignProcessToJobObject(self.0, process_handle) } {
            warn!(%error, "could not attach llama-server process to kill-on-close job");
        }
    }
}

impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct ManagedProcess {
    child: Child,
    _job: Option<KillOnCloseJob>,
    port: u16,
    api_key: String,
    spec: LaunchSpec,
    last_activity: Instant,
    idle_unload_minutes: u32,
}

struct RuntimeState {
    phase: LlamaRuntimePhase,
    generation: u64,
    process: Option<ManagedProcess>,
    starting_spec: Option<LaunchSpec>,
    error_kind: LlamaErrorKind,
    error_message: Option<String>,
    last_log_tail: Vec<String>,
    emitter: Option<AppHandle>,
}

impl Default for RuntimeState {
    fn default() -> Self {
        Self {
            phase: LlamaRuntimePhase::Stopped,
            generation: 0,
            process: None,
            starting_spec: None,
            error_kind: LlamaErrorKind::None,
            error_message: None,
            last_log_tail: Vec::new(),
            emitter: None,
        }
    }
}

impl RuntimeState {
    fn snapshot(&self) -> LlamaRuntimeSnapshot {
        match (&self.phase, &self.process, &self.starting_spec) {
            (LlamaRuntimePhase::Running, Some(proc), _) => LlamaRuntimeSnapshot {
                phase: LlamaRuntimePhase::Running,
                port: Some(proc.port),
                active_model_path: Some(proc.spec.model_path.to_string_lossy().into_owned()),
                active_model_name: Some(proc.spec.model_display_name.clone()),
                active_launch_signature: Some(proc.spec.signature.clone()),
                accelerator: proc.spec.accelerator.clone(),
                error_kind: LlamaErrorKind::None,
                error_message: None,
                log_tail: Vec::new(),
            },
            (LlamaRuntimePhase::Starting, _, Some(spec)) => LlamaRuntimeSnapshot {
                phase: LlamaRuntimePhase::Starting,
                port: None,
                active_model_path: Some(spec.model_path.to_string_lossy().into_owned()),
                active_model_name: Some(spec.model_display_name.clone()),
                active_launch_signature: Some(spec.signature.clone()),
                accelerator: spec.accelerator.clone(),
                error_kind: LlamaErrorKind::None,
                error_message: None,
                log_tail: Vec::new(),
            },
            (LlamaRuntimePhase::Error, _, _) => LlamaRuntimeSnapshot {
                phase: LlamaRuntimePhase::Error,
                port: None,
                active_model_path: None,
                active_model_name: None,
                active_launch_signature: None,
                accelerator: String::new(),
                error_kind: self.error_kind,
                error_message: self.error_message.clone(),
                log_tail: self.last_log_tail.clone(),
            },
            _ => LlamaRuntimeSnapshot::default(),
        }
    }
}

#[derive(Clone)]
pub struct LlamaRuntime {
    state: Arc<Mutex<RuntimeState>>,
    /// Serializes startup / restart / stop transitions without holding `state` across `.await`.
    lifecycle: Arc<tokio::sync::Mutex<()>>,
    http: Client,
}

impl Default for LlamaRuntime {
    fn default() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap_or_default();
        Self {
            state: Arc::new(Mutex::new(RuntimeState::default())),
            lifecycle: Arc::new(tokio::sync::Mutex::new(())),
            http,
        }
    }
}

impl LlamaRuntime {
    pub fn attach_app(&self, app: AppHandle) {
        {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.emitter = Some(app);
        }
        self.spawn_idle_watcher();
    }

    pub fn snapshot(&self) -> LlamaRuntimeSnapshot {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        reap_exited_process(&mut state);
        state.snapshot()
    }

    pub fn is_warm_for(&self, config: &LocalLlamaConfig) -> bool {
        let Ok(spec) = build_launch_spec(config, UiLanguage::ZhCn) else {
            return false;
        };
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        reap_exited_process(&mut state);
        state.phase == LlamaRuntimePhase::Running
            && state
                .process
                .as_ref()
                .is_some_and(|p| p.spec.signature == spec.signature)
    }

    pub fn update_idle_minutes(&self, idle_unload_minutes: u32) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(proc) = state.process.as_mut() {
            proc.idle_unload_minutes = idle_unload_minutes;
        }
    }

    pub fn record_activity(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(proc) = state.process.as_mut() {
            proc.last_activity = Instant::now();
        }
    }

    /// Ensures `llama-server.exe` is running with the configured model and flags.
    /// Single-flight serialized: concurrent requests reuse the same warm process.
    pub async fn ensure_ready(
        &self,
        config: &LocalLlamaConfig,
        language: UiLanguage,
    ) -> Result<ResolvedLlamaEndpoint, String> {
        let _guard = self.lifecycle.lock().await;
        let spec = match build_launch_spec(config, language) {
            Ok(spec) => spec,
            Err((kind, message)) => {
                self.commit_error(kind, message.clone(), Vec::new());
                return Err(message);
            }
        };

        // Fast path: already warm with exact same launch specification.
        {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            reap_exited_process(&mut state);
            if state.phase == LlamaRuntimePhase::Running
                && let Some(proc) = state.process.as_mut()
                && proc.spec.signature == spec.signature
            {
                proc.last_activity = Instant::now();
                proc.idle_unload_minutes = config.idle_unload_minutes;
                return Ok(endpoint_from_process(proc));
            }
        }

        // Different model/args or stopped: stop any existing child first.
        self.kill_current_process_locked();

        let generation = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.generation = state.generation.wrapping_add(1);
            state.phase = LlamaRuntimePhase::Starting;
            state.starting_spec = Some(spec.clone());
            state.error_kind = LlamaErrorKind::None;
            state.error_message = None;
            state.last_log_tail.clear();
            state.generation
        };
        self.emit_status();

        let port = match reserve_loopback_port() {
            Ok(port) => port,
            Err(error) => {
                self.commit_error(LlamaErrorKind::ProcessExited, error.clone(), Vec::new());
                return Err(error);
            }
        };
        let api_key = generate_ephemeral_token();
        let args = build_launch_args(&spec, port, &api_key);

        let mut command = Command::new(&spec.server_path);
        command
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(parent) = spec.server_path.parent() {
            command.current_dir(parent);
        }

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let message = if language.is_english() {
                    format!("Failed to start llama-server.exe: {error}")
                } else {
                    format!("无法启动 llama-server.exe：{error}")
                };
                self.commit_error(LlamaErrorKind::EngineMissing, message.clone(), Vec::new());
                return Err(message);
            }
        };

        let job = KillOnCloseJob::create();
        if let Some(job_ref) = job.as_ref() {
            job_ref.assign(&child);
        }

        let stderr_lines = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_STDERR_LINES)));
        if let Some(stderr) = child.stderr.take() {
            spawn_stderr_collector(stderr, stderr_lines.clone());
        }

        let managed = ManagedProcess {
            child,
            _job: job,
            port,
            api_key,
            spec: spec.clone(),
            last_activity: Instant::now(),
            idle_unload_minutes: config.idle_unload_minutes,
        };
        {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.generation != generation {
                drop(state);
                let mut managed = managed;
                let _ = managed.child.kill();
                let _ = managed.child.wait();
                return Err(cancelled_start_message(language));
            }
            state.process = Some(managed);
        }

        info!(
            application = "Translay",
            capture_method = "llama-runtime",
            port,
            model = %spec.model_display_name,
            accelerator = %spec.accelerator,
            "starting managed llama-server"
        );

        let health_url = format!("http://127.0.0.1:{port}/health");
        let deadline = Instant::now() + STARTUP_TIMEOUT;

        loop {
            // Check cancellation or unexpected child termination.
            let exit_status = {
                let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                if state.generation != generation {
                    return Err(cancelled_start_message(language));
                }
                match state.process.as_mut() {
                    Some(proc) => match proc.child.try_wait() {
                        Ok(Some(status)) => Some(status),
                        Ok(None) => None,
                        Err(_) => None,
                    },
                    None => return Err(cancelled_start_message(language)),
                }
            };

            if let Some(status) = exit_status {
                // Allow a brief window for the stderr reader thread to flush trailing lines.
                tokio::time::sleep(Duration::from_millis(80)).await;
                let tail = read_stderr_tail(&stderr_lines);
                self.kill_current_process_locked();
                let (kind, message) = classify_stderr_failure(
                    &tail,
                    status.code(),
                    &spec.model_display_name,
                    language,
                );
                self.commit_error(kind, message.clone(), tail);
                return Err(message);
            }

            if let Ok(response) = self.http.get(&health_url).send().await
                && response.status().is_success()
            {
                let endpoint = {
                    let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
                    if state.generation != generation {
                        return Err(cancelled_start_message(language));
                    }
                    state.phase = LlamaRuntimePhase::Running;
                    state.starting_spec = None;
                    state.error_kind = LlamaErrorKind::None;
                    state.error_message = None;
                    if let Some(proc) = state.process.as_mut() {
                        proc.last_activity = Instant::now();
                        endpoint_from_process(proc)
                    } else {
                        return Err(cancelled_start_message(language));
                    }
                };
                self.emit_status();
                info!(
                    application = "Translay",
                    capture_method = "llama-runtime",
                    port,
                    model = %spec.model_display_name,
                    "managed llama-server is ready"
                );
                return Ok(endpoint);
            }

            if Instant::now() >= deadline {
                let tail = read_stderr_tail(&stderr_lines);
                self.kill_current_process_locked();
                let message = if language.is_english() {
                    format!(
                        "Timed out while loading {}. Check available VRAM or try a smaller quantization.",
                        spec.model_display_name
                    )
                } else {
                    format!(
                        "加载 {} 超时，请检查显存占用或改用更小量化版本",
                        spec.model_display_name
                    )
                };
                self.commit_error(LlamaErrorKind::Timeout, message.clone(), tail);
                return Err(message);
            }

            tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
        }
    }

    /// Stops any running or starting `llama-server.exe` immediately and frees VRAM.
    pub fn stop_now(&self) -> LlamaRuntimeSnapshot {
        let mut process_to_kill = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.generation = state.generation.wrapping_add(1);
            state.phase = LlamaRuntimePhase::Stopped;
            state.starting_spec = None;
            state.error_kind = LlamaErrorKind::None;
            state.error_message = None;
            state.last_log_tail.clear();
            state.process.take()
        };
        if let Some(proc) = process_to_kill.as_mut() {
            terminate_process(&mut proc.child);
        }
        drop(process_to_kill);
        self.emit_status();
        self.snapshot()
    }

    fn kill_current_process_locked(&self) {
        let mut proc = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.process.take()
        };
        if let Some(managed) = proc.as_mut() {
            terminate_process(&mut managed.child);
        }
    }

    fn commit_error(&self, kind: LlamaErrorKind, message: String, log_tail: Vec<String>) {
        {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.phase = LlamaRuntimePhase::Error;
            state.starting_spec = None;
            state.error_kind = kind;
            state.error_message = Some(message);
            state.last_log_tail = log_tail;
        }
        self.emit_status();
    }

    fn emit_status(&self) {
        let (emitter, snapshot) = {
            let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            (state.emitter.clone(), state.snapshot())
        };
        if let Some(app) = emitter {
            let _ = app.emit(LLAMA_RUNTIME_STATUS_EVENT, snapshot);
        }
    }

    fn spawn_idle_watcher(&self) {
        let runtime = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
                let should_unload = {
                    let mut state = runtime.state.lock().unwrap_or_else(|e| e.into_inner());
                    reap_exited_process(&mut state);
                    if state.phase == LlamaRuntimePhase::Running
                        && let Some(proc) = state.process.as_ref()
                        && proc.idle_unload_minutes > 0
                    {
                        proc.last_activity.elapsed()
                            >= Duration::from_secs(u64::from(proc.idle_unload_minutes) * 60)
                    } else {
                        false
                    }
                };
                if should_unload {
                    info!(
                        application = "Translay",
                        capture_method = "llama-runtime",
                        "unloading idle llama-server process to release VRAM"
                    );
                    let _ = runtime.stop_now();
                }
            }
        });
    }
}

impl Drop for LlamaRuntime {
    fn drop(&mut self) {
        // Only terminate when the final handle is dropped.
        if Arc::strong_count(&self.state) == 1 {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(mut proc) = state.process.take() {
                terminate_process(&mut proc.child);
            }
        }
    }
}

fn terminate_process(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn reap_exited_process(state: &mut RuntimeState) {
    if state.phase != LlamaRuntimePhase::Running {
        return;
    }
    let exited = state
        .process
        .as_mut()
        .is_some_and(|proc| matches!(proc.child.try_wait(), Ok(Some(_))));
    if exited {
        state.process = None;
        state.phase = LlamaRuntimePhase::Stopped;
    }
}

fn endpoint_from_process(proc: &ManagedProcess) -> ResolvedLlamaEndpoint {
    ResolvedLlamaEndpoint {
        base_url: format!("http://127.0.0.1:{}/v1", proc.port),
        api_key: proc.api_key.clone(),
        model_name: proc.spec.model_reasoning_name.clone(),
        reasoning_profile: proc.spec.reasoning_profile.clone(),
    }
}

fn cancelled_start_message(language: UiLanguage) -> String {
    if language.is_english() {
        "Model startup was cancelled.".to_owned()
    } else {
        "已取消模型启动".to_owned()
    }
}

fn spawn_stderr_collector(stderr: std::process::ChildStderr, buffer: Arc<Mutex<VecDeque<String>>>) {
    let _ = std::thread::Builder::new()
        .name("translay-llama-stderr".into())
        .spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let mut guard = buffer.lock().unwrap_or_else(|e| e.into_inner());
                if guard.len() >= MAX_STDERR_LINES {
                    guard.pop_front();
                }
                guard.push_back(trimmed.to_owned());
            }
        });
}

fn read_stderr_tail(buffer: &Arc<Mutex<VecDeque<String>>>) -> Vec<String> {
    buffer
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .cloned()
        .collect()
}

fn reserve_loopback_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("无法分配本机空闲端口：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法读取本机端口：{e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn generate_ephemeral_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let mut h1 = RandomState::new().build_hasher();
    let mut h2 = RandomState::new().build_hasher();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    h1.write_u128(nanos);
    h1.write_u64(seq);
    h2.write_u32(std::process::id());
    h2.write_u128(nanos ^ 0xA5A5_5A5A_1234_5678);
    format!("tl-{:016x}{:016x}", h1.finish(), h2.finish())
}

fn normalize_path_key(raw: &str) -> String {
    raw.trim().replace('/', "\\").to_ascii_lowercase()
}

pub fn build_launch_spec(
    config: &LocalLlamaConfig,
    language: UiLanguage,
) -> Result<LaunchSpec, (LlamaErrorKind, String)> {
    if let Err(msg) = validate_local_llama_config(config, language) {
        return Err((LlamaErrorKind::InvalidArgs, msg));
    }
    let server = detect_llama_server(&config.server_path);
    let Some(server_path_str) = server.path else {
        return Err((
            LlamaErrorKind::EngineMissing,
            if language.is_english() {
                "llama-server.exe not found. Select it in Settings → Model → Engine.".to_owned()
            } else {
                "未找到 llama-server.exe，请在「配置 → 模型 → 引擎」中指定路径".to_owned()
            },
        ));
    };

    let model_raw = config.selected_model_path.trim();
    if model_raw.is_empty() {
        return Err((
            LlamaErrorKind::ModelMissing,
            if language.is_english() {
                "No local GGUF model selected. Choose a .gguf file or folder in Settings."
                    .to_owned()
            } else {
                "尚未选择本地 GGUF 模型，请在「配置 → 模型」中选择文件或目录".to_owned()
            },
        ));
    }
    let model_path = PathBuf::from(model_raw);
    let info: GgufModelInfo = inspect_gguf_file(&model_path).map_err(|err| {
        let message = if language.is_english() {
            format!("Invalid or missing GGUF model file: {err}")
        } else {
            err
        };
        (LlamaErrorKind::ModelMissing, message)
    })?;

    let extra_args = split_extra_args(&config.extra_args, language)
        .map_err(|msg| (LlamaErrorKind::InvalidArgs, msg))?;

    let signature = format!(
        "{}|{}|{}|{}|{}",
        normalize_path_key(&server_path_str),
        normalize_path_key(&info.path),
        config.gpu_layers,
        config.ctx_size,
        config.extra_args.trim()
    );
    let model_reasoning_name = info
        .architecture
        .as_deref()
        .map(|arch| format!("{} {}", info.display_name, arch))
        .unwrap_or_else(|| info.display_name.clone());

    let server_path = PathBuf::from(&server_path_str);
    let supports_auto_fit = server_supports_auto_fit(&server_path);

    Ok(LaunchSpec {
        server_path,
        accelerator: server.accelerator,
        supports_auto_fit,
        model_path: PathBuf::from(&info.path),
        model_display_name: info.display_name,
        model_reasoning_name,
        reasoning_profile: info.reasoning_profile,
        gpu_layers: config.gpu_layers,
        ctx_size: config.ctx_size,
        extra_args,
        signature,
    })
}

fn server_supports_auto_fit(server_path: &Path) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let key = normalize_path_key(&server_path.to_string_lossy());
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock()
        && let Some(&cached) = guard.get(&key)
    {
        return cached;
    }
    let supported = Command::new(server_path)
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .is_some_and(|out| {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            stdout.contains("--fit") || stderr.contains("--fit")
        });
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, supported);
    }
    supported
}

pub fn build_launch_args(spec: &LaunchSpec, port: u16, api_key: &str) -> Vec<String> {
    let mut args = vec![
        "--host".to_owned(),
        "127.0.0.1".to_owned(),
        "--port".to_owned(),
        port.to_string(),
        "-m".to_owned(),
        spec.model_path.to_string_lossy().into_owned(),
        "--api-key".to_owned(),
        api_key.to_owned(),
        "-c".to_owned(),
        spec.ctx_size.to_string(),
    ];
    let has_ngl = spec.extra_args.iter().any(|arg| {
        arg == "-ngl"
            || arg == "--gpu-layers"
            || arg == "--n-gpu-layers"
            || arg.starts_with("-ngl=")
            || arg.starts_with("--gpu-layers=")
            || arg.starts_with("--n-gpu-layers=")
    });
    if !has_ngl {
        let ngl = if spec.gpu_layers < 0 {
            if spec.supports_auto_fit {
                "auto".to_owned()
            } else {
                "999".to_owned()
            }
        } else {
            spec.gpu_layers.to_string()
        };
        args.push("-ngl".to_owned());
        args.push(ngl);
    }
    args.push("--jinja".to_owned());
    let has_parallel = spec.extra_args.iter().any(|arg| {
        arg == "-np"
            || arg == "--parallel"
            || arg.starts_with("--parallel=")
            || arg.starts_with("-np=")
    });
    if !has_parallel {
        args.push("-np".to_owned());
        args.push("1".to_owned());
    }
    args.extend(spec.extra_args.iter().cloned());
    args
}

/// Detects `llama-server.exe` from custom path, PATH, app directory, or common Windows folders.
pub fn detect_llama_server(configured_path: &str) -> LlamaServerInfo {
    let trimmed = configured_path.trim();
    if !trimmed.is_empty() {
        let candidate = PathBuf::from(trimmed);
        if candidate.is_file() {
            return LlamaServerInfo {
                found: true,
                accelerator: detect_accelerator_near(&candidate),
                path: Some(candidate.to_string_lossy().into_owned()),
                source: "custom".to_owned(),
            };
        }
        return LlamaServerInfo {
            found: false,
            path: None,
            accelerator: String::new(),
            source: "custom_missing".to_owned(),
        };
    }

    if let Some(found) = find_on_path("llama-server.exe") {
        return LlamaServerInfo {
            found: true,
            accelerator: detect_accelerator_near(&found),
            path: Some(found.to_string_lossy().into_owned()),
            source: "path".to_owned(),
        };
    }

    if let Ok(exe) = env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for rel in [
            "llama-server.exe",
            "llama\\llama-server.exe",
            "bin\\llama-server.exe",
        ] {
            let candidate = dir.join(rel);
            if candidate.is_file() {
                return LlamaServerInfo {
                    found: true,
                    accelerator: detect_accelerator_near(&candidate),
                    path: Some(candidate.to_string_lossy().into_owned()),
                    source: "bundled".to_owned(),
                };
            }
        }
    }

    for candidate in common_windows_llama_paths() {
        if candidate.is_file() {
            return LlamaServerInfo {
                found: true,
                accelerator: detect_accelerator_near(&candidate),
                path: Some(candidate.to_string_lossy().into_owned()),
                source: "detected".to_owned(),
            };
        }
    }

    LlamaServerInfo {
        found: false,
        path: None,
        accelerator: String::new(),
        source: "missing".to_owned(),
    }
}

fn find_on_path(binary: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn common_windows_llama_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
        let base = PathBuf::from(&local_app_data);
        candidates.push(base.join("llama.cpp").join("llama-server.exe"));
        candidates.push(
            base.join("Programs")
                .join("llama.cpp")
                .join("llama-server.exe"),
        );
    }
    if let Ok(user_profile) = env::var("USERPROFILE") {
        let home = PathBuf::from(&user_profile);
        candidates.push(home.join("llama.cpp").join("llama-server.exe"));
        candidates.push(
            home.join("llama.cpp")
                .join("build")
                .join("bin")
                .join("Release")
                .join("llama-server.exe"),
        );
        candidates.push(home.join("scoop").join("shims").join("llama-server.exe"));
    }
    if let Ok(pf) = env::var("ProgramFiles") {
        candidates.push(PathBuf::from(pf).join("llama.cpp").join("llama-server.exe"));
    }
    candidates.push(PathBuf::from(r"C:\llama.cpp\llama-server.exe"));
    candidates.push(PathBuf::from(r"C:\Tools\llama.cpp\llama-server.exe"));
    candidates.push(PathBuf::from(r"D:\Tools\llama.cpp\llama-server.exe"));
    candidates
}

pub fn detect_accelerator_near(server_exe: &Path) -> String {
    let Some(dir) = server_exe.parent() else {
        return "CPU".to_owned();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return "CPU".to_owned();
    };
    let mut has_cuda = false;
    let mut has_vulkan = false;
    let mut has_rocm = false;
    let mut has_sycl = false;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !name.ends_with(".dll") {
            continue;
        }
        if name.contains("ggml-cuda") || name.starts_with("cudart") || name.starts_with("cublas") {
            has_cuda = true;
        } else if name.contains("ggml-vulkan") {
            has_vulkan = true;
        } else if name.contains("ggml-hip") || name.contains("amdhip") {
            has_rocm = true;
        } else if name.contains("ggml-sycl") {
            has_sycl = true;
        }
    }
    if has_cuda {
        "CUDA".to_owned()
    } else if has_vulkan {
        "Vulkan".to_owned()
    } else if has_rocm {
        "ROCm".to_owned()
    } else if has_sycl {
        "SYCL".to_owned()
    } else {
        "CPU".to_owned()
    }
}

pub fn split_extra_args(raw: &str, language: UiLanguage) -> Result<Vec<String>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = raw.chars().peekable();

    while let Some(ch) = chars.next() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            None => current.push(ch),
        }
    }
    if quote.is_some() {
        return Err(if language.is_english() {
            "Unclosed quote in extra arguments.".to_owned()
        } else {
            "附加启动参数存在未闭合的引号".to_owned()
        });
    }
    if !current.is_empty() {
        tokens.push(current);
    }

    // Never allow extra_args to override supervised host/port/key/model flags.
    let mut filtered = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        let flag = tokens[i].as_str();
        if matches!(flag, "--host" | "--port" | "--api-key" | "-m" | "--model") {
            i += 2;
            continue;
        }
        if flag.starts_with("--host=")
            || flag.starts_with("--port=")
            || flag.starts_with("--api-key=")
            || flag.starts_with("--model=")
        {
            i += 1;
            continue;
        }
        filtered.push(tokens[i].clone());
        i += 1;
    }
    Ok(filtered)
}

pub fn classify_stderr_failure(
    tail: &[String],
    exit_code: Option<i32>,
    model_name: &str,
    language: UiLanguage,
) -> (LlamaErrorKind, String) {
    let joined = tail.join("\n").to_ascii_lowercase();
    if joined.contains("out of memory")
        || joined.contains("cuda_error_out_of_memory")
        || joined.contains("vk_error_out_of_device_memory")
        || joined.contains("failed to allocate")
        || joined.contains("not enough memory")
        || joined.contains("cublas_status_alloc_failed")
    {
        return (
            LlamaErrorKind::Oom,
            if language.is_english() {
                format!(
                    "Out of VRAM while loading {model_name}. Try partial GPU layers, CPU-only, or a smaller quantization."
                )
            } else {
                format!(
                    "显存不足：无法将 {model_name} 完整加载到 GPU。可改为部分 GPU / 仅 CPU，或换用更小量化版本。"
                )
            },
        );
    }
    if joined.contains("invalid argument")
        || joined.contains("unrecognized")
        || joined.contains("unknown argument")
    {
        return (
            LlamaErrorKind::InvalidArgs,
            if language.is_english() {
                "llama-server rejected one of the startup arguments. Check Extra Args or update llama.cpp."
                    .to_owned()
            } else {
                "llama-server 无法识别启动参数，请检查「附加参数」或更新 llama.cpp 版本".to_owned()
            },
        );
    }
    if joined.contains("unknown model architecture")
        || joined.contains("failed to load model")
        || joined.contains("gguf_init_from_file")
        || joined.contains("invalid magic")
    {
        return (
            LlamaErrorKind::IncompatibleModel,
            if language.is_english() {
                format!(
                    "Failed to load {model_name}. The GGUF file may be corrupt or require a newer llama.cpp build."
                )
            } else {
                format!(
                    "无法加载 {model_name}：模型文件可能已损坏，或当前 llama.cpp 版本过旧不支持该架构"
                )
            },
        );
    }
    let last_line = tail.last().cloned().unwrap_or_default();
    let message = if language.is_english() {
        if last_line.is_empty() {
            format!("llama-server exited unexpectedly (code {:?}).", exit_code)
        } else {
            format!("llama-server exited unexpectedly: {last_line}")
        }
    } else if last_line.is_empty() {
        format!("llama-server 意外退出（退出码 {:?}）", exit_code)
    } else {
        format!("llama-server 意外退出：{last_line}")
    };
    (LlamaErrorKind::ProcessExited, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_extra_args_with_quotes_and_strips_reserved_flags() {
        let args = split_extra_args(
            r#"--flash-attn on --host 0.0.0.0 --port=9999 -m other.gguf --chat-template "chatml" -t 8"#,
            UiLanguage::ZhCn,
        )
        .unwrap();
        assert_eq!(
            args,
            vec!["--flash-attn", "on", "--chat-template", "chatml", "-t", "8"]
        );
        assert!(split_extra_args(r#"--foo "unclosed"#, UiLanguage::En).is_err());
    }

    #[test]
    fn builds_default_launch_args_with_all_gpu_and_4k_context() {
        let mut spec = LaunchSpec {
            server_path: PathBuf::from(r"C:\Tools\llama-server.exe"),
            accelerator: "CUDA".into(),
            supports_auto_fit: true,
            model_path: PathBuf::from(r"D:\Models\Qwen3-8B.gguf"),
            model_display_name: "Qwen3-8B".into(),
            model_reasoning_name: "Qwen3-8B qwen3".into(),
            reasoning_profile: None,
            gpu_layers: -1,
            ctx_size: 4096,
            extra_args: vec!["--flash-attn".into(), "on".into()],
            signature: "sig".into(),
        };
        let args = build_launch_args(&spec, 54321, "tl-secret");
        assert!(args.windows(2).any(|w| w == ["--host", "127.0.0.1"]));
        assert!(args.windows(2).any(|w| w == ["--port", "54321"]));
        assert!(args.windows(2).any(|w| w == ["-ngl", "auto"]));
        assert!(args.windows(2).any(|w| w == ["-c", "4096"]));
        assert!(args.windows(2).any(|w| w == ["-np", "1"]));
        assert!(args.windows(2).any(|w| w == ["--api-key", "tl-secret"]));
        assert!(args.contains(&"--jinja".to_owned()));
        assert!(args.windows(2).any(|w| w == ["--flash-attn", "on"]));

        // Legacy llama-server builds without `--fit` fall back to numeric `-ngl 999`.
        spec.supports_auto_fit = false;
        let legacy_args = build_launch_args(&spec, 54321, "tl-secret");
        assert!(legacy_args.windows(2).any(|w| w == ["-ngl", "999"]));
    }

    #[test]
    fn classifies_oom_and_architecture_errors_bilingually() {
        let oom_tail =
            vec!["ggml_backend_cuda_buffer_type_alloc_buffer: CUDA_ERROR_OUT_OF_MEMORY".into()];
        let (kind, zh) = classify_stderr_failure(&oom_tail, Some(1), "Qwen3-14B", UiLanguage::ZhCn);
        assert_eq!(kind, LlamaErrorKind::Oom);
        assert!(zh.contains("显存不足"));
        let (kind_en, en) =
            classify_stderr_failure(&oom_tail, Some(1), "Qwen3-14B", UiLanguage::En);
        assert_eq!(kind_en, LlamaErrorKind::Oom);
        assert!(en.contains("Out of VRAM"));

        let arch_tail = vec!["error: unknown model architecture: 'future_arch'".into()];
        let (kind, _) = classify_stderr_failure(&arch_tail, Some(1), "Model", UiLanguage::ZhCn);
        assert_eq!(kind, LlamaErrorKind::IncompatibleModel);
    }

    #[test]
    fn detects_accelerator_from_sibling_dlls() {
        let dir = std::env::temp_dir().join(format!(
            "translay-accel-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("llama-server.exe");
        fs::write(&exe, b"").unwrap();
        assert_eq!(detect_accelerator_near(&exe), "CPU");

        fs::write(dir.join("ggml-vulkan.dll"), b"").unwrap();
        assert_eq!(detect_accelerator_near(&exe), "Vulkan");

        fs::write(dir.join("ggml-cuda.dll"), b"").unwrap();
        assert_eq!(detect_accelerator_near(&exe), "CUDA");

        fs::remove_dir_all(dir).unwrap();
    }
}
