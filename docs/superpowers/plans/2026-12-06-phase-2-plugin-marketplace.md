# Phase 2: Plugin Marketplace per Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Plugins screen with one marketplace per provider (Claude Code, Codex, Gemini, OpenCode). It has sections All / Plugins / Skills / Connectors, a Discover / Installed switch and Marketplaces (Claude and Codex). Every write runs in one account or in all accounts of that provider, with a result per account. Accounts for Codex, Gemini and OpenCode are added too.

**Architecture:**

- **Backend:** a new `market` module.
  - Every CLI call goes through one runner (`market::runner::run_cli`). It uses `process::output_within`, the account's isolation environment, an argument list (no shell) and a timeout per command.
  - Each provider file (`market/{claude,codex,gemini,opencode}.rs`) has two jobs:
    1. Turn that CLI's output (recorded fixtures) into a common `Item` list.
    2. Turn a common `Action` into that CLI's arguments.
  - Gemini and OpenCode Discover come from two public catalogs. `market/catalog.rs` fetches them with `reqwest` (rustls) and caches them in the data dir for a day. Search, filtering and the 200-row cap all run in Rust.
  - Actions that need the user's own input go to the built-in terminal (`market_terminal`): Gemini installs, Set up, Add connector and sign-in.
- **Frontend:**
  - A separate Zustand store, `src/stores/market.ts`.
  - The screen lives in `src/features/market/`. A rail button switches the main area between the pane grid and the Plugins screen. The grid stays mounted but hidden, so CLI views and terminals keep running.

**Tech Stack:**

