# Release builds and in-app updates

Status: draft for owner approval (2026-12-10).

## Intent

Every `v*` tag should produce installers for macOS, Windows and Linux that people can install, and an installed Nexum should update itself instead of making people download it again. Code-signing certificates don't exist yet (the owner chose "neither yet"), so everything ships unsigned for now, with the signing steps written in and switched on once the secrets exist.

## Goals

- `git tag v0.2.0 && git push --tags` builds every installer and the update files into a **draft** GitHub release. The owner publishes it by hand; publishing is what makes it visible to the updater.
- Nexum checks for an update at startup and from the settings menu ("Check for updates").
- When an update exists, a banner says "Nexum 0.2.0 is ready" with "Restart to update" and "Later". The update is downloaded, checked against the update key, installed, and the app restarts.
- Linux `.deb` installs can't replace themselves, so they get a "Download" link to the release page instead.
- One version number, in `src-tauri/tauri.conf.json`. The release workflow fails if the tag doesn't match it.

## Non-goals

- Paid code signing (Apple Developer ID, a Windows certificate) and macOS notarization. Not bought yet.
- Staged rollouts, update channels (beta/stable), download stats, a hosted update server.
- Automatic installs without asking. An update only installs when the user clicks "Restart to update", because a restart kills running CLI sessions.

## Anti-goals

- Never restart while a chat turn is running without saying so. If a session is running, the banner says the restart stops it and asks to confirm.
- The update private key and any signing secrets never go in the repo, in chat or in logs.

## Approaches considered

1. **Tauri updater fed from GitHub Releases (chosen by the owner).** `tauri-action` uploads `latest.json` and signed update bundles next to the installers. The app reads `https://github.com/lgiucleab/Nexum/releases/latest/download/latest.json`. Free, standard, no server.
2. **Notify only.** Check GitHub for a newer release and link to the download page. Less work, but every update is a manual reinstall. We'd likely replace it with approach 1 later.
3. **Hosted update service (CrabNebula Cloud).** Rollouts and stats, but paid and another third party. Rejected.

## Design

### Update key (free, needed now)

- The owner runs `bun tauri signer generate -w ~/.tauri/nexum-updater.key` on their own machine.
- The owner puts the private key in GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`, and its password, if any, in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- The public key, which is not secret, goes in `tauri.conf.json` under `plugins.updater.pubkey`.
- Claude never runs the generator or sees the private key.
- If the key is lost, installed copies can't verify new updates and must be reinstalled by hand once. The owner should back it up.

### App

- Add `tauri-plugin-updater` and `tauri-plugin-process` (for the relaunch) in Rust and JS.
- Add the capability permissions `updater:default` and `process:allow-restart`.
- `plugins.updater.endpoints`: the GitHub `latest.json` URL above. GitHub's "latest" never points at drafts or prereleases, so releases are published as normal releases, not prereleases. That changes the current workflow, which marks them as prereleases.
- A small `src/features/updates/` module:
  - `checkForUpdate()` runs once, 10 s after startup, and from the menu. It uses `check()` from `@tauri-apps/plugin-updater`.
  - It keeps the found update in the app store.
  - The banner component sits at the top of the window, like the error bar.
  - "Restart to update" calls `downloadAndInstall()` and then `relaunch()`, showing progress meanwhile.
  - "Later" hides the banner until the next launch.
- Settings menu (rail gear): add a "Check for updates" item. It says "Nexum is up to date" (a short toast in the banner spot) when there's nothing new, and shows the error bar when the check fails.
- Startup checks fail silently, because people go offline. Manual checks report errors.
- Linux `.deb`: the updater reports that it can't update this install type. In that case the banner shows "Download" and opens the release page.
- All strings live in `en.json` and `es.json`.

### Builds

- Base `tauri.conf.json` keeps `bundle.createUpdaterArtifacts` off, so CI and local builds don't need the private key.
- The release workflow turns it on with `--config '{"bundle":{"createUpdaterArtifacts":true}}'` and passes the two `TAURI_SIGNING_*` secrets.
- `release.yml` gets a first step that compares `github.ref_name` (minus the `v`) to the version in `tauri.conf.json`, and fails on a mismatch.
- `releaseDraft: true` stays on, and `prerelease` becomes false.
- The macOS signing step is wired but switched off: the `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` env vars pass to `tauri-action` only when `APPLE_CERTIFICATE` is set. The job checks for the secret first, because an empty certificate makes the build fail.
- Windows signing: **engineer's call**, written up but not wired. It depends on which provider the owner picks (Azure Trusted Signing uses a `signCommand`; a classic certificate uses `certificateThumbprint`). `docs/RELEASING.md` says what to add for each.

### Docs

- `docs/RELEASING.md` covers:
  - How to cut a release: bump the version, tag, push, check the draft, publish.
  - How to make the update key.
  - Which secrets switch on macOS signing and notarization.
  - What Windows signing needs.
- The README gets a short "Install" section with the download link. Both the English and Spanish READMEs get it.

## Left to the builder

- Banner look: match the existing error bar's size and placement.
- Download progress wording: show percent when the size is known, otherwise a spinner.
- Tests:
  - The banner states (found, downloading, error, Linux download-only), with the updater mocked.
  - The menu item.
  - The tag/version check: a script, with a test that runs it.
