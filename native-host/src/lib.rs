use rand::random;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_FRAME_BYTES: usize = 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const ENGINE_TIMEOUT: Duration = Duration::from_secs(10);
const RESULT_TTL: Duration = Duration::from_secs(120);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    Io(String),
    PartialHeader,
    PartialPayload,
    TooLarge,
}

impl From<io::Error> for FrameError {
    fn from(value: io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

pub fn read_frame<R: Read>(reader: &mut R) -> Result<Option<Vec<u8>>, FrameError> {
    let mut header = [0_u8; 4];
    let mut read = 0;
    while read < header.len() {
        match reader.read(&mut header[read..])? {
            0 if read == 0 => return Ok(None),
            0 => return Err(FrameError::PartialHeader),
            n => read += n,
        }
    }
    // native byte order (Chrome native messaging)
    let length = u32::from_ne_bytes(header) as usize;
    if length > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge);
    }
    let mut payload = vec![0_u8; length];
    let mut read = 0;
    while read < length {
        match reader.read(&mut payload[read..])? {
            0 => return Err(FrameError::PartialPayload),
            n => read += n,
        }
    }
    Ok(Some(payload))
}

pub fn write_frame<W: Write>(writer: &mut W, value: &Value) -> Result<(), FrameError> {
    let encoded = serde_json::to_vec(value).map_err(|error| FrameError::Io(error.to_string()))?;
    if encoded.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge);
    }
    writer.write_all(&(encoded.len() as u32).to_ne_bytes())?;
    writer.write_all(&encoded)?;
    writer.flush()?;
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub es_path: String,
    #[serde(default)]
    pub allowed_roots: Vec<String>,
    #[serde(default)]
    pub denied_roots: Vec<String>,
    #[serde(default)]
    pub allow_network_volumes: bool,
    #[serde(default)]
    pub allow_removable_volumes: bool,
    #[serde(default = "default_max_results")]
    pub max_results: usize,
    #[serde(default = "default_size_format")]
    pub size_format: u32,
    #[serde(default = "default_date_format")]
    pub date_format: u32,
}

fn default_max_results() -> usize {
    50
}
fn default_size_format() -> u32 {
    1
}
fn default_date_format() -> u32 {
    3
}

