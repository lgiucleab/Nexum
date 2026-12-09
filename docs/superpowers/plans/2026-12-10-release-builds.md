# Release Builds and In-App Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `v*` tag builds every installer and update file into a draft GitHub release. Installed copies find, download and install updates after the user clicks "Restart to update".

**Architecture:** Tauri's updater and process plugins read `latest.json` from GitHub's latest release. A small `src/features/updates/` module holds the found update in its own Zustand store, shows a banner under the error bar, and adds a settings menu item. The release workflow checks that the tag matches the version, creates the update files with the owner's update key, and passes the macOS signing secrets only when they exist.

**Tech Stack:** Tauri 2 (`tauri-plugin-updater`, `tauri-plugin-process`), React + Zustand, Vitest, GitHub Actions (`tauri-apps/tauri-action@v0`), bun.

**Spec:** `docs/superpowers/specs/2026-12-10-release-builds-design.md`

## Global Constraints

- Every UI string goes in `src/i18n/en.json` and `src/i18n/es.json`; no literals in JSX (ESLint enforces it).
- A header comment in every file, and TSDoc or `///` on every function and component.
- Never commit, print or log the update private key or any signing secret. Claude never runs `tauri signer generate`.
- Base config keeps `bundle.createUpdaterArtifacts` off; only `release.yml` turns it on.
- Updater endpoint: `https://github.com/lgiucleab/Nexum/releases/latest/download/latest.json`.
- Releases: `releaseDraft: true`, `prerelease: false`.
- Startup check runs 10 s after launch and fails silently; a menu check reports errors in the error bar.
- Conventional Commits; small commits; no attribution lines.

## Review Focus

1. Clicking "Restart to update" while a session is running: the user must be asked first, because the restart stops it (Task 3 test `asks before restarting over a running session`).
2. The updater says it can't update this install type (Linux `.deb`): show "Download", not a broken restart button (Task 3 test `an install that can't update itself gets a download link`).
3. Offline at startup: no error bar (Task 3 test `a failed startup check stays silent`).
4. A tag like `v0.2.0` with the config still at `0.1.0`: the release must stop before building (Task 1 tests).
5. "Later" followed by a menu check in the same run: the banner comes back, because the user asked (Task 3 test `a manual check shows a dismissed update again`).

---

### Task 1: Tag and version check

**Files:**

- Create: `scripts/check-version.ts`, `scripts/check-version.test.ts`

**Interfaces:**

- Produces: `export function versionMismatch(tag: string, version: string): string | null`, which returns an English error message on a mismatch and `null` when they match. Running it as a CLI (`bun scripts/check-version.ts <tag>`) reads `src-tauri/tauri.conf.json`, prints the message and exits 1 on a mismatch.

- [ ] **Step 1: Write the failing tests**
  - `versionMismatch("v0.2.0", "0.2.0")` is `null`.
  - `versionMismatch("v0.2.0", "0.1.0")` contains both `0.2.0` and `0.1.0`.
  - `versionMismatch("0.2.0", "0.2.0")` is not `null` (the tag must start with `v`).
- [ ] **Step 2:** Run `bunx vitest run scripts/check-version.test.ts`. Expected: FAIL (module missing). Add `scripts/**/*.test.ts` to the Vitest include if it isn't there yet.
- [ ] **Step 3:** Implement. Guard the CLI part with `if (import.meta.main)`.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5:** Commit `build: check that a release tag matches the app version`.

### Task 2: Updater and process plugins

**Files:**

- Modify: `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs` (plugin registration), `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `package.json`

**Interfaces:**

- Produces: JS imports `check` from `@tauri-apps/plugin-updater` and `relaunch` from `@tauri-apps/plugin-process`, usable by Task 3.

- [ ] **Step 1:** Run `bun add @tauri-apps/plugin-updater @tauri-apps/plugin-process`. In `Cargo.toml` add `tauri-plugin-updater = "2"` and `tauri-plugin-process = "2"`, both behind `[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]`, the way the Tauri docs show.
- [ ] **Step 2:** In `lib.rs`, register `.plugin(tauri_plugin_updater::Builder::new().build())` and `.plugin(tauri_plugin_process::init())`.
- [ ] **Step 3:** Capabilities: add `"updater:default"` and `"process:allow-restart"`.
- [ ] **Step 4:** In `tauri.conf.json`, add `plugins.updater = { "pubkey": "<owner's public key>", "endpoints": [<endpoint>] }`. Ask the owner for the public key here. Until it arrives, use an empty string marked with a `shortcut:` note in `docs/RELEASING.md`; checks then fail, which is silent at startup.
- [ ] **Step 5:** Verify:
  - `cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test` passes.
  - `bun run tauri build --debug --bundles app` succeeds without any signing key.
- [ ] **Step 6:** Commit `build: add the Tauri updater and process plugins`.

### Task 3: Update banner and menu item

**Files:**

- Create: `src/features/updates/store.ts`, `src/features/updates/UpdateBanner.tsx`, `src/features/updates/UpdateBanner.test.tsx`
- Modify: `src/features/shell/Shell.tsx` (render `<UpdateBanner />` after `<ErrorBar />`, and start the 10 s startup check), `src/features/accounts/Rail.tsx` (menu item), `src/i18n/en.json`, `src/i18n/es.json`

