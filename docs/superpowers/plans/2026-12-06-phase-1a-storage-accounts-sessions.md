# Phase 1a: Storage, Accounts, Projects and Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Rust backend keeps Nexum's own data in an encrypted SQLite database, manages Claude accounts (add, sign in, status), projects and sessions, stores every chat event, and resumes conversations automatically, all exposed to the frontend as typed Tauri commands.

**Architecture:** A `storage` module opens a SQLCipher database whose key is generated once and kept in the OS secret store, and runs numbered migrations. Thin repository functions in `accounts/`, `projects/` and `sessions/` read and write it. A `SessionService` sits between the Claude adapter and the UI: it persists events, applies "always allow" rules, records usage, and restarts the CLI with `--resume` when a message is sent to a stopped session. Tauri commands are thin wrappers over these modules. The window UI is plan 1b. The phase 0 debug screen keeps working on the new commands, as the manual test bench.

**Tech Stack:** Rust (tokio, rusqlite with `bundled-sqlcipher-vendored-openssl`, keyring, serde, uuid v7), Tauri 2 commands and channels, TypeScript API wrapper, cargo test, Vitest.

**Spec:** `docs/DESIGN.md` (§6 decisions, §7 data model, §9 phase 1). Phase 0 results: `docs/SPIKES.md`.

## Global Constraints

- Rule 1: no provider APIs, no API keys. Only the official CLIs.
- Rule 2: never read, copy, move or send CLI credentials. Sign-in only through `claude auth login` in the built-in terminal; status only through `claude auth status --json`. No code opens, stats or parses a CLI credential file. `tests/guard_credentials.rs` keeps enforcing this.
- Rule 3: no automatic account switching.
- Rule 4: macOS, Windows and Linux. Paths through `std::path`/`OsString`; nothing assumes bash; CI green on all three.
- Rule 5: any user-visible string goes through `src/i18n/en.json` and `es.json`. Backend errors returned to the UI carry a stable `code` the frontend translates. The English `message` is only for logs.
- Rule 6: everything in English except `es.json` and `README.es.md`.
- IDs are UUIDv7 everywhere; `messages` is append-only (sync groundwork, DESIGN §6).
- Database: SQLCipher (AES-256). The key is Nexum's own, 32 random bytes in the OS secret store under service `io.github.lgiucleab.nexum`, entry `database-key`. It is never written to disk in plain form. There is no plaintext fallback.
- Data folder: Tauri's `app_data_dir()` (`io.github.lgiucleab.nexum`). Database `nexum.db`; account folders `accounts/<account-uuid>/`.
- Header comment in every file, doc comment on every item, English only. Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Gate before each commit: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`. Rebuild examples with `cargo build --examples` when `fake_cli` changes. For frontend changes: `bun run lint`, `bun run test`.

## Review Focus

1. **The OS secret store is unavailable or refuses**: Linux with no Secret Service, a locked keychain, or the user denies access. Nexum must stop with a clear, translatable error. It must never create an unencrypted database or write the key to a file. (Task 2 test `open_fails_cleanly_without_key_store`.)
2. **Nexum is killed mid-turn, then restarted.** Events already received stay stored, and new events continue the sequence with no duplicate or missing `seq`. (Task 3 test `append_continues_seq_after_reopen`.)
3. **Two sessions stream at once**: same project, two accounts. Their messages never mix, and each session's `seq` stays gap-free. (Task 3 test `concurrent_appends_keep_seq_per_session`.)
4. **Account folder paths with spaces and non-ASCII characters** (Windows user "José Pérez"). The sign-in command and the session's isolation variables carry the exact path. (Task 4 test `login_command_keeps_unicode_path`.)
5. **Resuming a conversation the CLI no longer has** (its transcript was deleted). The session must report it, clear the stale CLI session id, and start fresh on the next message instead of failing forever. (Task 5 test `stale_resume_starts_fresh`.)

---

### Task 1: Encrypted database and migrations

**Files:**

- Modify: `src-tauri/Cargo.toml` (add `rusqlite = { version = "<latest>", features = ["bundled-sqlcipher-vendored-openssl"] }`)
- Create: `src-tauri/src/storage/mod.rs`, `src-tauri/src/storage/migrations.rs`
- Modify: `src-tauri/src/lib.rs` (`pub mod storage;`)
- Test: in-file `#[cfg(test)]` in `storage/mod.rs`

