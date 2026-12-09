# Tab Hub Local Search native host

This Rust binary is the Step 1-B Native Messaging host. It searches the local
Everything index, returns only configured paths, and can reveal an approved
result or an approved absolute path in Explorer.

## Configuration

Copy `config.example.json` to:

`%APPDATA%\\TabHubLocalSearch\\config.json`

The host never accepts configuration changes from the extension. An empty or
missing `allowedRoots` closes search with `config-missing`.

The approved `es.exe` 1.1.0.37 was measured against Everything 1.4.1.1032 on
2026-09-02. Its CSV contract is:

- `sizeFormat` 1 is bytes.
- `dateFormat` 3 is ISO-8601 UTC, for example `2026-09-02T00:50:40Z`.
- The header is exactly `Filename,Size,Date Modified,Attributes`.
- `Attributes` is a numeric bit field. `FILE_ATTRIBUTE_DIRECTORY` is bit
  `0x10`; legacy text containing `D` remains accepted as a fallback.
- A directory `Filename` ends in `\`.

## Search scoping measured on the real index

Allowed roots, denied roots, and the compiled user literal are separate final
arguments to `es.exe`. They must not be concatenated into one argument. Root
characters are encoded with the same `#<n>:` literal form as user text. This
avoids embedded quotes, which `es.exe` 1.1.0.37 did not interpret correctly
when Rust `Command::args` applied Windows argument quoting. With the live
configuration, the exact process arguments were:

```text
<path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:>
!<path:#71:#58:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#115:#115:#104:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#99:#108:#97:#117:#100:#101:#92:#116:#111:#107:#101:#110:#115:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#111:#114:#97:#99:#108:#101:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#65:#112:#112:#68:#97:#116:#97:#92:#82:#111:#97:#109:#105:#110:#103:#92:#77:#105:#99:#114:#111:#115:#111:#102:#116:#92:#67:#114:#121:#112:#116:#111:#92:>
```

The PowerShell reproduction of the argument-vector measurements was (one
folder name is withheld; its line keeps the measured count):

```powershell
$es = 'C:\Users\miyaz\html-editor-extension\native-host\bin\es.exe'
$allow = '<path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:>'
$deny = '!<path:#71:#58:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#115:#115:#104:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#99:#108:#97:#117:#100:#101:#92:#116:#111:#107:#101:#110:#115:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#46:#111:#114:#97:#99:#108:#101:#92:|path:#67:#58:#92:#85:#115:#101:#114:#115:#92:#109:#105:#121:#97:#122:#92:#65:#112:#112:#68:#97:#116:#97:#92:#82:#111:#97:#109:#105:#110:#103:#92:#77:#105:#99:#114:#111:#115:#111:#102:#116:#92:#67:#114:#121:#112:#116:#111:#92:>'
& $es -get-result-count $allow $deny '#68:#114:#111:#112:#98:#111:#120:'
# 214 (Dropbox)
& $es -get-result-count $allow $deny '#<n>:#<n>:#<n>:'
# 215 (a three-kanji folder name)
& $es -get-result-count $allow $deny '#46:#100:#114:#111:#112:#98:#111:#120:#46:#99:#97:#99:#104:#101:'
# 2 (.dropbox.cache)
& $es -get-result-count $allow $deny '#112:#121:#116:#101:#115:#116:#45:#50:#55:#56:#54:'
# 0 (pytest-2786)
```

The index is live, so counts can drift. The measured global/scoped Dropbox
counts were 520/214. Multiple allowed roots use
`<path:<encoded-root-a>|path:<encoded-root-b>>`; multiple denied roots use
`!<path:<encoded-root-a>|path:<encoded-root-b>>`.

The positive allowed-root scope excludes UNC and other drives in the current
local-C configuration. There is no verified generic Everything 1.4 search
function for removable volumes. For general configurations, disallowed UNC
roots and removable drive roots are removed from the positive scope, and the
host repeats its network/removable/allowed/denied checks on every returned
path. Count and exported search receive the same scope arguments.

`es.exe` 1.1.0.37 pages CSV export with the pair
`-viewport-count <limit> -viewport-offset <offset>`. The earlier
`-n <limit> -o <offset>` form returned zero rows after page one; combining
`-n` with `-viewport-offset` also capped the population before applying the
offset. The viewport pair was measured at offsets 0, 50, 100, and 200.

## Reveal safety and behavior

- A request must contain either a known, unexpired `resultId` or a Windows
  absolute `path`. When both are present, `resultId` wins.
- Parent components (`..`), disallowed UNC paths, and device path prefixes are
  rejected before filesystem access.
- The original path must pass `allowedRoots`/`deniedRoots`, must exist, and is
  then canonicalized. The canonical final path is checked again before use, so
  junctions and symbolic links cannot escape the permitted roots.
- Explorer is launched by absolute path as `%SystemRoot%\\explorer.exe` (or
  `C:\Windows\explorer.exe`) with the raw argument `/select,"<final-path>"`.
  Spawn success is the success condition; the child is not waited on.
- Reveal opens a new Explorer window each time. Window reuse is deferred to
  Step 1-D (window compaction integration).
- `act` with `action: "open"` follows the same validation chain and then opens
  the directory itself (raw argument `"<final-path>"`, no `/select,`). It is
  accepted only for directories; a file answers `invalid-request`. Search results
  advertise it as `allowedActions: ["reveal", "open"]` on directory rows. The
  success state is `opened`.

## Safety properties

- User text is never an `es.exe` option. Each Unicode scalar is emitted as an
  Everything `#<n>:` literal character form; filename matching is the default,
  and the compiled expression is one final process argument. Real-index
  measurement on 2026-09-02: a three-kanji folder name, plain and in its
  `#<n>:` form, returned the same population; legacy `&#<n>:`
  returned zero.
- `es.exe`, `explorer.exe`, and `reg.exe` are launched only by absolute path
  using Rust argument vectors. No shell is used.
- Search and registry helper processes use `CREATE_NO_WINDOW`. Explorer does
  not, because its window is the requested result.
- Query scoping and the host-side path filter are deliberately both retained.

## Native Messaging registration helpers

The default host name is `com.miyafcos.tabhub_localsearch`.

```powershell
tab-hub-native-host.exe --print-manifest [--name com.example.host]
tab-hub-native-host.exe --register <extension-id> [--name com.example.host]
tab-hub-native-host.exe --unregister [--name com.example.host]
```

`--register` writes `%APPDATA%\\TabHubLocalSearch\\<host-name>.json`, preserves
existing `allowed_origins` without duplicating the requested origin, and
registers that absolute JSON path under
`HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\<host-name>`.
`--print-manifest` changes nothing and prints the development manifest.

- Development extension ID: `cghejngoabnbiclgncaajdpeaopbofmd`
- Store extension ID: `kmoalfkheildmnpcboecdphcngcpkkdf`

Only the development ID is registered during development. Add the store ID
after publication.

## Build and test

```powershell
cd C:\Users\miyaz\html-editor-extension\native-host
cargo build --release
cargo clippy
cargo test
```