impl Config {
    pub fn load() -> Result<Self, HostState> {
        let app_data = env::var_os("APPDATA").ok_or(HostState::ConfigMissing)?;
        let path = PathBuf::from(app_data)
            .join("TabHubLocalSearch")
            .join("config.json");
        let text = fs::read_to_string(path).map_err(|_| HostState::ConfigMissing)?;
        let config: Self = serde_json::from_str(&text).map_err(|_| HostState::ConfigMissing)?;
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<(), HostState> {
        if self.allowed_roots.is_empty() || self.es_path.is_empty() {
            return Err(HostState::ConfigMissing);
        }
        if self
            .allowed_roots
            .iter()
            .chain(&self.denied_roots)
            .any(|root| validate_reveal_path(root, true).is_err())
        {
            return Err(HostState::ConfigMissing);
        }
        let has_effective_allowed_root = self.allowed_roots.iter().any(|root| {
            (self.allow_network_volumes || !normalize_windows_path(root).starts_with(r"\\"))
                && (self.allow_removable_volumes || !is_removable_windows_path(root))
        });
        if !has_effective_allowed_root {
            return Err(HostState::ConfigMissing);
        }
        Ok(())
    }

    pub fn bounded_limit(&self, requested: Option<u64>) -> usize {
        let ceiling = self.max_results.clamp(1, 50);
        requested.unwrap_or(ceiling as u64).clamp(1, ceiling as u64) as usize
    }

    pub fn permits_path(&self, path: &str) -> bool {
        // Search results are filtered here as a safety net. Reveal applies this
        // same check to both the requested path and its canonical final path.
        let path = normalize_windows_path(path);
        if !self.allow_network_volumes && path.starts_with("\\\\") {
            return false;
        }
        if !self.allow_removable_volumes && is_removable_windows_path(&path) {
            return false;
        }
        let allowed = self
            .allowed_roots
            .iter()
            .any(|root| path_is_within_root(&path, root));
        let denied = self
            .denied_roots
            .iter()
            .any(|root| path_is_within_root(&path, root));
        allowed && !denied
    }
}

fn normalize_windows_path(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

fn path_is_within_root(normalized_path: &str, root: &str) -> bool {
    let normalized_root = normalize_windows_path(root);
    let normalized_root = normalized_root.trim_end_matches('\\');
    normalized_path == normalized_root
        || normalized_path
            .strip_prefix(normalized_root)
            .is_some_and(|rest| rest.starts_with('\\'))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostState {
    Ready,
    ConfigMissing,
    EverythingNotInstalled,
    EverythingNotRunning,
    EngineTimeout,
    EngineOutputInvalid,
    ProtocolMismatch,
}

impl HostState {
    pub fn code(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::ConfigMissing => "config-missing",
            Self::EverythingNotInstalled => "everything-not-installed",
            Self::EverythingNotRunning => "everything-not-running",
            Self::EngineTimeout => "engine-timeout",
            Self::EngineOutputInvalid => "engine-output-invalid",
            Self::ProtocolMismatch => "protocol-mismatch",
        }
    }
}

pub fn compile_literal_query(input: &str) -> Option<String> {
    let truncated: String = input.chars().take(512).collect();
    let tokens: Vec<String> = truncated
        .split_whitespace()
        // Real es.exe measurement (2026-09-02): a three-kanji folder name matched the
        // same population plain and in its #<n>: form, while legacy &#<n>: returned 0.
        .map(compile_everything_literal)
        .collect();
    (!tokens.is_empty()).then(|| tokens.join(" "))
}

fn compile_everything_literal(input: &str) -> String {
    input
        .chars()
        .map(|character| format!("#{}:", character as u32))
        .collect()
}

#[derive(Debug, Clone)]
pub struct RawResult {
    pub path: String,
    pub size: Option<u64>,
    pub modified: Option<String>,
    pub is_directory: bool,
}

pub fn parse_search_csv(bytes: &[u8]) -> Result<Vec<RawResult>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .from_reader(bytes);
    let mut results = Vec::new();
    for record in reader.records() {
        let record = record.map_err(|error| error.to_string())?;
        let path = record.get(0).unwrap_or_default().to_owned();
        if path.is_empty() {
            continue;
        }
        let size = record
            .get(1)
            .and_then(|value| value.trim().parse::<u64>().ok());
        let modified = record.get(2).and_then(parse_iso8601_utc);
        let is_directory = record.get(3).is_some_and(|value| {
            value
                .trim()
                .parse::<u32>()
                .map_or_else(|_| value.contains('D'), |attributes| attributes & 0x10 != 0)
        });
        results.push(RawResult {
            path,
            size,
            modified,
            is_directory,
        });
    }
    Ok(results)
}

pub fn parse_exported_search_csv(bytes: &[u8]) -> Result<Vec<RawResult>, HostState> {
    let text = std::str::from_utf8(bytes).map_err(|_| HostState::EngineOutputInvalid)?;
    parse_search_csv(text.as_bytes()).map_err(|_| HostState::EngineOutputInvalid)
}

fn read_exported_search_csv(path: &Path) -> Result<Vec<RawResult>, HostState> {
    let text = fs::read_to_string(path).map_err(|_| HostState::EngineOutputInvalid)?;
    parse_exported_search_csv(text.as_bytes())
}

pub fn parse_iso8601_utc(value: &str) -> Option<String> {
    let value = value.trim();
    let (date, time) = value.split_once('T')?;
    let time = time.strip_suffix('Z')?;
    let mut date_parts = date.split('-');
    let year = parse_fixed_digits(date_parts.next()?, 4)?;
    let month = parse_fixed_digits(date_parts.next()?, 2)?;
    let day = parse_fixed_digits(date_parts.next()?, 2)?;
    if date_parts.next().is_some()
        || month == 0
        || month > 12
        || day == 0
        || day > days_in_month(year, month)
    {
        return None;
    }
    let mut time_parts = time.split(':');
    let hour = parse_fixed_digits(time_parts.next()?, 2)?;
    let minute = parse_fixed_digits(time_parts.next()?, 2)?;
    let seconds = time_parts.next()?;
    if time_parts.next().is_some() || hour > 23 || minute > 59 {
        return None;
    }
    let (second, fraction) = seconds.split_once('.').unwrap_or((seconds, ""));
    if parse_fixed_digits(second, 2)? > 60
        || (!fraction.is_empty() && !fraction.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    Some(value.to_owned())
}

fn parse_fixed_digits(value: &str, width: usize) -> Option<u32> {
    (value.len() == width && value.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| value.parse().ok())
        .flatten()
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 if year.is_multiple_of(400) || (year.is_multiple_of(4) && !year.is_multiple_of(100)) => {
            29
        }
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

pub fn engine_arguments(
    config: &Config,
    query: String,
    limit: usize,
    offset: usize,
    count_only: bool,
    export_csv_path: Option<&Path>,
) -> Vec<String> {
    let scope_arguments = engine_scope_arguments(config);
    if count_only {
        let mut arguments = vec!["-get-result-count".into()];
        arguments.extend(scope_arguments);
        arguments.push(query);
        return arguments;
    }
    let export_csv_path = export_csv_path.expect("search requires an export CSV path");
    let mut arguments = vec![
        "-export-csv".into(),
        export_csv_path.to_string_lossy().into_owned(),
        "-utf8-bom".into(),
        "-full-path-and-name".into(),
        "-size".into(),
        "-date-modified".into(),
        "-attributes".into(),
        "-viewport-count".into(),
        limit.to_string(),
        "-viewport-offset".into(),
        offset.to_string(),
        "-sort".into(),
        "date-modified".into(),
        "-sort-descending".into(),
        "-size-format".into(),
        config.size_format.to_string(),
        "-date-format".into(),
        config.date_format.to_string(),
        "-timeout".into(),
        "10000".into(),
    ];
    arguments.extend(scope_arguments);
    arguments.push(query);
    arguments
}

pub fn engine_scope_arguments(config: &Config) -> Vec<String> {
    let allowed = config
        .allowed_roots
        .iter()
        .filter(|root| {
            config.allow_network_volumes || !normalize_windows_path(root).starts_with(r"\\")
        })
        .filter(|root| config.allow_removable_volumes || !is_removable_windows_path(root))
        .map(|root| format!("path:{}", compile_everything_literal(&scope_root(root))))
        .collect::<Vec<_>>()
        .join("|");
    let mut arguments = vec![format!("<{allowed}>")];
    if !config.denied_roots.is_empty() {
        let denied = config
            .denied_roots
            .iter()
            .map(|root| format!("path:{}", compile_everything_literal(&scope_root(root))))
            .collect::<Vec<_>>()
            .join("|");
        arguments.push(format!("!<{denied}>"));
    }
    arguments
}

fn scope_root(root: &str) -> String {
    let mut root = root.replace('/', "\\");
    if !root.ends_with('\\') {
        root.push('\\');
    }
    root
}

#[cfg(windows)]
fn is_removable_windows_path(path: &str) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    let normalized = path.replace('/', "\\");
    let bytes = normalized.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return false;
    }
    let mut root = OsStr::new(&normalized[..3])
        .encode_wide()
        .collect::<Vec<_>>();
    root.push(0);
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root_path_name: *const u16) -> u32;
    }
    const DRIVE_REMOVABLE: u32 = 2;
    // SAFETY: root is a valid, NUL-terminated UTF-16 drive root string.
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_REMOVABLE }
}

