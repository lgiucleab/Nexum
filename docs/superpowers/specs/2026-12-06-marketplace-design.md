# Phase 2: plugin marketplace per provider

Status: design, approved in conversation on 2026-12-06 (mockup `.superpowers/mockups/phase2-marketplace.html`, not committed). Parent spec: `docs/DESIGN.md` §2 ("Installing skills, plugins and extensions from each CLI's own marketplace… its own phase after phase 1, through each CLI's own install commands into the account's config folder").

## Intent

The owner wants to browse and install plugins, skills and connectors for every AI CLI Nexum supports, from inside Nexum, in a graphic marketplace: one marketplace per provider (Claude Code, Codex, Gemini, OpenCode), organized in sections like the Claude desktop app (All, Plugins, Skills, Connectors). An install goes into one account by default, with the option to install it into every account of the same provider.

## Goals

- A **Plugins screen** opened from a rail button, taking over the main area (like a settings screen).
- **Provider tabs:** Claude Code, Codex, Gemini, OpenCode. Each has an **account picker** ("Installing into: <account>") listing that provider's accounts.
- **Sections in each provider:** All, Plugins, Skills, Connectors are the main navigation (they replace the mockup's filter chips; engineer's call). Each section has a **Discover / Installed** switch (Discover: what can be installed; Installed: what the chosen account has) and a search box. Claude and Codex also get **Marketplaces** (their configured marketplace sources).
  - **Plugins:** bundles from marketplaces (Claude, Codex), extensions (Gemini), npm plugins (OpenCode).
  - **Skills:** skills the account has, from installed plugins and standalone skill folders; Discover shows the catalog entries that contain skills.
  - **Connectors:** MCP servers, through each CLI's `mcp` command (list, remove; enable/disable where the CLI supports it). Discover shows the catalog entries that bundle an MCP server. **Add connector** opens the built-in terminal with the CLI's `mcp add ` typed but not run, so any key, header or client secret is typed into the CLI, never into Nexum. Lists show a connector's name, transport, command or URL, never env or header values (engineer's call, rule 2).
  - **All:** everything above in one list.
