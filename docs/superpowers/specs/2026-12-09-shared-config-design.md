# Shared account config

Module 1 gap in PROMPT.md: "shared configuration (global CLAUDE.md, skills, MCP, settings) without sharing credentials; a warning if a hook uses fixed paths such as ~/.claude." Approved mockup: `.superpowers/mockups/phase9-shared-config.html` (not committed).

## Why

Each account Nexum creates gets its own empty Claude folder, so a second account starts with no CLAUDE.md, skills, agents, commands or settings. Usually only the account on the CLI's default login (`~/.claude`) has them.

## Decisions (owner)

- **One account is the source.** The user keeps editing their files where they already do, and Nexum copies them to other accounts.
- **Overwrite with a backup.** A target's differing item is moved to `nexum-backup/<YYYY-MM-DD-HHMM>/` inside that account's folder before it is replaced. Nexum never deletes backups.
- **No background sync.** Opening the dialog shows what drifted. Copying again brings it back in line.

## What gets copied

A fixed allowlist, and nothing else in the folder is opened: `CLAUDE.md`, `settings.json`, `skills/`, `agents/`, `commands/`, `output-styles/`.

- Sign-ins, `.claude.json` (it holds the signed-in account and the user-level MCP servers, often with tokens), `plugins/`, projects and history are never read or copied.
- MCP servers and plugins are shared through the Plugins screen instead.
- Claude accounts only: the other CLIs keep their config elsewhere.

## The dialog

Settings menu → "Share config…".

- **Source:** default-login account first.
- **Table:** one row per item, with its file count for folders. One column per other Claude account, each cell marked same, differs or missing. An item the source lacks is greyed out.
- **Selection:** every item the source has and every other account are ticked by default.
- **Hook warning:** hooks in the source's `settings.json` whose command names `~/.claude`, `$HOME/.claude` or the source folder's full path are listed, with the tip to use `$CLAUDE_CONFIG_DIR`.
- **After copying:** "Copy to N accounts" shows a one-line result (items copied, files backed up) and refreshes the table.

## Folder of an account

- Its own `config_dir`.
- On the default login, `$CLAUDE_CONFIG_DIR` if Nexum's environment has it, else `~/.claude`.

## Left to the builder

- **Symbolic links:** copies follow them and read the file they point at, with a depth limit, so a link loop can't hang the copy.
- **Comparison:** byte for byte.
