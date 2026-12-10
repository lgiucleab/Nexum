# Releasing Nexum

How to cut a release, the update key, and the secrets that turn on code signing. Design: `docs/superpowers/specs/2026-12-10-release-builds-design.md`.

## Cut a release

1. Set `version` in `src-tauri/tauri.conf.json` (for example `0.2.0`) and commit it to `main`.
2. Tag that commit and push the tag:
   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```
3. The **Release** workflow checks that the tag matches the version (`scripts/check-version.ts`). It then builds every installer and the update files into a **draft** GitHub release.
4. Open the draft on GitHub and check the files. `latest.json` must be there and list `darwin-aarch64`, `darwin-x86_64`, `windows-x86_64` and `linux-x86_64`; without it, installed copies won't see the release. Then write the notes and click **Publish**.
   - Publishing is what makes the release the "latest", and installed copies find it from there (`releases/latest/download/latest.json`). Nothing reaches users before you publish.
   - Releases are never marked "prerelease", because GitHub's latest link skips those.

**First release:** do a dry run first. Push a tag for the current version, check that the draft has every installer, the `.sig` files and a complete `latest.json`, then delete the draft and the tag. The matrix jobs write `latest.json` in parallel, and only a real run on GitHub shows that none of them drop a platform.

## The update key (required for updates)

Installed copies only install an update signed with this key. It's free and made once.

1. On your own machine:
   ```bash
   bun tauri signer generate -w ~/.tauri/nexum-updater.key
   ```
2. In GitHub, go to **Settings → Secrets and variables → Actions** and add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the contents of `~/.tauri/nexum-updater.key`.
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the password you chose. Leave it out if you didn't set one.
3. The public key (`~/.tauri/nexum-updater.key.pub`) is in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey` (added 2026-12-10). It is not secret. Replace it only if you make a new key.
4. **Back up the private key.** If it's lost, copies already installed can't verify new updates, and everyone has to download one release by hand.

Without the secret, the release build stops with "A public key has been found, but no private key". Normal CI and local builds don't make update files, so they don't need the key.

The release workflow refuses to build while `plugins.updater.pubkey` is empty, because a copy built without the key could never verify a later update.

## macOS signing and notarization (optional, Apple Developer account)

Without these, macOS warns on first open: people right-click the app, choose **Open**, then confirm. When the secrets below exist, the workflow signs with your Developer ID and notarizes, with no workflow change needed:

| Secret                       | What it is                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `APPLE_CERTIFICATE`          | Your "Developer ID Application" certificate exported as `.p12`, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The `.p12` export password                                                     |
| `APPLE_SIGNING_IDENTITY`     | For example `Developer ID Application: Your Name (TEAMID)`                     |
| `APPLE_ID`                   | The Apple ID email used for notarization                                       |
| `APPLE_PASSWORD`             | An app-specific password for that Apple ID                                     |
| `APPLE_TEAM_ID`              | Your 10-character team ID                                                      |

Setting `APPLE_CERTIFICATE` is what switches signing on. Set all six together.

## Windows signing (not wired yet)

Without signing, Windows SmartScreen shows "Windows protected your PC": people click **More info**, then **Run anyway**. Pick a provider, then add the matching setting to `src-tauri/tauri.conf.json` under `bundle.windows`, plus its secrets in the workflow:

- **Azure Trusted Signing** (about $10/month): a `signCommand` that runs `trusted-signing-cli` with your account, profile and endpoint. Credentials go through `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` and `AZURE_TENANT_ID` secrets.
- **A classic code-signing certificate** (OV/EV, from $200/year): import the `.pfx` on the runner, then set `certificateThumbprint`, `digestAlgorithm: "sha256"` and `timestampUrl`.

See https://v2.tauri.app/distribute/sign/windows/ for both.

## Linux

The AppImage updates itself. A `.deb` install updates itself only if `latest.json` has a `linux-x86_64-deb` entry (check this in the dry run); otherwise it gets the error and Download path described below. A `.deb` update asks for the admin password, because it installs with `dpkg`. If an update can't install, the app shows the error and a **Download** button that opens the releases page.
