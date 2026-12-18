# NexumAI Studio

[Español](README.es.md)

NexumAI Studio is an open source desktop app for coding with several AI coding clients and several accounts at once, from a single interface.

It does not talk to any model provider itself. It launches the official CLIs you already have installed (Claude Code, Codex CLI, Gemini CLI, OpenCode) and shows them as a chat or a terminal. Each account lives in its own config folder, so two accounts can work at the same time, on different projects or on the same one (each session gets its own git worktree).

> **Status:** first release, 0.1.0. Built so far: the core app (chat and terminal views, several accounts at once, split panes), a plugin marketplace for each provider, end-to-end encrypted sync between your devices, phone control, prompt queues for usage limits, agent teams and self-updating installers. See [docs/DESIGN.md](docs/DESIGN.md) and [docs/SPIKES.md](docs/SPIKES.md).

## Principles

1. No AI provider APIs and no AI provider API keys. Only the official CLIs. The one exception is each provider's own usage endpoint, to show your usage and limits.
2. NexumAI Studio never reads, copies, moves or sends your credentials. Sign-in is always done by the official CLI, in the built-in terminal. Two exceptions: to show usage and limits, it reads a CLI's sign-in token in memory and sends it only to that provider's usage endpoint; and the built-in browser can import your Chrome cookies and keep saved passwords, encrypted on disk and end-to-end encrypted with post-quantum keys when synced.
3. Switching accounts can be automatic when a limit is reached.
4. macOS, Windows and Linux.
5. English and Spanish interface.

## Install

Download the installer for your system from the [Releases page](https://github.com/lgiucleab/Nexum/releases/latest): `.dmg` for macOS, `.msi` or `.exe` for Windows, `.AppImage` or `.deb` for Linux. NexumAI Studio then updates itself: when a new version is out, a banner offers "Restart to update".

Early builds are not code-signed yet, so the first open needs one extra step:

- **macOS:** right-click NexumAI Studio in Applications, choose **Open**, then **Open** again.
- **Windows:** if SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**.

On first launch NexumAI Studio asks you to sign in with GitHub or Google; sign-in finishes in your browser. Your AI CLI logins stay on your computer and never sync. See the [privacy policy](docs/PRIVACY.md).

## Build from source

Requirements: [Rust](https://rustup.rs) (stable), [bun](https://bun.sh), and the [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
bun install
bun run tauri dev
```

Checks:

```bash
bun run lint && bun run test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Contributions require signing the [CLA](CLA.md).

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE) (FSL-1.1-ALv2): you may read, use, change and share the code for anything except a product that competes with NexumAI Studio, and each version becomes Apache 2.0 two years after its release. Versions up to 0.2.0 stay under AGPL-3.0.
