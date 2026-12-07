use serde_json::{Value, json};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{self, BufReader, BufWriter};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use tab_hub_native_host::{
    Config, EngineOutput, HostState, RunningEngine, Session, action_response, build_search_results,
    compile_literal_query, read_frame, request_id, response_error, start_engine, validate_request,
    write_frame,
};

const DEFAULT_HOST_NAME: &str = "com.miyafcos.tabhub_localsearch";
const DEV_EXTENSION_ID: &str = "cghejngoabnbiclgncaajdpeaopbofmd";
const HOST_DESCRIPTION: &str = "Tab Hub local search";

#[derive(Debug, PartialEq, Eq)]
enum CliMode {
    Register { extension_id: String, name: String },
    Unregister { name: String },
    PrintManifest { name: String },
}

/// Chrome launches a Native Messaging host with the caller's origin
/// (`chrome-extension://<id>/`) and, on Windows, `--parent-window=<hwnd>` as
/// arguments. Only the three maintenance subcommands switch this binary into
/// CLI mode; anything else is a host launch and must never exit early.
fn is_cli_invocation(arguments: &[OsString]) -> bool {
    matches!(
        arguments.first().and_then(|value| value.to_str()),
        Some("--register" | "--unregister" | "--print-manifest")
    )
}

fn main() -> ExitCode {
    let arguments = env::args_os().skip(1).collect::<Vec<_>>();
    if !is_cli_invocation(&arguments) {
        run_stdio_host();
        return ExitCode::SUCCESS;
    }
    match parse_cli(&arguments).and_then(run_cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn parse_cli(arguments: &[OsString]) -> Result<CliMode, String> {
    let command = arguments
        .first()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "A UTF-8 subcommand is required".to_owned())?;
    match command {
        "--register" => {
            let extension_id = arguments
                .get(1)
                .and_then(|value| value.to_str())
                .ok_or_else(|| "--register requires an extension ID".to_owned())?;
            validate_extension_id(extension_id)?;
            let name = parse_optional_name(&arguments[2..])?;
            Ok(CliMode::Register {
                extension_id: extension_id.to_owned(),
                name,
            })
        }
        "--unregister" => Ok(CliMode::Unregister {
            name: parse_optional_name(&arguments[1..])?,
        }),
        "--print-manifest" => Ok(CliMode::PrintManifest {
            name: parse_optional_name(&arguments[1..])?,
        }),
        _ => Err(format!("Unsupported subcommand: {command}")),
    }
}

fn parse_optional_name(arguments: &[OsString]) -> Result<String, String> {
    let name = match arguments {
        [] => DEFAULT_HOST_NAME.to_owned(),
        [flag, value] if flag == "--name" => value
            .to_str()
            .ok_or_else(|| "Host name must be UTF-8".to_owned())?
            .to_owned(),
        _ => return Err("Expected optional --name <host-name>".to_owned()),
    };
    validate_host_name(&name)?;
    Ok(name)
}

fn validate_host_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains("..")
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"_.".contains(&byte))
    {
        return Err(
            "Host name must contain only lowercase letters, digits, underscores, and dots"
                .to_owned(),
        );
    }
    Ok(())
}

fn validate_extension_id(extension_id: &str) -> Result<(), String> {
    if extension_id.len() != 32
        || !extension_id
            .bytes()
            .all(|byte| (b'a'..=b'p').contains(&byte))
    {
        return Err("Extension ID must be 32 lowercase characters in the range a-p".to_owned());
    }
    Ok(())
}

fn run_cli(mode: CliMode) -> Result<(), String> {
    match mode {
        CliMode::Register { extension_id, name } => register_host(&name, &extension_id),
        CliMode::Unregister { name } => unregister_host(&name),
        CliMode::PrintManifest { name } => {
            let executable = current_executable()?;
            let origin = extension_origin(DEV_EXTENSION_ID);
            let manifest = build_manifest(&name, &executable, &[origin]);
            println!(
                "{}",
                serde_json::to_string_pretty(&manifest).map_err(|error| error.to_string())?
            );
            Ok(())
        }
    }
}

fn app_manifest_path(name: &str) -> Result<PathBuf, String> {
    let app_data = env::var_os("APPDATA").ok_or_else(|| "APPDATA is unavailable".to_owned())?;
    Ok(PathBuf::from(app_data)
        .join("TabHubLocalSearch")
        .join(format!("{name}.json")))
}

fn current_executable() -> Result<PathBuf, String> {
    let executable = env::current_exe().map_err(|error| error.to_string())?;
    if !executable.is_absolute() {
        return Err("The native host executable path is not absolute".to_owned());
    }
    Ok(executable)
}

fn extension_origin(extension_id: &str) -> String {
    format!("chrome-extension://{extension_id}/")
}