- **Every write action** (install, uninstall, enable, disable, update, add/remove marketplace or connector) runs in the chosen account, or, with the **"All <provider> accounts"** checkbox, once per account of that provider, and shows a result per account ("✓ Work, Personal · ✕ Client: <the CLI's message>").
- **Install consent (owner's decision: A):**
  - **Claude Code:** when an install declares a command, Nexum shows the exact command and runs the install only after the user confirms it, passing `--accept-command <sha256>` for exactly that command.
  - **Codex:** the same when its CLI reports a command to accept; if a Codex install needs an interactive answer, it runs in the built-in terminal like Gemini.
  - **Gemini:** installs run in the built-in terminal (`gemini extensions install <url>`), so Gemini's own consent and settings prompts, secrets included, are answered there and never pass through Nexum. With "All Gemini accounts", one terminal run per account, one after another; the screen tracks each run's exit code.
  - **OpenCode:** before installing, Nexum warns that an npm plugin runs the package's code on the user's computer and that Nexum cannot show what it runs; the install runs only after the user confirms.
- **Setup:** a plugin with options or secrets gets a **Set up** button that opens the CLI's own configure command in the built-in terminal (e.g. `claude plugin configure <id>`, `gemini extensions config <name>`). Nexum never reads, stores or passes those values.
- **Hooks are flagged** on every card that has them, with a line saying hooks run commands on the user's computer.
- **Restart note:** after a change, running sessions of that account are told they load it after a restart.
- **Accounts for Codex, Gemini and OpenCode:** the add-account flow offers all four providers. Sign-in runs the CLI's own login in the built-in terminal (`codex login`, `gemini` auth, `opencode auth login`), in the account's isolated folder (`isolation_env`). Status uses the CLI's own status command where one exists (`codex login status`); otherwise "unknown". Chatting with these CLIs stays in their adapter phases; their accounts are usable here for the marketplace.

## Catalog sources (owner's decision: A)

| Provider    | Discover                                                                                                                                                                                                                                                                                      | Installed and writes                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `claude plugin list --available --json`, `claude plugin marketplace list --json`, `claude plugin details <id> --json`                                                                                                                                                                         | `claude plugin install/uninstall/enable/disable/update`, `claude plugin marketplace add/remove/update`, `claude mcp …`                                                                                                                                                                                                                                                                                                                                       |
| Codex       | `codex plugin list --available --json`, `codex plugin marketplace list`                                                                                                                                                                                                                       | `codex plugin add/remove`, `codex plugin marketplace add/remove/upgrade`, `codex mcp …`                                                                                                                                                                                                                                                                                                                                                                      |
| Gemini      | Public gallery `https://geminicli.com/extensions.json` (~6,300 entries, ~5 MB; fields include `extensionName`, `extensionDescription`, `url`, `stars`, `extensionVersion`, `hasMCP`, `hasSkills`, `hasHooks`, `hasCustomCommands`, `hasContext`, `isGoogleOwned`). Plus **Install from URL**. | `gemini extensions install <url>/uninstall/enable/disable/update`, `gemini extensions list -o json`, `gemini mcp …`                                                                                                                                                                                                                                                                                                                                          |
| OpenCode    | Public npm search `https://registry.npmjs.org/-/v1/search?text=keywords:opencode-plugin` (~3,700 packages; weekly downloads shown in place of stars). Plus **Install by package name**.                                                                                                       | `opencode plugin <pkg>` to install; `opencode mcp …`. Its CLI has no list or uninstall command, and its config file can hold provider API keys, so **Nexum never reads or edits that file** (rule 2; engineer's call): Installed shows the plugins installed through Nexum (recorded in Nexum's database per account), and Uninstall shows the package name to remove from the `plugin` list, with a button that opens the config file in the user's editor. |

- The two public catalogs are fetched by the Rust backend with `reqwest` (rustls; owner's decision), filtered and searched in Rust; the web view gets no network permission. They are fetched by Nexum (not a model provider's API, no key). They are cached in Nexum's data folder and refreshed at most once a day, or when the user presses refresh. The screen shows the source and when it was updated.
- No remote images: catalog avatars are not loaded (they would contact GitHub per card); cards show initials.
- Every catalog text is untrusted display data: rendered as plain text, never as HTML or Markdown that runs or loads anything.

## Constraints

- All of `CLAUDE.md`'s rules. In particular: Nexum never opens, stats or parses a credential file; plugin secrets go only through the CLI's own configure command in the terminal; English and Spanish strings for everything; macOS, Windows and Linux.
- Every CLI call goes through the process-tree helper (`src-tauri/src/process.rs`, `output_within`) with a timeout, the account's isolation environment, and no shell (arguments as a list).
- Installing is always the user's explicit action; nothing installs or updates on its own.

## Approaches considered

1. **The CLIs' own commands plus two public catalogs (chosen).** Installs stay inside each CLI's rules (their own confirmation of commands, their own files). Costs: four command dialects, and two network fetches for Gemini and OpenCode.
2. **Read and write the CLIs' internal plugin files directly.** Faster listing, but it breaks when a CLI changes its format and bypasses the CLI's safety prompts. Rejected (DESIGN §2 says "through each CLI's own install commands").
3. **No catalog for Gemini and OpenCode (install by URL / package name only).** No network calls of Nexum's own, but nothing to browse. Rejected by the owner in favor of 1.

Installs into one account or all accounts of a provider (owner's decision "A + B"), not per project (`--scope project` writes into the repository; out of scope).

## Non-goals

- Project-scope installs (`--scope project` / `local`).
- Publishing, creating or evaluating plugins (`plugin init`, `eval`, `validate`).
- Chat or CLI-view support for Codex, Gemini and OpenCode (their adapter phases).
- Automatic updates.

## Anti-goals

- Nexum handling plugin secrets or credentials in any form.
- Installing anything the user did not click, or running a marketplace-declared command the user did not see.
- Loading remote content (images, scripts) from catalog data.

## Left to the builder

- The JSON shapes of each CLI's output: record redacted fixtures from the installed versions (Claude 2.1.330, Codex 0.174.0, Gemini 0.72.0, OpenCode 1.19.6) and parse those; anything a CLI cannot report as JSON is parsed from its text output with a fixture test.
- Where the standalone skills live per CLI (e.g. `<config>/skills/<name>/SKILL.md` for Claude) and reading only their name and description.
- Timeouts per command (installs clone repositories: generous, e.g. 5 minutes; lists: short).
- The exact layout, following the approved mockup and the sections above.