**Interfaces:**

- Produces:
  - `pub struct Db` (wraps `std::sync::Mutex<rusqlite::Connection>`; `Send + Sync`)
  - `pub fn Db::open(path: &Path, key: &[u8; 32]) -> Result<Db, StorageError>`
  - `pub fn Db::with<T>(&self, f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>) -> Result<T, StorageError>`
  - `pub enum StorageError { KeyUnavailable(String), WrongKey, Sql(rusqlite::Error), Io(std::io::Error) }` (thiserror)
  - `pub fn StorageError::code(&self) -> &'static str`, returning `storage.key_unavailable`, `storage.wrong_key`, `storage.sql` or `storage.io`
  - The schema is the DESIGN §7 data model, as migration 1. Tables: `accounts`, `projects`, `sessions`, `messages` (UNIQUE(session_id, seq)), `permission_rules`, `usage_snapshots` (with `status`), `layouts`, `queue_items`. Every id is TEXT (UUIDv7) and timestamps are INTEGER Unix milliseconds. `accounts.config_dir` is nullable (NULL = the CLI's default login).

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn open_creates_schema()                // tables exist; PRAGMA user_version == migrations::LATEST
#[test] fn reopen_is_idempotent()              // open twice with same key: no error, version unchanged
#[test] fn file_is_encrypted()                 // first 16 bytes of the file != b"SQLite format 3\0"
#[test] fn wrong_key_is_reported()             // open with another key -> Err(StorageError::WrongKey)
#[test] fn messages_seq_is_unique_per_session() // inserting the same (session_id, seq) twice fails
```

- [ ] **Step 2: Run them, expect FAIL**

Run: `cargo test --lib storage`
Expected: compile errors (module missing), then FAIL once stubs exist.

- [ ] **Step 3: Implement `Db::open`**

Set the key first with `PRAGMA key = "x'<hex>'"` (the raw-key form, so no KDF runs on a key that is already random). Then run `SELECT count(*) FROM sqlite_master`, and map `SQLITE_NOTADB` to `WrongKey`. Set `PRAGMA foreign_keys = ON` and `journal_mode = WAL`. Migrations are a `&[&str]` applied in one transaction each, tracked with `PRAGMA user_version`. No migration crate.

- [ ] **Step 4: Run tests, expect PASS; run the gate**

Run: `cargo test --lib storage` then the full gate.
Expected: PASS. Note the first build compiles SQLCipher and OpenSSL, which takes minutes.

- [ ] **Step 5: Push and check CI builds SQLCipher on all three OSes**

Expected: green. Windows builds OpenSSL with the runner's Perl. If any OS fails, fix the CI setup in this task before moving on.

- [ ] **Step 6: Commit** `feat(storage): encrypted SQLite database with migrations`

---

### Task 2: Database key in the OS secret store

**Files:**

- Modify: `src-tauri/Cargo.toml` (add `keyring = { version = "<latest 3.x>", features = ["apple-native", "windows-native", "sync-secret-service", "vendored"] }`)
- Create: `src-tauri/src/storage/key.rs`
- Modify: `src-tauri/tests/guard_credentials.rs` (allow-list: the words `keyring`/`keychain` are allowed only in `src-tauri/src/storage/key.rs`; CLI credential file names stay forbidden everywhere, including that file)
- Modify: `.github/workflows/ci.yml` (add `libdbus-1-dev` to the Linux apt packages if the build needs it)

**Interfaces:**

- Consumes: `Db::open`, `StorageError` (Task 1).
- Produces:
  - `pub trait KeyStore: Send + Sync { fn get(&self) -> Result<Option<[u8; 32]>, StorageError>; fn set(&self, key: &[u8; 32]) -> Result<(), StorageError>; }`
  - `pub struct OsKeyStore` (service `io.github.lgiucleab.nexum`, entry `database-key`, value hex)
  - `pub struct MemoryKeyStore` (tests only; `#[cfg(test)]` or `pub` under a `test-support` module)
  - `pub fn open_or_create(path: &Path, store: &dyn KeyStore) -> Result<Db, StorageError>`. This gets the key, or creates one with `getrandom`/`rand`'s OS RNG only if no database file exists yet. If the file exists but there is no key, it returns `KeyUnavailable`: it never makes a new key for an existing database.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn first_open_creates_and_stores_key()     // MemoryKeyStore empty -> Db opens, store now has a key
#[test] fn second_open_reuses_key()                // same store, same file -> opens, data from first open visible
#[test] fn open_fails_cleanly_without_key_store()  // store.get() -> Err(KeyUnavailable): Err returned, no file created
#[test] fn existing_db_without_key_is_not_recreated() // file exists, store empty -> Err(KeyUnavailable), file bytes unchanged
#[test] fn guard_allows_keyring_only_in_key_rs()   // in guard_credentials.rs: a temp tree with "keyring" in another file is a hit
```

- [ ] **Step 2: Run, expect FAIL**: `cargo test storage::key` and `cargo test --test guard_credentials`.

- [ ] **Step 3: Implement** `key.rs`, the guard allow-list (a `const ALLOWED: &[(&str, &str)] = &[("storage/key.rs", "keyring"), ("storage/key.rs", "keychain")]` matched on the path with `/` normalized), and `open_or_create`. Write the header comment of `key.rs` so it says this is Nexum's own key and never a CLI credential.

- [ ] **Step 4: Run tests and the gate, expect PASS.** Push and check CI on all three OSes (keyring's Linux backend needs D-Bus at build time).

- [ ] **Step 5: Commit** `feat(storage): keep the database key in the OS secret store`

---

### Task 3: Repositories

**Files:**

- Create: `src-tauri/src/accounts/mod.rs`, `src-tauri/src/projects/mod.rs`, `src-tauri/src/sessions/mod.rs` (repository part), `src-tauri/src/sessions/messages.rs`, `src-tauri/src/sessions/rules.rs`, `src-tauri/src/usage/mod.rs`
- Modify: `src-tauri/src/lib.rs` (modules)

**Interfaces:**

- Consumes: `Db::with`, `StorageError` (Task 1); `ClientKind`, `AccountRef`, `AgentEvent`, `UsageInfo` (phase 0).
- Produces (all take `&Db`, return `Result<_, StorageError>`, and are serde-serializable with `camelCase` field names):
  - `Account { id: Uuid, client: ClientKind, name: String, color: String, config_dir: Option<PathBuf>, created_at: i64 }`
  - `Account::as_ref(&self) -> AccountRef`
  - `accounts::create(db, client, name, color, config_dir: Option<PathBuf>) -> Account`, `accounts::list(db) -> Vec<Account>`, `accounts::update(db, id, name, color) -> ()`, `accounts::remove(db, id) -> ()` (removes the record only; the folder stays, see Task 4), `accounts::get(db, id) -> Option<Account>`
  - `Project { id, name, path: PathBuf, created_at }`, plus `projects::{add(db, path) -> Project, list, remove, get}`. `add` derives `name` from the folder name and rejects a duplicate path.
  - `Session { id, project_id, account_id, client, title: String, model: Option<String>, mode: SessionMode, worktree_path: Option<PathBuf>, branch: Option<String>, cli_session_id: Option<String>, status: SessionStatus, created_at }`, with `SessionMode { Chat, Cli }` and `SessionStatus { Idle, Running, Stopped, Error }`
  - `sessions::{create(db, NewSession) -> Session, list(db, project_id) -> Vec<Session>, get, set_cli_session_id(db, id, Option<&str>), set_status(db, id, SessionStatus), set_title(db, id, &str)}`
  - `messages::append(db, session_id, role: &str, event: &AgentEvent) -> i64` returns the assigned `seq`, which is `MAX(seq)+1` for that session inside the same transaction. `messages::list(db, session_id) -> Vec<StoredMessage { seq, role, event: AgentEvent, created_at }>`.
  - `rules::add(db, project_id, client, tool, pattern) -> ()` and `rules::matches(db, project_id, client, tool, input: &serde_json::Value) -> bool`. Shell tools (`Bash`) match only when the command is exactly the stored pattern; every other tool's rule uses pattern `*` and matches any input. Engineer's call, the conservative reading of "always allow in this project".
  - `usage::record(db, account_id, &UsageInfo, status: Option<&str>, cost_usd: Option<f64>)` and `usage::latest(db, account_id) -> Option<UsageSnapshot>`

- [ ] **Step 1: Write the failing tests** (one per behavior; each opens a `Db` in a `tempfile::tempdir()` with a fixed key)

```rust
#[test] fn account_round_trip()                    // create default (config_dir None) + secondary; list returns both, as_ref keeps config_dir
#[test] fn project_add_rejects_duplicate_path()
#[test] fn session_create_and_update()             // set_cli_session_id / set_status persisted
#[test] fn append_assigns_increasing_seq()         // 1, 2, 3 for one session; other session starts at 1
#[test] fn append_continues_seq_after_reopen()     // append 2, drop Db, reopen, append -> seq 3
#[test] fn concurrent_appends_keep_seq_per_session() // 2 threads x 2 sessions x 50 appends: each session seq == 1..=100 exactly
#[test] fn messages_round_trip_events()            // TextDelta, PermissionRequest, TurnEnd come back equal
#[test] fn bash_rule_matches_exact_command_only()  // "cargo test" allowed; "cargo test && rm -rf ~" not
#[test] fn non_shell_rule_matches_any_input()
#[test] fn usage_latest_is_newest()
```

- [ ] **Step 2: Run, expect FAIL**: `cargo test --lib accounts projects sessions usage`

- [ ] **Step 3: Implement** the functions above. Store enums as snake_case TEXT and timestamps with `chrono::Utc::now().timestamp_millis()`. Store `AgentEvent` as `payload_json` through its existing serde form. Collapse `TextDelta` runs at the service layer (Task 5), not here.

- [ ] **Step 4: Run tests and the gate, expect PASS.**

- [ ] **Step 5: Commit** `feat(storage): repositories for accounts, projects, sessions, messages, rules and usage`

---

### Task 4: Claude account sign-in and status

**Files:**

- Create: `src-tauri/src/accounts/claude.rs`
- Create: `src-tauri/tests/fixtures/claude/auth_status_signed_in.json`, `auth_status_signed_out.json` (recorded live with `claude auth status --json`, then redacted: drop email/org fields, home → `/HOME`)
- Modify: `src-tauri/examples/fake_cli.rs` (mode `auth-status`: print `FAKE_CLI_FIXTURE` to stdout and exit 0)

**Interfaces:**

- Consumes: `discovery::{find_cli, isolation_env}`, `Account`, `accounts::create`.
- Produces:
  - `AccountStatus { signed_in: bool, method: Option<String> }` (serde camelCase)
  - `parse_auth_status(json: &str) -> Result<AccountStatus, AdapterError>`, which reads only `loggedIn` and `authMethod`. Any other field is ignored, never logged and never stored.
  - `async fn auth_status(cli: &Path, account: &AccountRef) -> Result<AccountStatus, AdapterError>`. It runs `<cli> auth status --json` with the account's isolation env and the same PATH handling as `build_command`, with a 10 s timeout.
  - `LaunchSpec { program: PathBuf, args: Vec<OsString>, env: Vec<(OsString, OsString)> }`
  - `login_command(cli: &Path, account: &AccountRef) -> LaunchSpec`, which gives `claude auth login` plus the account's isolation env. The UI opens it in the PTY.
  - `new_account_dir(data_dir: &Path, id: Uuid) -> std::io::Result<PathBuf>`, which creates `accounts/<id>` and returns it.

- [ ] **Step 1: Record the fixtures**: run `claude auth status --json` for the default login (signed in) and with `CLAUDE_CONFIG_DIR` set to an empty temp folder (signed out). Redact with `scripts/redact-fixture.ts`, extended if needed. Check by eye that no email, org name or account id remains.

- [ ] **Step 2: Write the failing tests**

```rust
#[test] fn parses_signed_in_fixture()      // signed_in true, method Some(..)
#[test] fn parses_signed_out_fixture()     // signed_in false
#[test] fn parse_rejects_garbage()         // Err, not panic
#[tokio::test] async fn auth_status_runs_cli_with_isolation() // fake_cli auth-status mode; FAKE_CLI_STDIN_LOG-style env dump proves CLAUDE_CONFIG_DIR was set
#[test] fn login_command_keeps_unicode_path() // config_dir "José Pérez/acc 1": env value == that exact OsString; args == ["auth","login"]
#[test] fn default_account_login_sets_no_isolation() // config_dir None -> env has no CLAUDE_CONFIG_DIR
```

- [ ] **Step 3: Run, expect FAIL.** Then `cargo build --examples`.

- [ ] **Step 4: Implement.** Pull the env and PATH setup out of `claude::build_command` into a shared `fn child_env(cli, account) -> Vec<(OsString, OsString)>` so the session, status and login all use one code path. `build_command`'s existing tests must stay green.

- [ ] **Step 5: Run tests and the gate, expect PASS.** `cargo test --test guard_credentials` must pass: the fixtures and code name no credential files.

- [ ] **Step 6: Commit** `feat(accounts): Claude sign-in command and status through the CLI`

---

### Task 5: Session service

**Files:**

- Create: `src-tauri/src/sessions/service.rs`
- Create: `src-tauri/tests/session_service.rs`
- Create: `src-tauri/tests/fixtures/claude/resume_missing.jsonl` (recorded live: `claude -p --resume <random uuid> --output-format stream-json --verbose`, then redacted)

**Interfaces:**

- Consumes: Task 3 repositories, `ClaudeAdapter`, `AgentSession`, `AgentEvent`, `SpawnOptions`.
- Produces:
  - `pub struct SessionService` (holds `Arc<Db>`, an adapter factory `Arc<dyn Fn(ClientKind) -> Box<dyn AgentAdapter> + Send + Sync>` so tests can inject a `ClaudeAdapter` pointed at `fake_cli`, and the live sessions `tokio::sync::Mutex<HashMap<Uuid, Live>>`, with one lock per session so one slow CLI never blocks another)
  - `async fn SessionService::send(&self, session_id: Uuid, text: &str, on_event: EventSink) -> Result<(), ServiceError>`. If the session has no live process, it spawns one first, with `resume = cli_session_id`.
  - `async fn answer_permission(&self, session_id, request_id: &str, decision: PermissionDecision, tool: &str, input: &Value) -> Result<(), ServiceError>`. `AlwaysAllow` also calls `rules::add`.
  - `async fn stop(&self, session_id) -> Result<(), ServiceError>`, `async fn shutdown_all(&self)` (replaces `ChatSessions::shutdown_all`)
  - `type EventSink = Arc<dyn Fn(&AgentEvent) + Send + Sync>`
  - `ServiceError { code(): &'static str }` with codes `session.not_found`, `session.cli_missing`, `session.spawn_failed`, `storage.*`
- Behavior, per event from the adapter:
  - **`SessionStarted`:** `set_cli_session_id`.
  - **`PermissionRequest`:** if `rules::matches`, answer `Allow` automatically, store the event plus an `auto_allowed` marker, and do not forward it.
  - **`Usage`:** `usage::record`.
  - **`TurnEnd`:** status `Idle`.
  - **`Exited`:** drop the live process and set status `Stopped` (`Error` if the turn had not ended).
  - Every event is appended to `messages`. A `TextDelta` run is stored as one combined `TextDelta` when the turn ends, so history doesn't hold thousands of rows per reply. The live sink still gets every delta.
  - **Stale resume:** if a resumed process ends with the "no conversation found" result (recorded fixture), clear `cli_session_id`, store a warning event, and retry the same message once without `resume`.

- [ ] **Step 1: Record `resume_missing.jsonl`** and redact it.

- [ ] **Step 2: Write the failing tests** (in `tests/session_service.rs`, using `fake_cli` replay)

```rust
#[tokio::test] async fn send_spawns_and_persists_events()   // after TurnEnd: messages has SessionStarted + one combined TextDelta + TurnEnd; cli_session_id stored
#[tokio::test] async fn send_after_exit_resumes()           // fake_cli logs argv: second spawn has "--resume <id from first>"
#[tokio::test] async fn always_allow_rule_auto_answers()    // rule for Bash "ls"; perm fixture for Bash "ls": stdin log has allow control_response, sink never saw PermissionRequest
#[tokio::test] async fn usage_is_recorded()                 // usage::latest(account) is Some after a turn
#[tokio::test] async fn stale_resume_starts_fresh()         // session with bogus cli_session_id + resume_missing fixture then multi_turn: cli_session_id replaced, warning stored, reply arrives
#[tokio::test] async fn sessions_do_not_block_each_other()  // session A on fake_cli hang mode; session B send completes within 5 s
```

`fake_cli` needs an `argv` log (`FAKE_CLI_ARGV_LOG`) and per-spawn fixtures (`FAKE_CLI_FIXTURE` may be a `;`-separated list, where spawn N uses entry N, tracked by a counter file next to the log).

- [ ] **Step 3: Run, expect FAIL.** `cargo build --examples` first.

- [ ] **Step 4: Implement.**

- [ ] **Step 5: Run tests (three times in a row: these are timing-sensitive) and the gate, expect PASS.**

- [ ] **Step 6: Commit** `feat(sessions): session service with history, resume and always-allow rules`

---

### Task 6: Tauri commands, typed frontend API and wiring

**Files:**

- Modify: `src-tauri/src/commands.rs` (replace `ChatSessions`/`chat_*` with the commands below; keep the `pty_*` ones and add `pty_open_command`)
- Modify: `src-tauri/src/lib.rs` (`setup`: resolve `app_data_dir`, `open_or_create(dir/nexum.db, &OsKeyStore)`, manage `Arc<Db>` and `SessionService`; on a `StorageError`, show a native dialog with the translated message and exit. On `RunEvent::Exit`, call `SessionService::shutdown_all` and `PtyService::kill_all`.)
- Create: `src/lib/api.ts` (typed `invoke` wrappers plus TS types mirroring the Rust serde types), `src/lib/api.test.ts`
- Modify: `src/features/debug/*` (use the new API: pick or add a project, account and session, then chat)
- Modify: `src/i18n/en.json`, `src/i18n/es.json` (`errors.<code>` for every backend error code, and the debug screen's new labels)

**Interfaces:**

- Consumes: everything above.
- Produces (commands; errors are serialized as `{ code: string, message: string }`):
  - `accounts_list() -> Account[]`, `accounts_add(client, name, color, useDefaultLogin: bool) -> Account`, `accounts_update(id, name, color)`, `accounts_remove(id)`, `accounts_status(id) -> AccountStatus`, `accounts_login(id, cols, rows, onOutput: Channel<PtyMessage>) -> ptyId`
  - `projects_list()`, `projects_add(path) -> Project`, `projects_remove(id)`
  - `sessions_list(projectId) -> Session[]`, `sessions_create({ projectId, accountId, title, model? }) -> Session`, `sessions_messages(id) -> StoredMessage[]`, `sessions_send(id, text, onEvent: Channel<AgentEvent>)`, `sessions_answer_permission(id, requestId, decision, tool, input)`, `sessions_stop(id)`
  - `pty_open_command(spec: LaunchSpec, cols, rows, onOutput) -> ptyId` (internal use by `accounts_login`; not exposed to the frontend with arbitrary programs)
  - `src/lib/api.ts` exports one async function per command, with the same names in camelCase (`accountsList`, ...), and `type ApiError = { code: string; message: string }`.

- [ ] **Step 1: Write the failing tests**

```rust
// commands.rs #[cfg(test)]: the error mapping
#[test] fn errors_serialize_with_code()      // StorageError::WrongKey -> {"code":"storage.wrong_key",...}
#[test] fn accounts_add_default_has_no_dir() // core fn behind accounts_add with useDefaultLogin=true -> config_dir None
#[test] fn accounts_add_creates_folder()     // useDefaultLogin=false -> accounts/<id> exists under the temp data dir
```

```ts
// src/lib/api.test.ts (mock @tauri-apps/api/core invoke)
test("accountsAdd sends camelCase args", ...)     // invoke called with ("accounts_add", { client, name, color, useDefaultLogin })
test("api errors keep code", ...)                 // rejected { code } surfaces as ApiError with that code
test("every backend error code has en and es text", ...) // codes list exported from api.ts all exist under errors.* in both files
```

- [ ] **Step 2: Run, expect FAIL**: `cargo test --lib commands` and `bun run test`.

- [ ] **Step 3: Implement.** Keep each command a thin wrapper around a plain `fn`/`async fn` that takes the data dir and the services as arguments, so the tests above call those directly and need no Tauri runtime.

- [ ] **Step 4: Run all tests and the gate, expect PASS.**

- [ ] **Step 5: Manual check in `bun run tauri dev`** (screenshot kept out of the repo):
  1. Add the default account and a second account.
  2. Sign the second one in through the terminal and check that its status turns signed in.
  3. Add the Nexum project and chat with each account at once.
  4. Quit, reopen, and check that the history shows.
  5. Send "continue" and check that the conversation resumes.

  This is the phase 1 acceptance criterion at backend level.

- [ ] **Step 6: Commit** `feat(app): typed commands for accounts, projects and sessions`. Then push and check CI on all three OSes.