**Interfaces:**

- Consumes: Task 2's `check`, `relaunch`.
- Produces:
  - `useUpdates` Zustand store, state `{ update: Update | null; phase: "idle" | "found" | "downloading" | "upToDate" | "manualOnly"; progress: number | null; hidden: boolean }`.
  - Actions:
    - `checkNow(manual: boolean): Promise<void>`. A failure is silent when `!manual`, and goes to `useApp.setState({ error })` with code `update.failed` when `manual`.
    - `install(): Promise<void>`: `downloadAndInstall` with progress, then `relaunch()`.
    - `later(): void`: sets `hidden`.
  - The updater signals "can't update this install" by an error whose message mentions the bundle type. The implementer confirms the exact text against the plugin source and maps it to `phase: "manualOnly"`.

- [ ] **Step 1: Write the failing tests** (mock `@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process`):
  - `shows the found version and restarts after installing`: `check` resolves `{ version: "0.2.0", downloadAndInstall }`. After the check, "Nexum 0.2.0 is ready" shows. Clicking "Restart to update" calls `downloadAndInstall`, then `relaunch`.
  - `asks before restarting over a running session`: the app store has a session with `status: "running"`. Clicking "Restart to update" shows "Restarting stops the running chat. Restart anyway?" and installs only after "Restart".
  - `an install that can't update itself gets a download link`: `phase: "manualOnly"`. A "Download" button opens `https://github.com/lgiucleab/Nexum/releases/latest` through the existing `open_link` command.
  - `a failed startup check stays silent`: `check` rejects and `checkNow(false)` runs; `useApp.getState().error` stays `null`.
  - `a failed manual check shows the error`: same, with `checkNow(true)`; the error code is `update.failed`.
  - `a manual check with nothing new says up to date`: `check` resolves `null`; "Nexum is up to date" shows.
  - `a manual check shows a dismissed update again`: after `later()`, `checkNow(true)` finding the update clears `hidden`.
  - Rail: `the settings menu checks for updates`: choosing "Check for updates" calls `checkNow(true)`.
- [ ] **Step 2:** Run `bunx vitest run src/features/updates src/features/accounts`. Expected: FAIL.
- [ ] **Step 3:** Implement the store, the banner and the menu item.
  - The banner matches the error bar's strip (`flex-none border-b px-3.5 py-1.5 text-[12px]`) in a neutral/accent tint.
  - Progress shows a percent when the content length is known.
  - "Nexum is up to date" hides itself after 4 s.
  - i18n keys go under `updates.*`: `ready`, `restart`, `later`, `download`, `downloading`, `upToDate`, `confirmRunning`, `restartAnyway`, `cancel`, `menu`. Add `errors.update.failed`.
  - Spanish copy: "Nexum {{version}} está listo", "Reiniciar para actualizar", "Más tarde", "Descargar", "Descargando… {{pct}}", "Nexum está al día", "Reiniciar detiene el chat en curso. ¿Reiniciar igualmente?", "Reiniciar", "Cancelar", "Buscar actualizaciones", "No se pudo buscar actualizaciones".
- [ ] **Step 4:** Run `bun run lint && bun run test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(updates): update banner, restart to update, and Check for updates in settings`.

### Task 4: Release workflow and docs

**Files:**

- Modify: `.github/workflows/release.yml`, `README.md`, `README.es.md`
- Create: `docs/RELEASING.md`

- [ ] **Step 1:** In `release.yml`:
  - After checkout and bun install, add a step: `bun scripts/check-version.ts "${{ github.ref_name }}"`.
  - Set `prerelease: false`.
  - Append `--config '{"bundle":{"createUpdaterArtifacts":true}}'` to every matrix `args`.
  - Add the env `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` from secrets.
  - Add a step that sets the output `apple=true` when `secrets.APPLE_CERTIFICATE != ''`.
  - Pass the six `APPLE_*` env vars to `tauri-action` only on macOS with `apple=true`: a second, conditional `tauri-action` step, mirrored by the unsigned step's condition.
- [ ] **Step 2:** Write `docs/RELEASING.md`:
  - Cutting a release: bump `version`, commit, `git tag vX.Y.Z`, `git push --tags`, check the draft, publish.
  - Making the update key, with a backup warning.
  - The secrets list.
  - macOS signing and notarization: which secrets turn it on.
  - Windows signing options: Azure Trusted Signing `signCommand` vs `certificateThumbprint`. Not wired.
- [ ] **Step 3:** Add an "Install" section to both READMEs: download from the Releases page, plus the first-open note for unsigned builds (macOS: right-click, Open; Windows: SmartScreen "More info", "Run anyway").
- [ ] **Step 4:** Check the workflow syntax with `bunx --bun yaml-lint .github/workflows/release.yml`. If that tool isn't available, parse it with `python3 -c "import yaml,sys;yaml.safe_load(open(sys.argv[1]))"`.
- [ ] **Step 5:** Commit `ci(release): tag/version check, updater files, optional macOS signing; RELEASING guide`.