fn build_manifest(name: &str, executable: &Path, allowed_origins: &[String]) -> Value {
    json!({
        "name": name,
        "description": HOST_DESCRIPTION,
        "path": executable,
        "type": "stdio",
        "allowed_origins": allowed_origins,
    })
}

fn register_host(name: &str, extension_id: &str) -> Result<(), String> {
    let manifest_path = app_manifest_path(name)?;
    let executable = current_executable()?;
    let mut origins = if manifest_path.exists() {
        let text = fs::read_to_string(&manifest_path).map_err(|error| error.to_string())?;
        let value: Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
        value
            .get("allowed_origins")
            .and_then(Value::as_array)
            .ok_or_else(|| "Existing manifest has no valid allowed_origins array".to_owned())?
            .iter()
            .map(|value| {
                value
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "Existing manifest allowed_origins must be strings".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let origin = extension_origin(extension_id);
    if !origins.contains(&origin) {
        origins.push(origin);
    }
    let parent = manifest_path
        .parent()
        .ok_or_else(|| "Manifest path has no parent directory".to_owned())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let manifest = build_manifest(name, &executable, &origins);
    let text = serde_json::to_string_pretty(&manifest).map_err(|error| error.to_string())?;
    fs::write(&manifest_path, format!("{text}\n")).map_err(|error| error.to_string())?;
    run_reg(&[
        OsString::from("add"),
        OsString::from(registry_key(name)),
        OsString::from("/ve"),
        OsString::from("/d"),
        manifest_path.into_os_string(),
        OsString::from("/f"),
    ])
}

fn unregister_host(name: &str) -> Result<(), String> {
    let registry_result = run_reg(&[
        OsString::from("delete"),
        OsString::from(registry_key(name)),
        OsString::from("/f"),
    ]);
    let manifest_path = app_manifest_path(name)?;
    let manifest_result = match fs::remove_file(manifest_path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    };
    match (registry_result, manifest_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(registry), Ok(())) => Err(registry),
        (Ok(()), Err(manifest)) => Err(manifest),
        (Err(registry), Err(manifest)) => Err(format!(
            "Registry deletion failed: {registry}; manifest deletion failed: {manifest}"
        )),
    }
}

fn registry_key(name: &str) -> String {
    format!(r"HKCU\Software\Google\Chrome\NativeMessagingHosts\{name}")
}

fn run_reg(arguments: &[OsString]) -> Result<(), String> {
    let system_root =
        PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()));
    let system_root = if system_root.is_absolute() {
        system_root
    } else {
        PathBuf::from(r"C:\Windows")
    };
    let executable = system_root.join("System32").join("reg.exe");
    let mut command = Command::new(executable);
    command.args(arguments);
    configure_cli_no_window(&mut command);
    let status = command.status().map_err(|error| error.to_string())?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| format!("reg.exe failed with status {status}"))
}

#[cfg(windows)]
fn configure_cli_no_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000);
}

#[cfg(not(windows))]
fn configure_cli_no_window(_command: &mut Command) {}

enum InputEvent {
    Frame(Vec<u8>),
    Eof,
    Error,
}

struct Pending {
    request_id: Value,
    runner: RunningEngine,
    limit: usize,
    offset: usize,
    token: u64,
}