#[cfg(not(windows))]
fn is_removable_windows_path(_path: &str) -> bool {
    false
}

struct TempExportCsv {
    path: PathBuf,
}

impl TempExportCsv {
    fn new() -> Result<Self, HostState> {
        for _ in 0..16 {
            let path = env::temp_dir().join(format!("tab-hub-es-{:032x}.csv", random::<u128>()));
            if !path.exists() {
                return Ok(Self { path });
            }
        }
        Err(HostState::EngineOutputInvalid)
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempExportCsv {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[derive(Clone, Debug)]
pub struct RunningEngine {
    child: Arc<Mutex<Option<Child>>>,
}

impl RunningEngine {
    pub fn cancel(&self) {
        if let Ok(mut child) = self.child.lock()
            && let Some(child) = child.as_mut()
        {
            let _ = child.kill();
        }
    }
}

#[derive(Debug)]
pub enum EngineOutput {
    Search {
        token: u64,
        result: Result<Vec<RawResult>, HostState>,
    },
    Count {
        token: u64,
        result: Result<u64, HostState>,
    },
}

pub fn start_engine(
    config: &Config,
    token: u64,
    query: String,
    limit: usize,
    offset: usize,
    count_only: bool,
    sender: mpsc::Sender<EngineOutput>,
) -> Result<RunningEngine, HostState> {
    config.validate()?;
    let executable = Path::new(&config.es_path);
    if !executable.is_absolute() || !executable.is_file() {
        return Err(HostState::EverythingNotInstalled);
    }
    let export_csv = (!count_only).then(TempExportCsv::new).transpose()?;
    let mut command = Command::new(executable);
    command
        .args(engine_arguments(
            config,
            query,
            limit,
            offset,
            count_only,
            export_csv.as_ref().map(TempExportCsv::path),
        ))
        .stdout(if count_only {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::null());
    configure_no_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|_| HostState::EverythingNotRunning)?;
    let stdout_receiver = if count_only {
        let stdout = child.stdout.take().ok_or(HostState::EverythingNotRunning)?;
        let (stdout_sender, stdout_receiver) = mpsc::channel();
        thread::spawn(move || {
            let mut output = Vec::new();
            let _ = BufReader::new(stdout).read_to_end(&mut output);
            let _ = stdout_sender.send(output);
        });
        Some(stdout_receiver)
    } else {
        None
    };
    let shared = Arc::new(Mutex::new(Some(child)));
    let worker_child = Arc::clone(&shared);
    thread::spawn(move || {
        let _export_csv = export_csv;
        let started = Instant::now();
        loop {
            let completed = worker_child.lock().ok().and_then(|mut guard| {
                guard
                    .as_mut()
                    .and_then(|child| child.try_wait().ok().flatten())
            });
            if completed.is_some() {
                let status = collect_child_status(&worker_child);
                if count_only {
                    let output = stdout_receiver
                        .expect("count process must have stdout")
                        .recv()
                        .unwrap_or_default();
                    let result = match status {
                        Some(status) if status.success() => String::from_utf8(output)
                            .ok()
                            .and_then(|text| text.trim().parse::<u64>().ok())
                            .ok_or(HostState::EverythingNotRunning),
                        _ => Err(HostState::EverythingNotRunning),
                    };
                    let _ = sender.send(EngineOutput::Count { token, result });
                } else {
                    let result = match status {
                        Some(status) if status.success() => _export_csv
                            .as_ref()
                            .ok_or(HostState::EngineOutputInvalid)
                            .and_then(|export_csv| read_exported_search_csv(export_csv.path())),
                        _ => Err(HostState::EverythingNotRunning),
                    };
                    let _ = sender.send(EngineOutput::Search { token, result });
                }
                return;
            }
            if started.elapsed() >= ENGINE_TIMEOUT {
                if let Ok(mut guard) = worker_child.lock()
                    && let Some(child) = guard.as_mut()
                {
                    let _ = child.kill();
                }
                let _ = collect_child_status(&worker_child);
                if let Some(stdout_receiver) = stdout_receiver {
                    let _ = stdout_receiver.recv();
                }
                let _ = sender.send(if count_only {
                    EngineOutput::Count {
                        token,
                        result: Err(HostState::EngineTimeout),
                    }
                } else {
                    EngineOutput::Search {
                        token,
                        result: Err(HostState::EngineTimeout),
                    }
                });
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
    });
    Ok(RunningEngine { child: shared })
}

fn collect_child_status(shared: &Arc<Mutex<Option<Child>>>) -> Option<std::process::ExitStatus> {
    let mut child = shared.lock().ok()?.take()?;
    child.wait().ok()
}

#[cfg(windows)]
fn configure_no_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn configure_no_window(_command: &mut Command) {}

#[derive(Clone)]
struct StoredResult {
    path: String,
    expires_at: Instant,
}

pub struct Session {
    hello_complete: bool,
    max_results: usize,
    results: HashMap<String, StoredResult>,
}

impl Session {
    pub fn new(max_results: usize) -> Self {
        Self {
            hello_complete: false,
            max_results: max_results.clamp(1, 50),
            results: HashMap::new(),
        }
    }

    pub fn hello(&mut self) {
        self.hello_complete = true;
    }
    pub fn require_hello(&self) -> Result<(), HostState> {
        self.hello_complete
            .then_some(())
            .ok_or(HostState::ProtocolMismatch)
    }

    pub fn add_result(&mut self, path: String) -> String {
        self.expire();
        while self.results.len() >= self.max_results {
            if let Some(key) = self.results.keys().next().cloned() {
                self.results.remove(&key);
            }
        }
        let id = random::<[u8; 16]>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        self.results.insert(
            id.clone(),
            StoredResult {
                path,
                expires_at: Instant::now() + RESULT_TTL,
            },
        );
        id
    }

    pub fn contains(&mut self, id: &str) -> bool {
        self.path_for(id).is_some()
    }

    pub fn path_for(&mut self, id: &str) -> Option<&str> {
        self.expire();
        self.results.get(id).map(|result| result.path.as_str())
    }

    pub fn remove(&mut self, id: &str) {
        self.results.remove(id);
    }

    fn expire(&mut self) {
        self.results
            .retain(|_, result| result.expires_at > Instant::now());
    }
}

pub fn response_error(request_id: Value, state: &str, message: &str) -> Value {
    json!({"requestId": request_id, "ok": false, "state": state, "message": message})
}

pub fn request_id(value: &Value) -> Value {
    value.get("requestId").cloned().unwrap_or(Value::Null)
}

pub fn validate_request(value: &Value) -> Result<&str, Value> {
    let id = request_id(value);
    if value.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(response_error(
            id,
            HostState::ProtocolMismatch.code(),
            "version 1 is required",
        ));
    }
    value
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| response_error(id, "invalid-request", "op is required"))
}

pub fn build_search_results(
    session: &mut Session,
    config: &Config,
    raw: Vec<RawResult>,
    limit: usize,
    offset: usize,
) -> Value {
    let mut results = Vec::new();
    for candidate in raw
        .into_iter()
        .filter(|candidate| config.permits_path(&candidate.path))
    {
        let path = Path::new(&candidate.path);
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&candidate.path)
            .to_owned();
        let display_parent = path
            .parent()
            .map(|parent| parent.display().to_string())
            .unwrap_or_default();
        let result_id = session.add_result(candidate.path);
        results.push(json!({
            "resultId": result_id,
            "name": name,
            "displayParent": display_parent,
            "kind": if candidate.is_directory { "directory" } else { "file" },
            "size": candidate.size,
            "modified": candidate.modified,
            "allowedActions": if candidate.is_directory { vec!["reveal", "open"] } else { vec!["reveal"] }
        }));
        let candidate_response = json!({"results": results, "nextCursor": Value::Null});
        if serde_json::to_vec(&candidate_response)
            .map_or(true, |bytes| bytes.len() > MAX_RESPONSE_BYTES)
        {
            results.pop();
            session.remove(&result_id);
            break;
        }
    }
    let next_cursor = (results.len() == limit).then(|| (offset + results.len()).to_string());
    json!({"results": results, "nextCursor": next_cursor})
}

pub fn action_response(
    session: &mut Session,
    config: &Config,
    request_id: Value,
    result_id: Option<&str>,
    request_path: Option<&str>,
    action: &str,
) -> Value {
    action_response_with_runtime(
        session,
        config,
        request_id,
        result_id,
        request_path,
        action,
        &SystemRevealRuntime,
    )
}

pub trait RevealRuntime {
    fn metadata_exists(&self, path: &Path) -> io::Result<()>;
    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf>;
    fn is_directory(&self, path: &Path) -> io::Result<bool>;
    fn spawn_explorer(&self, executable: &Path, raw_argument: &str) -> io::Result<()>;
}

pub struct SystemRevealRuntime;

impl RevealRuntime for SystemRevealRuntime {
    fn metadata_exists(&self, path: &Path) -> io::Result<()> {
        fs::metadata(path).map(|_| ())
    }

    fn canonicalize(&self, path: &Path) -> io::Result<PathBuf> {
        fs::canonicalize(path)
    }

    fn is_directory(&self, path: &Path) -> io::Result<bool> {
        fs::metadata(path).map(|metadata| metadata.is_dir())
    }

    fn spawn_explorer(&self, executable: &Path, raw_argument: &str) -> io::Result<()> {
        let mut command = Command::new(executable);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.raw_arg(raw_argument);
        }
        #[cfg(not(windows))]
        command.arg(raw_argument);
        command.spawn().map(|_| ())
    }
}

pub fn explorer_select_argument(path: &Path) -> String {
    format!(r#"/select,"{}""#, path.display())
}

/// `open` shows the directory itself (not its parent with the entry selected).
/// Only directories may be opened this way; files are limited to `reveal`.
pub fn explorer_open_argument(path: &Path) -> String {
    format!(r#""{}""#, path.display())
}

fn explorer_executable() -> PathBuf {
    let system_root =
        PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()));
    let system_root = if system_root.is_absolute() {
        system_root
    } else {
        PathBuf::from(r"C:\Windows")
    };
    system_root.join("explorer.exe")
}

fn validate_reveal_path(path: &str, allow_network_volumes: bool) -> Result<String, ()> {
    let normalized = path.replace('/', "\\");
    if normalized.split('\\').any(|component| component == "..") {
        return Err(());
    }
    if normalized.starts_with(r"\\?\") || normalized.starts_with(r"\\.\") {
        return Err(());
    }
    if normalized.starts_with(r"\\") {
        return allow_network_volumes.then_some(normalized).ok_or(());
    }
    let bytes = normalized.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return Err(());
    }
    Ok(normalized)
}