- Rust: Tauri 2 commands, tokio.
- New crates:
  - `reqwest` (default-features off, `rustls-tls`, `gzip`; the owner's decision).
  - `sha2` (for `--accept-command`).
  - `tauri-plugin-opener` (opens the OpenCode config file in the user's editor).
- Frontend: React 19 + TypeScript, Zustand, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-06-marketplace-design.md`. Mockup: `.superpowers/mockups/phase2-marketplace.html` (git-ignored):

- Screen A: Claude Discover with the detail panel.
- Screen B: the Gemini gallery with the run-in-terminal confirmation.
- Screen C: Codex Installed.

**Engineer's calls for the owner to check while reading:**

1. **The Claude consent check.** The frontend sends back the exact command text it showed. Before installing, the backend asks `details` again and refuses with `market.commandChanged` if the declared command is different now. Only then does it pass `--accept-command <sha256 of that text>`.
2. **Bad ids are refused.** An id, URL or package name that starts with `-`, is empty, or contains a control character is refused (`market.invalidId`). Ids come from catalogs and must never be read as CLI flags.
3. **Discover shows at most 200 rows,** with "Showing 200 of N, refine your search".
4. **Account status.**
   - Codex: `codex login status`.
   - Gemini and OpenCode: always "Status unknown". Their CLIs have no status command, and Nexum may not look at their credential files.
5. **New chat sessions only list Claude accounts.** Only Claude has a chat adapter today.
6. **Removing an OpenCode plugin from Nexum's list.** OpenCode Uninstall offers "Open config file" and "I removed it". The second removes Nexum's record. Nexum never checks the file itself.
7. **Skill rows are read-only.** Standalone skills read from folders show only a name, a description and "Open folder". Nexum never installs or removes skill folders itself.

## Global Constraints

- **CLAUDE.md rules 1–6:**
  - No provider APIs and no keys.
  - Never open, stat or parse a CLI credential file or keychain entry. `guard_credentials.rs` must stay green; don't add allowlist entries.
  - Account switching stays manual.
  - macOS, Windows and Linux: paths through `std::path`, `CREATE_NO_WINDOW` (the `process.rs` helpers already set it), no shell.
  - Every visible string is in `src/i18n/en.json` and `es.json`.
  - Repository text is in English.
- **Spec anti-goals:**
  - Nexum never handles plugin secrets. They go only through the CLI's configure command in the terminal.
  - Nothing installs unless the user clicked it.
  - Nexum never runs a declared command the user did not see.
  - No remote images, scripts or HTML from catalog data. Cards show initials, and every catalog string renders as plain React text (no Markdown component, no `dangerouslySetInnerHTML`).
- **Folders:** the frontend never sends a filesystem path to the backend. It sends account ids, item ids and actions only.
- **Connectors:** lists never contain env values, header values or secrets. A parser that receives them drops them, and a test proves it.
- **Timeouts** (constants in `market/runner.rs`):
  - `LIST_TIMEOUT` = 20 s (lists, details, status).
  - `CHANGE_TIMEOUT` = 60 s (uninstall, enable, disable, connector remove, marketplace remove).
  - `INSTALL_TIMEOUT` = 300 s (install, update, marketplace add and update).
  - `HTTP_TIMEOUT` = 30 s per catalog request.
- **Catalog URLs:**
  - Gemini: `https://geminicli.com/extensions.json`.
  - OpenCode: `https://registry.npmjs.org/-/v1/search?text=keywords:opencode-plugin&size=250&from=<n>`, paged until `total` or 20 pages.
  - Refreshed when older than 24 h or on refresh.
- **No test touches the network or a real CLI.** Catalog code takes an injected fetcher. CLI code is tested with the fake CLI (`src-tauri/examples/fake_cli.rs`) and fixtures.
- **Fixtures** go in `src-tauri/tests/fixtures/<client>/market/`.
  - They are recorded from Claude 2.1.330, Codex 0.174.0, Gemini 0.72.0 and OpenCode 1.19.6, using a throwaway account folder.
  - They are redacted: no emails, home paths or account ids. npm search results carry maintainer and publisher emails; replace them with `user@example.com`.
  - The two catalog fixtures are trimmed to about 20 entries each.
- **Code style:** a header comment in every file and doc comments on every item. Commits are Conventional Commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Gate before each commit:**
  - Always: `bun run lint`, `bunx tsc --noEmit`, `bun run test`.
  - For backend changes, also: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
  - Visible tasks end with a browser-pane screenshot compared with the mockup (fake backend via `window.__TAURI_INTERNALS__`).

## Review Focus

1. **Leaving and coming back to the Plugins screen while a CLI view or terminal runs:** the grid must stay mounted, so the CLI process and its scrollback survive. Test in Task 11.
2. **A provider whose CLI is not installed:**
   - Discover still shows the Gemini or OpenCode catalog, with installed state unknown and a banner reading "<CLI> not found".
   - Installed shows that banner and no crash.
   - Test in Task 9 (backend) and Task 11 (banner).
3. **Offline, or the catalog server fails:**
   - If a cache exists, the screen uses it, marked stale with the error text.
   - With no cache, it shows a clear error and Install from URL / package name still works.
   - Test in Task 4.
4. **"All accounts" when one account fails mid-way:**
   - The other accounts still run.
   - Each gets its own ✓ or ✕ with the CLI's message.
   - One Gemini terminal run that exits non-zero doesn't stop the queue.
   - Tests in Task 3 (runner) and Task 13 (terminal queue).
5. **Accounts of the other providers leaking into Claude-only flows:**
   - New-session account pickers must not offer Codex, Gemini or OpenCode accounts.
   - Usage polling and status checks must not fail for them.
   - Test in Task 2.

---

### Task 1: Accounts for every provider (backend)

**Files:**

- Modify: `src-tauri/src/adapters/discovery.rs` (add `account_env`).
- Modify: `src-tauri/src/adapters/claude.rs` (`child_env` delegates to `account_env`).
- Create: `src-tauri/src/accounts/login.rs`.
- Modify: `src-tauri/src/accounts/mod.rs`, `src-tauri/src/accounts/claude.rs`.
- Modify: `src-tauri/src/commands.rs` (`accounts_status`, `accounts_login`).
- Create: `src-tauri/tests/fixtures/codex/market/login_status_signed_in.txt`, `login_status_signed_out.txt`.
- Test: `src-tauri/tests/accounts_login.rs`.

**Interfaces:**

- Produces:
  - `discovery::account_env(client: ClientKind, cli: &Path, config_dir: Option<&Path>) -> Vec<(OsString, OsString)>`. It puts the CLI's folder first on PATH and adds `isolation_env` when `config_dir` is `Some`. Claude's `child_env` becomes a call to it.
  - `accounts::login::login_command(client, cli, account: &AccountRef) -> LaunchSpec`, with these args:
    - Claude: `["auth", "login"]`.
    - Codex: `["login"]`.
    - Gemini: `[]` (Gemini asks for auth on first start).
    - OpenCode: `["auth", "login"]`.
  - `accounts::login::auth_status(client, cli, account, extra_env) -> Result<Option<AccountStatus>, AdapterError>`:
    - Claude: as today.
    - Codex: `codex login status`, parsed by `parse_codex_status(text, exit_ok: bool) -> AccountStatus`.
    - Gemini and OpenCode: `Ok(None)`.
  - `accounts_status` now returns `Option<AccountStatus>` (`null` means unknown).

- [ ] **Step 1: Record the Codex status fixtures.** Run `codex login status` with `CODEX_HOME` set to a throwaway folder (signed out). Record it once more signed in, if the owner's default Codex login exists. Redact both files.
- [ ] **Step 2: Write the failing tests** in `src-tauri/tests/accounts_login.rs`:

```rust
#[test] fn login_args_per_client() {
    assert_eq!(args(ClientKind::Codex), vec!["login"]);
    assert_eq!(args(ClientKind::Gemini), Vec::<&str>::new());
    assert_eq!(args(ClientKind::OpenCode), vec!["auth", "login"]);
    assert_eq!(args(ClientKind::Claude), vec!["auth", "login"]);
}
#[test] fn login_env_isolates_each_client() {
    // codex → CODEX_HOME=dir; gemini → GEMINI_CLI_HOME=dir;
    // opencode → XDG_DATA_HOME=dir/data; config_dir None → none of those keys
}
#[test] fn codex_status_signed_in_fixture() { /* signed_in: true */ }
#[test] fn codex_status_signed_out_fixture() { /* signed_in: false, method None */ }
#[tokio::test] async fn gemini_and_opencode_status_is_unknown() { /* Ok(None), no process spawned: cli = nonexistent path */ }
```

- [ ] **Step 3: Run them and watch them fail.** Run: `cd src-tauri && cargo test --test accounts_login`. Expected: compile errors, because `login_command`, `parse_codex_status` and `account_env` don't exist yet.
- [ ] **Step 4: Implement the code** in `discovery.rs` and `accounts/login.rs`.
  - Move `login_command`/`auth_status` dispatch out of `accounts/claude.rs`. Claude keeps its parser.
  - Codex status runs through `process::output_within` with `LIST_TIMEOUT`-equivalent 10 s.
  - Update `commands.rs` so `accounts_status` and `accounts_login` use the client of the account.
- [ ] **Step 5: Run all the tests.** Run: `cargo test`. Expected: all pass, `guard_credentials` included.
- [ ] **Step 6: Commit.** Message: `feat(accounts): sign-in and status for Codex, Gemini and OpenCode accounts`.

### Task 2: Accounts for every provider (frontend)

**Files:**

- Modify: `src/features/accounts/AccountDialog.tsx` (provider picker, new accounts only; the `client` prop presets it).
- Modify: `src/stores/app.ts`:
  - `addAccount(client, name, color, useDefault)`.
  - `refreshAccount` maps `null` to `"unknown"`, and skips `usageLatest` for non-Claude accounts.
- Modify: `src/lib/api.ts` (`accountsStatus` returns `AccountStatus | null`).
- Modify: `src/features/accounts/AccountRing.tsx` (small client badge via `ClientBadge`).
- Modify: the new-session account choices (wherever `Composer` gets `accounts`) so they only list `client === "claude"`.
- Modify: `src/i18n/en.json`, `es.json`. `accounts.useDefaultHint` takes `{{client}}`; add `accounts.provider`.
- Test: `src/features/accounts/AccountDialog.test.tsx`, `src/stores/app.test.ts`.

**Interfaces:**

- Consumes: Task 1 `accounts_status -> AccountStatus | null`.
- Produces:
  - `useApp.getState().addAccount(client: ClientKind, name: string, color: string, useDefault: boolean): Promise<Account | null>`.
  - `<AccountDialog client?: ClientKind />`.

- [ ] **Step 1: Write the failing tests.**
  - `AccountDialog` "offers all four providers and sends the chosen one": pick Codex, submit, and `accountsAdd` is called with `"codex"`.
  - Store "refreshAccount maps a null status to unknown and does not ask usage for a gemini account".
  - Store or composer test "new-session account choices list only Claude accounts": with accounts `[claude A, codex B]`, the choices are `[A]`.
- [ ] **Step 2: Run them and watch them fail.** Run: `bun run test src/features/accounts src/stores`. Expected: FAIL on those three tests.
- [ ] **Step 3: Implement the changes** listed under Files.
- [ ] **Step 4: Run the gate.** Expected: everything passes.
- [ ] **Step 5: Take a screenshot.** Show the add-account dialog with the provider picker, and the rail with a Codex ring.
- [ ] **Step 6: Commit.** Message: `feat(accounts): add Codex, Gemini and OpenCode accounts from the rail`.

### Task 3: Market core: types, filtering, the CLI runner

**Files:**

- Modify: `src-tauri/Cargo.toml` (add `sha2`).
- Create: `src-tauri/src/market/mod.rs` (types), `market/filter.rs`, `market/runner.rs`.
- Modify: `src-tauri/src/lib.rs` (`mod market`), `src-tauri/src/api_error.rs` or wherever `ApiError` codes map (new codes below).
- Modify: `src/lib/api.ts` (`ERROR_CODES` gets the new codes), `src/i18n/*.json` (`errors.market.*`).
- Test: unit tests in `filter.rs` and `runner.rs`.

**Interfaces:**

- Produces (all `serde(rename_all = "camelCase")`):

```rust
pub enum Section { All, Plugins, Skills, Connectors }
pub enum View { Discover, Installed }
pub struct Kinds { pub plugin: bool, pub skill: bool, pub connector: bool }
pub enum Popularity { Stars(u64), WeeklyDownloads(u64) }       // serde tag "kind", content "value"
pub enum Verb { Install, Uninstall, Enable, Disable, Update, Setup, Remove, OpenFolder }
pub struct Item {
    pub id: String, pub name: String, pub description: String, pub kinds: Kinds,
    pub source: String, pub version: Option<String>, pub author: Option<String>,
    pub hooks: bool, pub setup: bool, pub popularity: Option<Popularity>,
    pub updated: Option<String>, pub url: Option<String>,
    pub installed: bool, pub enabled: Option<bool>, pub verbs: Vec<Verb>,
}
pub struct Marketplace { pub name: String, pub source: String, pub updated: Option<String> }
pub enum Action {                                               // serde tag "kind"
    Install { id: String, accept: Option<String> }, Uninstall { id: String },
    Enable { id: String }, Disable { id: String }, Update { id: String },
    MarketplaceAdd { source: String }, MarketplaceRemove { name: String },
    MarketplaceUpdate { name: String }, ConnectorRemove { name: String },
}
pub struct RunResult { pub account_id: Uuid, pub ok: bool, pub message: String }
pub enum MarketError { InvalidId(String), Unsupported, CommandChanged, MixedProviders,
                       Catalog(String), Cli(String), Adapter(AdapterError) }
```

- Error codes: `market.invalidId`, `market.unsupported`, `market.commandChanged`, `market.mixedProviders`, `market.catalogFailed`, `market.cliFailed`.
- `filter::apply(items: Vec<Item>, section: Section, search: &str, limit: usize) -> (Vec<Item>, usize /*total*/)`.
  - Case-insensitive substring match on name, description, author and id.
  - `All` keeps everything; the other sections keep items whose `kinds` flag is set.
- `runner::validate_id(s: &str) -> Result<(), MarketError>`: refuses an empty string, a leading `-`, or any char where `char::is_control`.
- `runner::run_cli(client, cli: &Path, account: &AccountRef, args: &[OsString], timeout: Duration, extra_env: &[(OsString, OsString)]) -> Result<String /*stdout*/, MarketError>`.
  - On a non-zero exit it returns `MarketError::Cli(stderr or stdout trimmed, CRLF normalized)`.
- `runner::for_each<F, Fut>(accounts: &[Account], f: F) -> Vec<RunResult>` runs one account at a time, in order, and never stops early.
- `runner::accept_hash(command: &str) -> String`: lowercase hex SHA-256.

- [ ] **Step 1: Write the failing tests.**
  - `filter_sections_and_search`: 3 items (plugin; skill+connector; connector).
    - `Skills` returns 1.
    - `Connectors` returns 2.
    - Search `"GIT"` matches the description `"git helpers"`.
    - The limit of 1 gives total 2 with len 1.
  - `validate_id_refuses_flags_and_control_chars`: `"-rf"`, `""`, `"a\nb"` are errors; `"code-review@claude-plugins-official"` and `"https://github.com/x/y"` are ok.
  - `accept_hash_is_sha256_hex`: `accept_hash("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"`.
  - `run_cli_reports_stderr_on_failure`: fake CLI with `FAKE_CLI_EXIT=1`, stderr `"boom\r\n"` gives `Cli("boom")`. Check `fake_cli.rs` for its env knobs and add an exit-code knob if it has none.
  - `for_each_keeps_going_after_a_failure`: 3 accounts, the second fails. Results come back in order, with oks `[true, false, true]` and the second's message kept.
- [ ] **Step 2: Run them and watch them fail.** Run: `cargo test market::`. Expected: compile errors.
- [ ] **Step 3: Implement** `market/mod.rs`, `filter.rs` and `runner.rs`.
  - `run_cli` builds the command from `discovery::account_env` and calls `process::output_within(cmd, None, timeout)`.
  - It maps `RunError::Timeout` to `Cli("timed out")`.
- [ ] **Step 4: Run the tests.** Run: `cargo test`. Expected: everything passes.
- [ ] **Step 5: Commit.** Message: `feat(market): item types, search and the per-account CLI runner`.

### Task 4: Public catalogs (Gemini gallery, npm search) with a daily cache

**Files:**

- Modify: `src-tauri/Cargo.toml`: `reqwest = { version = "<latest>", default-features = false, features = ["rustls-tls", "gzip"] }`.
- Create: `src-tauri/src/market/catalog.rs`.
- Create: `src-tauri/tests/fixtures/gemini/market/extensions.json` (about 20 entries, including one with `hasHooks`, one with `hasMCP`, and one with `hasSkills`).
- Create: `src-tauri/tests/fixtures/opencode/market/npm_search_page1.json` and `npm_search_page2.json` (redacted emails, `total` set to the sum of both pages).
- Test: unit tests in `catalog.rs`.

**Interfaces:**

- Consumes: Task 3 `Item`, `Kinds`, `Popularity`, `MarketError::Catalog`.
- Produces:
  - `pub enum CatalogId { Gemini, Npm }`.
  - `pub struct CatalogInfo { pub source: String, pub fetched_at: Option<DateTime<Utc>>, pub stale: bool, pub error: Option<String> }`.
  - `#[async_trait] pub trait Fetcher: Send + Sync { async fn get(&self, url: &str) -> Result<Vec<u8>, String>; }`, implemented by `HttpFetcher` with reqwest, `HTTP_TIMEOUT` and the user agent `Nexum/<version>`.
  - `pub async fn load(id: CatalogId, cache_dir: &Path, fetcher: &dyn Fetcher, force: bool, now: DateTime<Utc>) -> Result<(Vec<Item>, CatalogInfo), MarketError>`.
    - The cache file is `<cache_dir>/catalogs/<gemini|npm>.json`, holding `{fetchedAt, items}`.
  - `parse_gemini(bytes) -> Result<Vec<Item>, String>`:
    - id = `url`, name = `extensionName`, description = `extensionDescription` (else `repoDescription`).
    - `kinds.plugin = true`, `kinds.skill = hasSkills`, `kinds.connector = hasMCP`, `hooks = hasHooks`.
    - `Popularity::Stars(stars)`, sorted by `rank`.
  - `parse_npm(pages) -> Result<Vec<Item>, String>`:
    - id = package name, `kinds.plugin = true`, `Popularity::WeeklyDownloads` (from `downloads.weekly` when present).
    - Sorted by downloads, highest first.
- Verbs: catalog items carry `[Install]`. Task 9 merges installed state.

- [ ] **Step 1: Record the two catalog fixtures.** Use `curl`, then trim with `jq` and redact.
- [ ] **Step 2: Write the failing tests** (a fake `Fetcher` counts calls and can be set to fail):
  - `gemini_fixture_parses_flags_and_stars`: the hooks entry has `hooks == true`; the MCP entry has `kinds.connector`; the first item has the lowest `rank`.
  - `npm_pages_are_joined_and_sorted_by_downloads`.
  - `fresh_cache_is_used_without_fetching`: with a cache 1 h old, `calls == 0`.
  - `old_cache_is_refetched`: with a cache 25 h old, `calls == 1`.
  - `force_refetches`.
  - `failed_fetch_falls_back_to_stale_cache`: the result is `stale == true`, the `error` text is set and the cached items come back.
  - `failed_fetch_without_cache_is_catalog_error`.
  - `npm_paging_stops_at_twenty_pages` (fake total 100000).
- [ ] **Step 3: Run them and watch them fail.** Run: `cargo test market::catalog`. Expected: compile errors.
- [ ] **Step 4: Implement** `catalog.rs`.
  - Write the cache to a temp file, then rename it.
  - A cache that fails to parse counts as missing.
- [ ] **Step 5: Run the tests.** Run: `cargo test`. Expected: everything passes, with no network access.
- [ ] **Step 6: Commit.** Message: `feat(market): fetch and cache the Gemini and npm plugin catalogs`.

### Task 5: Claude Code marketplace

**Files:**

- Create: `src-tauri/src/market/claude.rs`.
- Create: `src-tauri/tests/fixtures/claude/market/{available.json, installed.json, marketplaces.json, details_with_command.json, details_plain.json, mcp_list.txt or .json}`.
- Test: unit tests in `claude.rs`, plus `src-tauri/tests/market_claude.rs` using the fake CLI.

**Interfaces:**

- Consumes: Task 3 types, `runner::{run_cli, validate_id, accept_hash}`.
- Produces:
  - `parse_available(json) -> Result<Vec<Item>, MarketError>` and `parse_installed(json) -> Result<Vec<Item>, MarketError>`.
    - id = `name@marketplace` as the CLI reports it.
    - `hooks`, `setup` and `kinds` come from the JSON (skills, MCP, commands and so on).
    - `enabled` is set for installed items.
  - `parse_marketplaces(json) -> Result<Vec<Marketplace>, MarketError>`.
  - `parse_declared_command(details_json) -> Option<String>`.
  - `parse_connectors(text_or_json) -> Vec<Item>`:
    - id = server name, `kinds.connector`.
    - description = `"<transport> · <command or URL>"`.
    - `verbs = [Remove]`.
    - Env and header values are never copied.
  - `action_args(action: &Action) -> Result<Vec<OsString>, MarketError>`:
    - Install: `plugin install <id>`, plus `--accept-command <hash>` when `accept` is `Some`.
    - Then `plugin uninstall`, `enable`, `disable` and `update`.
    - Then `plugin marketplace add`, `remove` and `update`.
    - ConnectorRemove: `mcp remove <name>`.
    - Every id goes through `validate_id` first.
  - `setup_args(id) -> Vec<OsString>`: `plugin configure <id>`, or whatever the recorded `--help` shows.
- The exact flag spellings come from the recorded `claude plugin --help` output. If they differ, ledger a ruling.

- [ ] **Step 1: Record the fixtures** with a throwaway `CLAUDE_CONFIG_DIR`. Add the official marketplace, install one small plugin, and add one MCP server with a dummy env var `TOKEN=dummy`. Run each list command with `--json`. Redact the files.
- [ ] **Step 2: Write the failing tests.**
  - `available_fixture_parses`: count, one known id, `hooks` and `kinds` flags match the JSON.
  - `installed_fixture_marks_enabled`.
  - `marketplaces_fixture_parses`.
  - `declared_command_found_only_when_present`: the two details fixtures give `Some` and `None`.
  - `connectors_never_contain_env_values`: the serialized output of `parse_connectors` doesn't contain `"dummy"`.
  - `install_with_accept_passes_hash`: args end with `["--accept-command", accept_hash(cmd)]`.
  - `ids_that_look_like_flags_are_refused`: `Uninstall{id:"--all"}` gives `InvalidId`.
  - `market_claude.rs::install_refused_when_declared_command_changed`: the fake CLI serves details with command B, the frontend sent A, and the result is `CommandChanged` with no install call logged.
- [ ] **Step 3: Run them and watch them fail.** Run: `cargo test market::claude && cargo test --test market_claude`. Expected: compile errors.
- [ ] **Step 4: Implement** `claude.rs`. Add `pub async fn install_checked(cli, account, id, accept: Option<String>) -> Result<(), MarketError>`, which re-reads details and compares before installing.
- [ ] **Step 5: Run the tests.** Run: `cargo test`. Expected: everything passes.
- [ ] **Step 6: Commit.** Message: `feat(market): Claude Code plugins, marketplaces and connectors`.

### Task 6: Codex marketplace

**Files:**

- Create: `src-tauri/src/market/codex.rs`.
- Create: `src-tauri/tests/fixtures/codex/market/{available.json, installed.json, marketplaces.txt|json, mcp_list.txt|json}`.
- Test: unit tests in `codex.rs`.

**Interfaces:**

- Consumes: Task 3 types and runner.
- Produces the same five functions as Task 5 (`parse_available`, `parse_installed`, `parse_marketplaces`, `parse_connectors`, `action_args`), with Codex verbs:
  - `plugin add` / `plugin remove`.
  - `plugin marketplace add` / `remove` / `upgrade`.
  - `mcp remove`.
  - Enable and Disable return `Unsupported` unless the recorded `--help` shows them.
  - `install_flow() -> InstallFlow` (see Task 9). Check whether `codex plugin add` asks anything with stdin closed:
    - If it prompts: `Terminal`.
    - If it reports a command to accept: `ConfirmCommand`.
    - Otherwise: `Direct`.
    - Ledger which one the recording showed.

- [ ] **Step 1: Record the fixtures** with a throwaway `CODEX_HOME`. Text output gets a text parser.
- [ ] **Step 2: Write the failing tests.**
  - `available_fixture_parses`.
  - `installed_fixture_parses`.
  - `marketplaces_fixture_parses`.
  - `connectors_never_contain_env_values`.
  - `add_and_remove_args`.
  - `enable_unsupported_unless_cli_has_it`.
  - `ids_that_look_like_flags_are_refused`.
- [ ] **Step 3: Run them and watch them fail.** Run: `cargo test market::codex`. Expected: compile errors.
- [ ] **Step 4: Implement** `codex.rs`.
- [ ] **Step 5: Run the tests.** Run: `cargo test`. Expected: everything passes.
- [ ] **Step 6: Commit.** Message: `feat(market): Codex plugins, marketplaces and connectors`.

### Task 7: Gemini extensions

**Files:**

- Create: `src-tauri/src/market/gemini.rs`.
- Create: `src-tauri/tests/fixtures/gemini/market/{list.json, mcp_list.txt|json}`.
- Test: unit tests in `gemini.rs`.

**Interfaces:**

- Consumes: Task 3 types and runner; Task 4 `parse_gemini` items (Discover).
- Produces:
  - `parse_installed(json) -> Result<Vec<Item>, MarketError>`, from `gemini extensions list -o json`. Its id must match the gallery `url` so Discover can mark installed rows. If the CLI reports a source URL, normalize both sides: no trailing `.git` or `/`, lowercase host.
  - `parse_connectors`.
  - `action_args`:
    - `extensions uninstall`, `enable`, `disable` and `update` take the extension **name**.
    - `mcp remove`.
    - Install returns `Unsupported` here, because it goes through the terminal.
  - `install_terminal_args(url) -> Vec<OsString>`: `extensions install <url>`.
  - `setup_args(name)`: `extensions config <name>`, or as the recorded `--help` shows.
  - `normalize_source(s: &str) -> String`.

- [ ] **Step 1: Record the fixtures** with a throwaway `GEMINI_CLI_HOME`. Install one gallery extension in the built-in terminal, then run `gemini extensions list -o json` and `gemini mcp list`. Redact the files.
- [ ] **Step 2: Write the failing tests.**
  - `installed_fixture_parses_and_ids_match_gallery`: the installed id equals `normalize_source` of the matching gallery entry from the Task 4 fixture.
  - `normalize_source_strips_git_suffix_and_slash`.
  - `connectors_never_contain_env_values`.
  - `install_goes_to_terminal`.
  - `ids_that_look_like_flags_are_refused`.
- [ ] **Step 3: Run them and watch them fail.** Run: `cargo test market::gemini`. Expected: compile errors.
- [ ] **Step 4: Implement** `gemini.rs`.
- [ ] **Step 5: Run the tests.** Run: `cargo test`. Expected: everything passes.
- [ ] **Step 6: Commit.** Message: `feat(market): Gemini extensions and connectors`.

### Task 8: OpenCode plugins and Nexum's install records

**Files:**

- Create: `src-tauri/src/market/opencode.rs`.
- Modify: `src-tauri/src/storage/migrations.rs`. The new migration:

```sql
CREATE TABLE market_installs (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  package TEXT NOT NULL, installed_at TEXT NOT NULL,
  PRIMARY KEY (account_id, package));
```

- Create: `src-tauri/tests/fixtures/opencode/market/mcp_list.txt|json`.
- Test: unit tests in `opencode.rs`, plus the existing storage migration tests.

**Interfaces:**

- Consumes: Task 3 types and runner; Task 4 `parse_npm` items.
- Produces:
  - `record_install(db, account_id, package)`, `forget(db, account_id, package)` and `recorded(db, account_id) -> Vec<String>`.
  - `installed_items(db, account_id) -> Vec<Item>`, with `verbs = [Uninstall]`.
  - `install_args(package, global: bool)`: `plugin <package>`, plus `-g` when the account is the default login. Ledger the scope rule.
  - `config_file(account: &AccountRef, home: &Path) -> PathBuf`:
    - `<config_dir>/config/opencode/opencode.json`, else `<home>/.config/opencode/opencode.json`.
    - It only builds the path. It never opens or stats the file.
  - `parse_connectors`.
  - `action_args`: Install, plus ConnectorRemove → `mcp remove <name>` if the CLI has it. Everything else is `Unsupported`.

- [ ] **Step 1: Write the failing tests.**
  - `records_are_per_account_and_deleted_with_the_account`.
  - `forget_removes_one_record`.
  - `config_file_path_for_isolated_and_default_accounts` (uses `std::path` joins).
  - `connectors_never_contain_env_values`.
  - `ids_that_look_like_flags_are_refused`.
- [ ] **Step 2: Run them and watch them fail.** Run: `cargo test market::opencode storage::`. Expected: compile errors.
- [ ] **Step 3: Implement** `opencode.rs` and the migration.
- [ ] **Step 4: Run the tests.** Run: `cargo test`. Expected: everything passes, the migration tests at `LATEST` included.
- [ ] **Step 5: Commit.** Message: `feat(market): OpenCode npm plugins with Nexum-recorded installs`.

### Task 9: Skills, the provider dispatch and the Tauri commands

**Files:**

- Create: `src-tauri/src/market/skills.rs`, `src-tauri/src/market/service.rs`.
- Create: `src-tauri/src/commands/market.rs`, or a `// --- market ---` section in `commands.rs`. Prefer a new file `src-tauri/src/market_commands.rs`, because `commands.rs` is already 784 lines.
- Modify: `src-tauri/src/lib.rs` (register the commands, `MarketState` with the installed-list cache, `tauri-plugin-opener`).
- Modify: `src-tauri/Cargo.toml` (`tauri-plugin-opener`), `src-tauri/capabilities/*.json` (the opener permission, scoped to backend use only; the frontend gets no opener permission).
- Modify: `src/lib/api.ts` (wrappers and types mirrored from Task 3).
- Test: unit tests in `skills.rs` and `service.rs`, plus `src-tauri/tests/market_service.rs`.

**Interfaces:**

- Consumes: Tasks 3–8.
- Produces:
  - `skills::list(client, account: &AccountRef, home: &Path) -> Vec<Item>`. For each skills folder, it reads only `*/SKILL.md` (at most 64 KB) and takes the frontmatter `name` and `description`. `kinds.skill`, `verbs = [OpenFolder]`. The folders are:
    - Claude: `<config or ~/.claude>/skills`.
    - Codex: `<CODEX_HOME or ~/.codex>/skills`.
    - Gemini: `<GEMINI_CLI_HOME or ~>/.gemini/skills` and `.gemini/extensions/*/skills`.
    - OpenCode: `<XDG config or ~/.config>/opencode/skills`.
    - Confirm each folder against the CLI's docs or `--help` for the pinned version, and ledger any change.
  - `pub enum InstallFlow { Direct, ConfirmCommand, Terminal, Warn }`, decided per provider:
    - Claude: `ConfirmCommand` when details declare a command, otherwise `Direct`.
    - Codex: Task 6.
    - Gemini: `Terminal`.
    - OpenCode: `Warn`.
  - `pub struct Details { pub item: Item, pub declared_command: Option<String>, pub install_flow: InstallFlow }`.
  - `pub enum TerminalAction { Install { id: String }, Setup { id: String }, AddConnector }` (serde tag `"kind"`).
  - `pub struct ItemsPage { pub items: Vec<Item>, pub total: usize, pub catalog: Option<CatalogInfo>, pub cli_missing: bool }`.
  - The commands (`client` comes from the account; `accountIds` must all share one client, else `market.mixedProviders`):
    - `market_items(account_id, view, section, search, refresh: bool) -> ItemsPage`.
      - Discover is catalog/available items with `installed` merged in from the account's installed list. That list is cached in `MarketState` for 30 s and cleared after any run.
      - Installed is the installed items, plus `skills::list`, plus connectors.
      - Then `filter::apply` with a limit of 200.
    - `market_details(account_id, id) -> Details`.
    - `market_marketplaces(account_id) -> Vec<Marketplace>`. Gemini and OpenCode return `Unsupported`.
    - `market_run(account_ids: Vec<Uuid>, action: Action) -> Vec<RunResult>`. It uses `runner::for_each`, records OpenCode installs on success, and runs Claude installs through `install_checked`.
    - `market_terminal(account_id, action: TerminalAction, cols, rows, on_output) -> String`. It reuses `open_pty`.
      - `AddConnector` opens `default_shell()` with `account_env`, then writes `"<cli name> mcp add "` to the PTY (no newline).
      - The others run the CLI directly with Task 5/7 args.
    - `market_open_folder(account_id, id)` and `market_open_opencode_config(account_id)`. The paths are built in the backend and opened with the opener plugin.
    - `market_forget(account_id, package)`.

- [ ] **Step 1: Write the failing tests.**
  - `skills_frontmatter_name_and_description`: temp dir with `skills/a/SKILL.md`; a file without frontmatter falls back to the folder name; a 1 MB file is skipped.
  - `missing_cli_still_returns_catalog`: Gemini Discover with no CLI on PATH gives catalog items, `cli_missing == true` and every `installed == false`.
  - `discover_marks_installed_items`: the fake CLI serves the installed fixture, so the matching row has `installed == true` and `verbs` contains Uninstall instead of Install.
  - `run_refuses_mixed_providers`.
  - `run_invalidates_installed_cache`.
  - `install_flow_per_provider`.
- [ ] **Step 2: Run them and watch them fail.** Run: `cargo test market:: && cargo test --test market_service`. Expected: compile errors.
- [ ] **Step 3: Implement** `skills.rs`, `service.rs`, the commands and the `api.ts` wrappers (`marketItems`, `marketDetails`, `marketMarketplaces`, `marketRun`, `marketTerminal`, `marketOpenFolder`, `marketOpenOpencodeConfig`, `marketForget`).
- [ ] **Step 4: Run the gate.** Expected: everything passes, `guard_credentials` included.
- [ ] **Step 5: Commit.** Message: `feat(market): marketplace commands for all four providers`.

### Task 10: The market store

**Files:**

- Create: `src/stores/market.ts`, `src/stores/market.test.ts`.
- Modify: `src/stores/app.ts` (`screen: "work" | "plugins"`, `setScreen`).

**Interfaces:**

- Consumes: the Task 9 `api.ts` wrappers.
- Produces `useMarket` with:
  - State:
    - `client: ClientKind`.
    - `accountByClient: Partial<Record<ClientKind, string>>`.
    - `allAccounts: boolean`.
    - `section: Section` and `view: View`.
    - `search: string`.
    - `page: ItemsPage | null`.
    - `marketplaces: Marketplace[] | null`, plus `showMarketplaces: boolean`.
    - `selected: Details | null`.
    - `results: RunResult[] | null`.
    - `busy: boolean`.
    - `error: ApiError | null`.
  - Actions:
    - `setClient`, `setAccount`, `setAllAccounts`, `setSection`, `setView`, `setSearch`.
    - `load(refresh?: boolean)`. Stale responses are dropped with a request counter, so a slow load never overwrites a newer search.
    - `select(id)`.
    - `run(action): Promise<RunResult[]>`. It targets every account of `client` when `allAccounts` is set, otherwise the chosen one, then reloads.
    - `recordResults(results)`, for the terminal queue.
  - `targetAccounts(state, accounts): Account[]`, exported for tests.

- [ ] **Step 1: Write the failing tests.**
  - `setClient picks that provider's first account`.
  - `run with allAccounts targets every account of the provider only`: accounts claude×2 and codex×1 give `marketRun` called with the two Claude ids.
  - `a slow load does not overwrite a newer search`.
  - `run reloads the page and keeps results`.
  - `screen switch` in app store: `setScreen("plugins")`.
- [ ] **Step 2: Run them and watch them fail.** Run: `bun run test src/stores/market`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the store.
- [ ] **Step 4: Run the gate.** Expected: everything passes.
- [ ] **Step 5: Commit.** Message: `feat(market): market store`.

### Task 11: Plugins screen: rail button, provider tabs, sections, cards

**Files:**

- Create: `src/features/market/PluginsScreen.tsx`, `ProviderTabs.tsx`, `AccountPicker.tsx`, `SectionNav.tsx`, `ItemCard.tsx`, `ItemGrid.tsx`.
- Modify: `src/App.tsx`. Render `PaneGrid` always, wrapped in a div with `hidden` when `screen === "plugins"`; render `PluginsScreen` when it is.
- Modify: `src/features/shell/Shell.tsx` (hide `RightPanel` on the plugins screen).
- Modify: `src/features/accounts/Rail.tsx` (a plugins button above settings, `aria-pressed`).
- Modify: `src/components/icons.tsx` (a puzzle icon), `src/i18n/*.json` (`market.*`).
- Test: `src/features/market/PluginsScreen.test.tsx`, `src/App.test.tsx` (or the existing shell test).

**Interfaces:**

- Consumes: Task 10 `useMarket`, `useApp.screen`.
- Produces: `<ItemCard item onOpen />`, used by Task 12 and 13.

**Layout:** follow mockup screen A.

- Header: "Plugins", the provider tabs, and the account picker "Installing into: <account> ▾" with the "All <provider> accounts" checkbox.
- Left column: the sections All · Plugins · Skills · Connectors, plus Marketplaces for Claude and Codex.
- Top bar: the Discover/Installed switch and search (debounced 200 ms). It also shows the catalog source line "geminicli.com · updated 3 h ago ⟳", marked stale when `catalog.stale`.
- Cards:
  - Initials avatar, name, author, plain-text description (clamped to 2 lines), stars or weekly downloads, and an "Installed" pill.
  - A hooks flag (amber), shown when `item.hooks`.
- Footer line "Showing 200 of N, refine your search" when `total > items.length`.
- Banners: "<CLI> not found" when `cli_missing`; when there are no accounts for the provider, "Add a <provider> account" opens `AccountDialog client=…`.

- [ ] **Step 1: Write the failing tests.**
  - `rail button opens the plugins screen and back`.
  - `the pane grid stays mounted while the plugins screen shows`: the PaneGrid test id is still in the DOM, with the `hidden` class.
  - `cards render description as text`: an item with description `"<img src=x onerror=alert(1)>"` has no `img` element, and the text is visible.
  - `hooks flag shown only for items with hooks`.
  - `no accounts shows the add-account banner`.
  - `cli missing shows the banner`.
  - `showing N of total line`.
- [ ] **Step 2: Run them and watch them fail.** Run: `bun run test src/features/market src/App`. Expected: FAIL.
- [ ] **Step 3: Implement** the components.
- [ ] **Step 4: Run the gate.** Expected: everything passes.
- [ ] **Step 5: Take screenshots.** Show Claude Discover and the Gemini gallery with fake data, and compare them with mockup screens A and B.
- [ ] **Step 6: Commit.** Message: `feat(market): plugins screen with provider tabs, sections and catalog cards`.

### Task 12: Detail panel, install consent and per-account results

**Files:**

- Create: `src/features/market/DetailPanel.tsx`, `ConsentDialog.tsx`, `ResultsBar.tsx`.
- Modify: `src/features/market/PluginsScreen.tsx`, `src/i18n/*.json`.
- Test: `src/features/market/DetailPanel.test.tsx`.

**Interfaces:**

- Consumes: Task 10 `select`, `run`, `results`; Task 9 `Details.install_flow`; `useApp.sessions` for the restart note.

**Behavior:** follow mockup screen A's right panel.

- The panel shows the name, source, version, author, description and flags. It has one button per `verbs` entry: Install, Uninstall, Enable/Disable, Update, Set up, Open folder.
- The target line reads "Into: Work" or "Into: All Claude accounts (3)".
- Install follows `install_flow`:
  - `Direct`: runs at once.
  - `ConfirmCommand`: `ConsentDialog` shows the command in mono with a "This command runs on your computer" note. Confirm runs `Install{id, accept: command}`.
  - `Warn`: the npm warning text, then Confirm runs Install.
  - `Terminal`: handed to Task 13.
- Set up calls `marketTerminal(Setup)` in the terminal dialog from Task 13.
- `ResultsBar` shows "✓ Work, Personal · ✕ Client: <message>".
- The restart note appears for each ok account that has a running, idle or CLI-view session: "Sessions using Work load this after a restart."
- When `run` returns `market.commandChanged`, the screen explains that the plugin changed and to review it again, then reloads details.

- [ ] **Step 1: Write the failing tests.**
  - `confirm-command install sends the shown command`: details declare `"npm run setup"`, Confirm is clicked, and `marketRun` gets `{kind:"install", accept:"npm run setup"}`.
  - `cancel in consent runs nothing`.
  - `warn flow shows the npm warning before installing`.
  - `results bar lists each account`.
  - `restart note only for accounts with live sessions`.
  - `command changed error shows the review message`.
- [ ] **Step 2: Run them and watch them fail.** Run: `bun run test src/features/market/DetailPanel`. Expected: FAIL.
- [ ] **Step 3: Implement** the components.
- [ ] **Step 4: Run the gate.** Expected: everything passes.
- [ ] **Step 5: Take a screenshot.** Show the detail panel with a consent dialog and a results bar (compare with screen A).
- [ ] **Step 6: Commit.** Message: `feat(market): detail panel, install consent and per-account results`.

### Task 13: Terminal runs, connectors, marketplaces, OpenCode uninstall, docs

**Files:**

- Create: `src/features/market/TerminalQueueDialog.tsx`, `MarketplacesView.tsx`, `ConnectorActions.tsx`, `OpenCodeUninstallDialog.tsx`, `InstallFromSource.tsx` (Gemini URL / npm package name field).
- Modify: `src/features/market/PluginsScreen.tsx`, `src/i18n/*.json`.
- Modify: `docs/DESIGN.md` (§9 phase 2 status), `README.md`, `README.es.md` (feature line).
- Test: `src/features/market/TerminalQueueDialog.test.tsx`, `MarketplacesView.test.tsx`, `OpenCodeUninstallDialog.test.tsx`.

**Interfaces:**

- Consumes: Task 9 `marketTerminal`, `marketMarketplaces`, `marketForget`, `marketOpenOpencodeConfig`; Task 10 `recordResults`.
- Produces: `<TerminalQueueDialog accounts action onDone(results) />`.
  - It runs one `marketTerminal` per account, in order, using the `Terminal` component.
  - When a run's PTY sends `Exit{code}`, the dialog records `ok = code === 0` and shows "Next: <account>".
  - Closing the dialog early records the rest as not run.

**Behavior:**

- **Gemini Install** (mockup screen B) confirms "This runs `gemini extensions install <url>` in the terminal, where Gemini asks its own questions", then opens the queue.
- **Install from URL / package name** sits above the Gemini and OpenCode grids. It validates on the client with the same rule as `validate_id` (the backend validates again).
- **Connectors:**
  - Installed rows have Remove (`ConnectorRemove`).
  - "Add connector" opens `marketTerminal(AddConnector)` in a single-run dialog with the hint "Finish the command in the terminal; keys and secrets stay in the CLI".
- **Marketplaces (Claude, Codex):** a list with Update and Remove, plus an Add field (`MarketplaceAdd`), all through `run`.
- **OpenCode Uninstall** shows the package name, "Open config file" and "I removed it" (`marketForget`).

- [ ] **Step 1: Write the failing tests.**
  - `queue runs accounts one after another and records exit codes`: the fake terminal exits 0 then 1, giving results `[ok, failed]`, and the second run starts only after the first exit.
  - `closing the queue early records the rest as not run`.
  - `add connector opens the terminal and runs nothing itself`: `marketRun` is not called.
  - `marketplace add sends the source`.
  - `opencode uninstall forgets only after confirmation`.
  - `install from source refuses a leading dash`.
- [ ] **Step 2: Run them and watch them fail.** Run: `bun run test src/features/market`. Expected: FAIL.
- [ ] **Step 3: Implement** the components and the doc updates.
- [ ] **Step 4: Run the gate.** Expected: everything passes, and CI is green on all three OSes after the push.
- [ ] **Step 5: Take screenshots.** Show the Gemini terminal queue (screen B) and Codex Installed with connectors (screen C).
- [ ] **Step 6: Commit.** Message: `feat(market): terminal installs, connectors, marketplaces and OpenCode uninstall`. A second commit: `docs: phase 2 plugin marketplace`.