fn run_stdio_host() {
    let config = Config::load();
    let max_results = config
        .as_ref()
        .map(|config| config.max_results)
        .unwrap_or(50);
    let mut session = Session::new(max_results);
    let (input_sender, input_receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut input = BufReader::new(io::stdin());
        loop {
            match read_frame(&mut input) {
                Ok(Some(frame)) => {
                    if input_sender.send(InputEvent::Frame(frame)).is_err() {
                        return;
                    }
                }
                Ok(None) => {
                    let _ = input_sender.send(InputEvent::Eof);
                    return;
                }
                Err(_) => {
                    let _ = input_sender.send(InputEvent::Error);
                    return;
                }
            }
        }
    });
    let (engine_sender, engine_receiver) = mpsc::channel();
    let mut pending_search: Option<Pending> = None;
    let mut pending_count: Option<Pending> = None;
    let mut next_token = 0_u64;
    let mut output = BufWriter::new(io::stdout());

    loop {
        while let Ok(engine_output) = engine_receiver.try_recv() {
            match engine_output {
                EngineOutput::Search { token, result } => {
                    if pending_search
                        .as_ref()
                        .is_some_and(|pending| pending.token == token)
                    {
                        let pending = pending_search.take().unwrap();
                        let response = match (result, config.as_ref()) {
                            (Ok(raw), Ok(config)) => {
                                let payload = build_search_results(
                                    &mut session,
                                    config,
                                    raw,
                                    pending.limit,
                                    pending.offset,
                                );
                                json!({"requestId": pending.request_id, "ok": true, "op": "search", "results": payload["results"], "nextCursor": payload["nextCursor"]})
                            }
                            (Err(state), _) => response_error(
                                pending.request_id,
                                state.code(),
                                "Everything search failed",
                            ),
                            (_, Err(state)) => response_error(
                                pending.request_id,
                                state.code(),
                                "Host configuration is unavailable",
                            ),
                        };
                        let _ = write_frame(&mut output, &response);
                    }
                }
                EngineOutput::Count { token, result } => {
                    if pending_count
                        .as_ref()
                        .is_some_and(|pending| pending.token == token)
                    {
                        let pending = pending_count.take().unwrap();
                        let response = match result {
                            Ok(value) => {
                                json!({"requestId": pending.request_id, "ok": true, "op": "count", "total": {"kind": "exact", "value": value}})
                            }
                            Err(_) => {
                                json!({"requestId": pending.request_id, "ok": true, "op": "count", "total": {"kind": "unknown"}})
                            }
                        };
                        let _ = write_frame(&mut output, &response);
                    }
                }
            }
        }

        match input_receiver.recv_timeout(Duration::from_millis(20)) {
            Ok(InputEvent::Eof) => {
                if let Some(pending) = pending_search.take() {
                    pending.runner.cancel();
                }
                if let Some(pending) = pending_count.take() {
                    pending.runner.cancel();
                }
                return;
            }
            Ok(InputEvent::Error) => {
                let _ = write_frame(
                    &mut output,
                    &response_error(
                        Value::Null,
                        "invalid-frame",
                        "Invalid Native Messaging frame",
                    ),
                );
                return;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Ok(InputEvent::Frame(frame)) => {
                let value: Value = match serde_json::from_slice(&frame) {
                    Ok(value) => value,
                    Err(_) => {
                        let _ = write_frame(
                            &mut output,
                            &response_error(Value::Null, "invalid-request", "Invalid JSON"),
                        );
                        continue;
                    }
                };
                let op = match validate_request(&value) {
                    Ok(op) => op,
                    Err(response) => {
                        let _ = write_frame(&mut output, &response);
                        continue;
                    }
                };
                let id = request_id(&value);
                match op {
                    "hello" => {
                        session.hello();
                        let state = config
                            .as_ref()
                            .map(|_| HostState::Ready)
                            .unwrap_or_else(|state| *state);
                        let response = json!({"requestId": id, "ok": true, "op": "hello", "hostVersion": "0.1.0", "protocol": 1, "engine": {"state": state.code()}});
                        let _ = write_frame(&mut output, &response);
                    }
                    "search" | "count" => {
                        if session.require_hello().is_err() {
                            let _ = write_frame(
                                &mut output,
                                &response_error(
                                    id,
                                    HostState::ProtocolMismatch.code(),
                                    "hello is required first",
                                ),
                            );
                            continue;
                        }
                        let Some(query) = value
                            .get("query")
                            .and_then(Value::as_str)
                            .and_then(compile_literal_query)
                        else {
                            let _ = write_frame(
                                &mut output,
                                &response_error(id, "empty-query", "query must contain text"),
                            );
                            continue;
                        };
                        let Ok(config) = config.as_ref() else {
                            let _ = write_frame(
                                &mut output,
                                &response_error(
                                    id,
                                    config.as_ref().err().unwrap().code(),
                                    "Host configuration is unavailable",
                                ),
                            );
                            continue;
                        };
                        let limit =
                            config.bounded_limit(value.get("limit").and_then(Value::as_u64));
                        let offset = value
                            .get("cursor")
                            .and_then(Value::as_str)
                            .and_then(|cursor| cursor.parse::<usize>().ok())
                            .unwrap_or(0);
                        let count_only = op == "count";
                        let sender = engine_sender.clone();
                        next_token = next_token.wrapping_add(1);
                        match start_engine(
                            config, next_token, query, limit, offset, count_only, sender,
                        ) {
                            Ok(runner) => {
                                let slot = if count_only {
                                    &mut pending_count
                                } else {
                                    &mut pending_search
                                };
                                if let Some(previous) = slot.replace(Pending {
                                    request_id: id.clone(),
                                    runner,
                                    limit,
                                    offset,
                                    token: next_token,
                                }) {
                                    previous.runner.cancel();
                                    let _ = write_frame(
                                        &mut output,
                                        &response_error(
                                            previous.request_id,
                                            "cancelled",
                                            "Superseded by a newer request",
                                        ),
                                    );
                                }
                            }
                            Err(state) => {
                                let _ = write_frame(
                                    &mut output,
                                    &response_error(id, state.code(), "Everything is unavailable"),
                                );
                            }
                        }
                    }
                    "cancel" => {
                        let target = value
                            .get("targetRequestId")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let mut cancelled = false;
                        for pending in [&mut pending_search, &mut pending_count] {
                            if pending
                                .as_ref()
                                .is_some_and(|item| item.request_id.as_str() == Some(target))
                            {
                                pending.take().unwrap().runner.cancel();
                                cancelled = true;
                            }
                        }
                        let response = json!({"requestId": id, "ok": true, "op": "cancel", "cancelled": cancelled});
                        let _ = write_frame(&mut output, &response);
                    }
                    "act" => {
                        let result_id = match value.get("resultId") {
                            Some(Value::String(result_id)) => Some(result_id.as_str()),
                            Some(_) => {
                                let _ = write_frame(
                                    &mut output,
                                    &response_error(
                                        id,
                                        "invalid-request",
                                        "resultId must be a string",
                                    ),
                                );
                                continue;
                            }
                            None => None,
                        };
                        let path = if result_id.is_some() {
                            None
                        } else {
                            match value.get("path") {
                                Some(Value::String(path)) => Some(path.as_str()),
                                Some(_) => {
                                    let _ = write_frame(
                                        &mut output,
                                        &response_error(
                                            id,
                                            "invalid-request",
                                            "path must be a string",
                                        ),
                                    );
                                    continue;
                                }
                                None => None,
                            }
                        };
                        let action = value.get("action").and_then(Value::as_str).unwrap_or("");
                        let response = match config.as_ref() {
                            Ok(config) => {
                                action_response(&mut session, config, id, result_id, path, action)
                            }
                            Err(state) => response_error(
                                id,
                                state.code(),
                                "Host configuration is unavailable",
                            ),
                        };
                        let _ = write_frame(&mut output, &response);
                    }
                    _ => {
                        let _ = write_frame(
                            &mut output,
                            &response_error(id, "invalid-request", "Unsupported operation"),
                        );
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os_arguments(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn register_cli_uses_the_default_host_name() {
        assert_eq!(
            parse_cli(&os_arguments(&["--register", DEV_EXTENSION_ID])).unwrap(),
            CliMode::Register {
                extension_id: DEV_EXTENSION_ID.to_owned(),
                name: DEFAULT_HOST_NAME.to_owned(),
            }
        );
    }

    #[test]
    fn print_manifest_cli_accepts_a_custom_valid_name() {
        assert_eq!(
            parse_cli(&os_arguments(&[
                "--print-manifest",
                "--name",
                "com.example.host_1",
            ]))
            .unwrap(),
            CliMode::PrintManifest {
                name: "com.example.host_1".to_owned(),
            }
        );
    }

    #[test]
    fn cli_rejects_invalid_host_names_and_extension_ids() {
        assert!(parse_cli(&os_arguments(&["--print-manifest", "--name", "Bad-Host"])).is_err());
        assert!(parse_cli(&os_arguments(&["--register", "not-an-extension-id"])).is_err());
    }

    #[test]
    fn chrome_launch_arguments_select_the_stdio_host_not_the_cli() {
        // Chrome passes the caller origin and, on Windows, --parent-window=<hwnd>.
        // Treating those as a subcommand made the host exit before its first frame
        // ("Native host has exited" in the extension) — found by the parent's
        // real-host smoke on 2026-09-02.
        assert!(!is_cli_invocation(&os_arguments(&[])));
        assert!(!is_cli_invocation(&os_arguments(&[
            "chrome-extension://cghejngoabnbiclgncaajdpeaopbofmd/",
            "--parent-window=0",
        ])));
        assert!(!is_cli_invocation(&os_arguments(&["--parent-window=123456"])));
        assert!(is_cli_invocation(&os_arguments(&["--register", DEV_EXTENSION_ID])));
        assert!(is_cli_invocation(&os_arguments(&["--unregister"])));
        assert!(is_cli_invocation(&os_arguments(&["--print-manifest"])));
    }

    #[test]
    fn manifest_has_the_native_messaging_contract() {
        let origin = extension_origin(DEV_EXTENSION_ID);
        let manifest = build_manifest(
            DEFAULT_HOST_NAME,
            Path::new(r"C:\Program Files\Tab Hub\tab-hub-native-host.exe"),
            std::slice::from_ref(&origin),
        );
        assert_eq!(manifest["name"], DEFAULT_HOST_NAME);
        assert_eq!(manifest["description"], HOST_DESCRIPTION);
        assert_eq!(
            manifest["path"],
            r"C:\Program Files\Tab Hub\tab-hub-native-host.exe"
        );
        assert_eq!(manifest["type"], "stdio");
        assert_eq!(manifest["allowed_origins"][0], origin);
    }
}