fn strip_extended_path_prefix(path: &Path) -> PathBuf {
    let value = path.to_string_lossy();
    if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = value.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_owned()
}

pub fn action_response_with_runtime<R: RevealRuntime>(
    session: &mut Session,
    config: &Config,
    request_id: Value,
    result_id: Option<&str>,
    request_path: Option<&str>,
    action: &str,
    runtime: &R,
) -> Value {
    let path = if let Some(result_id) = result_id {
        let Some(path) = session.path_for(result_id).map(str::to_owned) else {
            return response_error(
                request_id,
                "unknown-result",
                "resultId is missing or expired",
            );
        };
        path
    } else {
        let Some(path) = request_path else {
            return response_error(
                request_id,
                "invalid-request",
                "resultId or path is required",
            );
        };
        path.to_owned()
    };

    if action != "reveal" && action != "open" {
        return response_error(request_id, "not-implemented", "action is not available");
    }
    let Ok(path) = validate_reveal_path(&path, config.allow_network_volumes) else {
        return response_error(
            request_id,
            "invalid-request",
            "path is not a safe absolute path",
        );
    };
    if !config.permits_path(&path) {
        return response_error(request_id, "denied", "path is outside the permitted roots");
    }
    let path = Path::new(&path);
    if let Err(error) = runtime.metadata_exists(path) {
        let state = if error.kind() == io::ErrorKind::NotFound {
            "not-found"
        } else {
            "reveal-failed"
        };
        return response_error(request_id, state, "path metadata could not be read");
    }
    let final_path = match runtime.canonicalize(path) {
        Ok(path) => strip_extended_path_prefix(&path),
        Err(error) => {
            let state = if error.kind() == io::ErrorKind::NotFound {
                "not-found"
            } else {
                "reveal-failed"
            };
            return response_error(request_id, state, "final path could not be resolved");
        }
    };
    if !config.permits_path(&final_path.to_string_lossy()) {
        return response_error(
            request_id,
            "denied",
            "final path is outside the permitted roots",
        );
    }
    let executable = explorer_executable();
    let argument = if action == "open" {
        match runtime.is_directory(&final_path) {
            Ok(true) => explorer_open_argument(&final_path),
            Ok(false) => {
                return response_error(
                    request_id,
                    "invalid-request",
                    "open is only available for directories",
                );
            }
            Err(_) => {
                return response_error(request_id, "reveal-failed", "path metadata could not be read");
            }
        }
    } else {
        explorer_select_argument(&final_path)
    };
    if runtime.spawn_explorer(&executable, &argument).is_err() {
        return response_error(request_id, "reveal-failed", "Explorer could not be started");
    }
    json!({
        "requestId": request_id,
        "ok": true,
        "op": "act",
        "action": action,
        "state": if action == "open" { "opened" } else { "revealed" }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::sync::Mutex;

    struct FragmentReader {
        bytes: Vec<u8>,
        position: usize,
    }
    impl Read for FragmentReader {
        fn read(&mut self, target: &mut [u8]) -> io::Result<usize> {
            if self.position == self.bytes.len() {
                return Ok(0);
            }
            target[0] = self.bytes[self.position];
            self.position += 1;
            Ok(1)
        }
    }

    fn test_config() -> Config {
        Config {
            es_path: "C:\\missing\\es.exe".into(),
            allowed_roots: vec!["C:\\allowed".into()],
            denied_roots: vec!["C:\\allowed\\blocked".into()],
            allow_network_volumes: false,
            allow_removable_volumes: false,
            max_results: 50,
            size_format: 1,
            date_format: 3,
        }
    }

    struct FakeRevealRuntime {
        final_path: PathBuf,
        metadata_error: Option<io::ErrorKind>,
        canonicalize_error: Option<io::ErrorKind>,
        spawn_error: Option<io::ErrorKind>,
        is_directory: bool,
        spawned: Mutex<Vec<(PathBuf, String)>>,
    }

    impl FakeRevealRuntime {
        fn allowed() -> Self {
            Self {
                final_path: PathBuf::from(r"\\?\C:\allowed\file.txt"),
                metadata_error: None,
                canonicalize_error: None,
                spawn_error: None,
                is_directory: false,
                spawned: Mutex::new(Vec::new()),
            }
        }

        fn allowed_directory() -> Self {
            Self {
                final_path: PathBuf::from(r"\\?\C:\allowed\folder"),
                is_directory: true,
                ..Self::allowed()
            }
        }
    }

    impl RevealRuntime for FakeRevealRuntime {
        fn metadata_exists(&self, _path: &Path) -> io::Result<()> {
            self.metadata_error.map_or(Ok(()), |kind| Err(kind.into()))
        }

        fn canonicalize(&self, _path: &Path) -> io::Result<PathBuf> {
            self.canonicalize_error
                .map_or_else(|| Ok(self.final_path.clone()), |kind| Err(kind.into()))
        }

        fn is_directory(&self, _path: &Path) -> io::Result<bool> {
            Ok(self.is_directory)
        }

        fn spawn_explorer(&self, executable: &Path, raw_argument: &str) -> io::Result<()> {
            self.spawned
                .lock()
                .unwrap()
                .push((executable.to_owned(), raw_argument.to_owned()));
            self.spawn_error.map_or(Ok(()), |kind| Err(kind.into()))
        }
    }

    #[test]
    fn frame_round_trip() {
        let value = json!({"hello":"世界"});
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &value).unwrap();
        assert_eq!(
            read_frame(&mut Cursor::new(bytes)).unwrap().unwrap(),
            serde_json::to_vec(&value).unwrap()
        );
    }

    #[test]
    fn frame_handles_one_byte_reads() {
        let value = json!({"x": 1});
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &value).unwrap();
        assert_eq!(
            read_frame(&mut FragmentReader { bytes, position: 0 })
                .unwrap()
                .unwrap(),
            serde_json::to_vec(&value).unwrap()
        );
    }

    #[test]
    fn frame_reads_concatenated_messages() {
        let first = json!({"n": 1});
        let second = json!({"n": 2});
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &first).unwrap();
        write_frame(&mut bytes, &second).unwrap();
        let mut reader = Cursor::new(bytes);
        assert_eq!(
            read_frame(&mut reader).unwrap().unwrap(),
            serde_json::to_vec(&first).unwrap()
        );
        assert_eq!(
            read_frame(&mut reader).unwrap().unwrap(),
            serde_json::to_vec(&second).unwrap()
        );
    }

    #[test]
    fn frame_rejects_oversized_input() {
        let mut bytes = ((MAX_FRAME_BYTES + 1) as u32).to_ne_bytes().to_vec();
        bytes.extend([0_u8; 2]);
        assert_eq!(
            read_frame(&mut Cursor::new(bytes)),
            Err(FrameError::TooLarge)
        );
    }

    #[test]
    fn invalid_json_is_not_a_panic() {
        assert!(serde_json::from_slice::<Value>(b"{").is_err());
    }

    #[test]
    fn literal_query_makes_switches_and_operators_plain_text() {
        for (value, expected) in [
            ("-version", "#45:#118:#101:#114:#115:#105:#111:#110:"),
            ("/a", "#47:#97:"),
            (
                "-export-csv",
                "#45:#101:#120:#112:#111:#114:#116:#45:#99:#115:#118:",
            ),
            ("a|b", "#97:#124:#98:"),
            ("!foo", "#33:#102:#111:#111:"),
            ("*.docx", "#42:#46:#100:#111:#99:#120:"),
            ("\"quoted\"", "#34:#113:#117:#111:#116:#101:#100:#34:"),
        ] {
            let compiled = compile_literal_query(value).unwrap();
            assert_eq!(compiled, expected);
        }
    }

    #[test]
    fn literal_query_is_and_and_is_truncated() {
        let compiled = compile_literal_query("報告書 R9").unwrap();
        assert_eq!(compiled, "#22577:#21578:#26360: #82:#57:");
        assert!(compiled.contains(' '));
        assert!(
            compile_literal_query(&"x".repeat(513))
                .unwrap()
                .matches("#120:")
                .count()
                == 512
        );
        assert_eq!(compile_literal_query("   \t"), None);
    }

    #[test]
    fn engine_arguments_keep_the_compiled_query_as_one_final_argument() {
        let query = compile_literal_query("-version /a").unwrap();
        let export_path = Path::new(r"C:\Temp\tab-hub-es-test.csv");
        let scope = engine_scope_arguments(&test_config());
        let args = engine_arguments(
            &test_config(),
            query.clone(),
            8,
            0,
            false,
            Some(export_path),
        );
        assert_eq!(
            args,
            vec![
                "-export-csv",
                r"C:\Temp\tab-hub-es-test.csv",
                "-utf8-bom",
                "-full-path-and-name",
                "-size",
                "-date-modified",
                "-attributes",
                "-viewport-count",
                "8",
                "-viewport-offset",
                "0",
                "-sort",
                "date-modified",
                "-sort-descending",
                "-size-format",
                "1",
                "-date-format",
                "3",
                "-timeout",
                "10000",
                &scope[0],
                &scope[1],
                &query
            ]
        );
        assert_eq!(args.last(), Some(&query));
    }

    #[test]
    fn count_arguments_have_only_scope_and_query() {
        let query = compile_literal_query("報告書").unwrap();
        let scope = engine_scope_arguments(&test_config());
        assert_eq!(
            engine_arguments(&test_config(), query.clone(), 50, 123, true, None),
            vec!["-get-result-count", &scope[0], &scope[1], &query]
        );
    }

    #[test]
    fn search_uses_the_real_es_viewport_paging_pair() {
        let query = compile_literal_query("Dropbox").unwrap();
        let arguments = engine_arguments(
            &test_config(),
            query,
            50,
            100,
            false,
            Some(Path::new(r"C:\Temp\tab-hub-es-test.csv")),
        );
        let count_index = arguments
            .iter()
            .position(|argument| argument == "-viewport-count")
            .unwrap();
        assert_eq!(arguments[count_index + 1], "50");
        let offset_index = arguments
            .iter()
            .position(|argument| argument == "-viewport-offset")
            .unwrap();
        assert_eq!(arguments[offset_index + 1], "100");
        assert!(!arguments.iter().any(|argument| argument == "-n"));
        assert!(!arguments.iter().any(|argument| argument == "-o"));
    }

    #[test]
    fn multiple_roots_are_grouped_without_changing_the_final_query_argument() {
        let mut config = test_config();
        config.allowed_roots.push(r"D:\more".into());
        config.denied_roots.push(r"D:\more\private".into());
        let query = compile_literal_query("Dropbox").unwrap();
        let arguments = engine_arguments(&config, query.clone(), 50, 0, true, None);
        assert_eq!(
            arguments[1],
            format!(
                "<path:{}|path:{}>",
                compile_everything_literal(r"C:\allowed\"),
                compile_everything_literal(r"D:\more\"),
            )
        );
        assert_eq!(
            arguments[2],
            format!(
                "!<path:{}|path:{}>",
                compile_everything_literal(r"C:\allowed\blocked\"),
                compile_everything_literal(r"D:\more\private\"),
            )
        );
        assert!(!arguments[1].contains('"'));
        assert_eq!(arguments.last(), Some(&query));
    }

    #[test]
    fn config_rejects_empty_allowed_roots_and_denied_results() {
        let mut config = test_config();
        config.allowed_roots.clear();
        assert_eq!(config.validate(), Err(HostState::ConfigMissing));
        config.allowed_roots.push(String::new());
        assert_eq!(config.validate(), Err(HostState::ConfigMissing));
        let config = test_config();
        assert!(config.permits_path("C:\\allowed\\ok.txt"));
        assert!(!config.permits_path("C:\\allowed\\blocked\\no.txt"));
        assert!(!config.permits_path("C:\\allowed-sibling\\no.txt"));
    }

    #[test]
    fn missing_es_is_not_installed() {
        let config = test_config();
        let (sender, _receiver) = mpsc::channel();
        assert!(matches!(
            start_engine(
                &config,
                1,
                compile_literal_query("x").unwrap(),
                1,
                0,
                false,
                sender
            ),
            Err(HostState::EverythingNotInstalled)
        ));
    }

    #[test]
    fn protocol_and_result_actions_are_gated() {
        let mut session = Session::new(50);
        assert_eq!(session.require_hello(), Err(HostState::ProtocolMismatch));
        session.hello();
        assert!(session.require_hello().is_ok());
        assert!(!session.contains("unknown"));
        let runtime = FakeRevealRuntime::allowed();
        assert_eq!(
            action_response_with_runtime(
                &mut session,
                &test_config(),
                json!("act"),
                Some("unknown"),
                None,
                "reveal",
                &runtime,
            )["state"],
            "unknown-result"
        );
        assert!(validate_request(&json!({"version": 2, "op":"hello"})).is_err());
    }

    #[test]
    fn explorer_argument_preserves_commas() {
        assert_eq!(
            explorer_select_argument(Path::new(r"C:\allowed\a,b.txt")),
            r#"/select,"C:\allowed\a,b.txt""#
        );
    }

    #[test]
    fn explorer_argument_preserves_spaces() {
        assert_eq!(
            explorer_select_argument(Path::new(r"C:\allowed\space name.txt")),
            r#"/select,"C:\allowed\space name.txt""#
        );
    }

    #[test]
    fn explorer_argument_preserves_japanese_text() {
        assert_eq!(
            explorer_select_argument(Path::new(r"C:\allowed\日本語.txt")),
            r#"/select,"C:\allowed\日本語.txt""#
        );
    }

    #[test]
    fn explorer_argument_preserves_a_trailing_separator() {
        assert_eq!(
            explorer_select_argument(Path::new(r"C:\allowed\folder\")),
            r#"/select,"C:\allowed\folder\""#
        );
    }

    #[test]
    fn reveal_allowed_path_uses_canonical_path_and_dummy_launcher() {
        let runtime = FakeRevealRuntime::allowed();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("allowed"),
            None,
            Some(r"C:\allowed\file.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "revealed");
        assert_eq!(response["op"], "act");
        assert_eq!(response["action"], "reveal");
        let spawned = runtime.spawned.lock().unwrap();
        assert!(spawned[0].0.ends_with("explorer.exe"));
        assert_eq!(spawned[0].1, r#"/select,"C:\allowed\file.txt""#);
    }

    #[test]
    fn open_argument_quotes_the_directory_itself() {
        assert_eq!(
            explorer_open_argument(Path::new(r"C:\allowed\a, b\日本語 folder")),
            r#""C:\allowed\a, b\日本語 folder""#
        );
    }

    #[test]
    fn open_shows_a_directory_in_explorer() {
        let runtime = FakeRevealRuntime::allowed_directory();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("open-dir"),
            None,
            Some(r"C:\allowed\folder"),
            "open",
            &runtime,
        );
        assert_eq!(response["state"], "opened");
        assert_eq!(response["action"], "open");
        let spawned = runtime.spawned.lock().unwrap();
        assert!(spawned[0].0.ends_with("explorer.exe"));
        assert_eq!(spawned[0].1, r#""C:\allowed\folder""#);
    }

    #[test]
    fn open_refuses_files_and_denied_roots() {
        let runtime = FakeRevealRuntime::allowed();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("open-file"),
            None,
            Some(r"C:\allowed\file.txt"),
            "open",
            &runtime,
        );
        assert_eq!(response["state"], "invalid-request");
        assert!(runtime.spawned.lock().unwrap().is_empty());

        let runtime = FakeRevealRuntime::allowed_directory();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("open-denied"),
            None,
            Some(r"C:\allowed\blocked\folder"),
            "open",
            &runtime,
        );
        assert_eq!(response["state"], "denied");
        assert!(runtime.spawned.lock().unwrap().is_empty());
    }

    #[test]
    fn reveal_result_id_takes_priority_over_request_path() {
        let runtime = FakeRevealRuntime::allowed();
        let mut session = Session::new(50);
        let result_id = session.add_result(r"C:\allowed\file.txt".into());
        let response = action_response_with_runtime(
            &mut session,
            &test_config(),
            json!("priority"),
            Some(&result_id),
            Some(r"G:\ignored.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "revealed");
    }

    #[test]
    fn reveal_denied_root_stops_before_metadata() {
        let runtime = FakeRevealRuntime::allowed();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("denied"),
            None,
            Some(r"C:\allowed\blocked\no.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "denied");
        assert!(runtime.spawned.lock().unwrap().is_empty());
    }

    #[test]
    fn reveal_rejects_parent_components() {
        let runtime = FakeRevealRuntime::allowed();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("parent"),
            None,
            Some(r"C:\allowed\..\outside\no.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "invalid-request");
    }

    #[test]
    fn reveal_rejects_unc_when_network_volumes_are_disabled() {
        let runtime = FakeRevealRuntime::allowed();
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("unc"),
            None,
            Some(r"\\server\share\no.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "invalid-request");
    }

    #[test]
    fn reveal_denies_canonical_path_outside_allowed_roots() {
        let mut runtime = FakeRevealRuntime::allowed();
        runtime.final_path = PathBuf::from(r"\\?\C:\outside\file.txt");
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("junction"),
            None,
            Some(r"C:\allowed\junction\file.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "denied");
        assert!(runtime.spawned.lock().unwrap().is_empty());
    }

    #[test]
    fn reveal_missing_path_is_not_found() {
        let mut runtime = FakeRevealRuntime::allowed();
        runtime.metadata_error = Some(io::ErrorKind::NotFound);
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("missing"),
            None,
            Some(r"C:\allowed\missing.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "not-found");
    }

    #[test]
    fn reveal_spawn_failure_is_reported() {
        let mut runtime = FakeRevealRuntime::allowed();
        runtime.spawn_error = Some(io::ErrorKind::PermissionDenied);
        let response = action_response_with_runtime(
            &mut Session::new(50),
            &test_config(),
            json!("spawn"),
            None,
            Some(r"C:\allowed\file.txt"),
            "reveal",
            &runtime,
        );
        assert_eq!(response["state"], "reveal-failed");
    }

    #[test]
    fn csv_parser_is_defensive() {
        let records =
            parse_search_csv(b"full,size,date,attributes\nC:\\\\a,not-a-number,bad-date,D\n")
                .unwrap();
        assert_eq!(records[0].size, None);
        assert_eq!(records[0].modified, None);
        assert!(records[0].is_directory);
    }

    fn directory_kind_for(attributes: &str) -> bool {
        let csv = format!("Filename,Size,Date Modified,Attributes\nC:\\\\item,0,,{attributes}\n");
        parse_search_csv(csv.as_bytes()).unwrap()[0].is_directory
    }

    #[test]
    fn numeric_directory_attributes_are_detected() {
        assert!(directory_kind_for("1572914"));
    }

    #[test]
    fn numeric_file_attributes_are_detected() {
        assert!(!directory_kind_for("32"));
    }

    #[test]
    fn text_directory_attributes_remain_supported() {
        assert!(directory_kind_for("D"));
    }

    #[test]
    fn empty_attributes_are_a_file() {
        assert!(!directory_kind_for(""));
    }

    #[test]
    fn invalid_exported_csv_has_a_distinct_visible_state() {
        assert!(matches!(
            parse_exported_search_csv(b"full,size\n\"unterminated\n"),
            Err(HostState::EngineOutputInvalid)
        ));
        assert!(matches!(
            parse_exported_search_csv(&[0xff]),
            Err(HostState::EngineOutputInvalid)
        ));
    }

    #[test]
    fn invalid_calendar_dates_are_rejected() {
        assert_eq!(parse_iso8601_utc("2026-02-30T12:00:00Z"), None);
        assert_eq!(
            parse_iso8601_utc("2026-02-28T12:00:00Z"),
            Some("2026-02-28T12:00:00Z".into())
        );
    }
}
