use serde_json::json;
use std::io::{Read, Write};
use std::process::{Command, Stdio};

#[test]
fn hello_stdout_contains_only_one_native_message_frame() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_tab-hub-native-host"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let request = serde_json::to_vec(
        &json!({"version": 1, "requestId": "test-hello", "op": "hello", "clientVersion": "0.1.0"}),
    )
    .unwrap();
    let stdin = child.stdin.as_mut().unwrap();
    stdin
        .write_all(&(request.len() as u32).to_le_bytes())
        .unwrap();
    stdin.write_all(&request).unwrap();
    drop(child.stdin.take());
    let mut output = Vec::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_end(&mut output)
        .unwrap();
    assert!(child.wait().unwrap().success());
    assert!(output.len() >= 4);
    let length = u32::from_le_bytes(output[..4].try_into().unwrap()) as usize;
    assert_eq!(output.len(), length + 4);
    let response: serde_json::Value = serde_json::from_slice(&output[4..]).unwrap();
    assert_eq!(response["requestId"], "test-hello");
    assert_eq!(response["ok"], true);
}
