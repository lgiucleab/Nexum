# Ponytail band in the chat view: design

Status: draft for the owner's approval (2026-12-15). Mockup:
`docs/superpowers/mockups/ponytail-band.html`.

## Intent

The ponytail plugin draws a "band" above Claude Code's prompt: the task's cost,
tokens, agent time, code reuse, open callers and tests, with buttons for its
level, Review, Audit, Board and Copy. Nexum's CLI view already shows it (that is
the real terminal). The chat view does not: Claude Code only draws plugin bands
on its own screens, and Nexum's chat runs `claude -p`. The owner wants the same
band in the chat view, with every number, including reuse % and open callers.

## How it works

Research (2026-12-15) showed that ponytail's counting code still runs under
`claude -p`: only the drawing is skipped. After every turn it writes one row per
task to `~/.config/ponytail/band/<project>.csv` (`$XDG_CONFIG_HOME` if set). The
row's columns are:

`key, started, project, name, cost_usd, turns, agent_minutes, tokens_total,
tokens_output, reuse_pct, reused, new, callers_open, tests, level, model`

The key starts with the first 8 characters of the CLI session id. Nexum
already stores that id for each chat (`cliSessionId`).

So Nexum computes nothing itself. It reads ponytail's own row and draws it:

- **Backend:** a command `ponytail_band(session_id)` reads the `.csv` files in the
  ledger folder, finds the row whose key starts with the chat's CLI session id,
  and returns it parsed, or nothing. It is read only, never writes, and touches
  no credential file. If the folder is missing, the answer is nothing.
- **When:** on opening a chat, and after every turn (the CLI writes the row as
  the turn ends).
- **Which chats:** Claude chats whose account has the `ponytail` plugin installed
  and enabled (from the account's installed plugin list, already read for the
  Plugins screen) and that have a row. No row yet (a new chat before its first
  turn) shows the band with zeros, as ponytail does.
- **Where:** its own rounded card directly above the composer (a small gap, not
  glued to it), in the chat view only, styled after the band in the Claude app
  (the owner's screenshot, 2026-12-15). The CLI view keeps the real band.

## What it shows (same rules as ponytail's band)

- **Details (default):** level pills (off, lite, full, ultra; the current one
  filled in the foreground colour), then Copy, Review, Audit, Board, Compact in
  full-strength text. Below a divider, columns split by thin lines: cost (last
  turn and average per turn, with a small bar chart of the last turns' cost),
  tokens (turns), agent time (average per turn), reuse (only once reuse + new ≥ 3,
  as ponytail), callers (only when open), tests (only once a test command ran;
  green when passed, red when failed). All columns always stay on one row
  (owner, 2026-12-15): text, gaps and padding shrink with the band's width, and
  below about 540 px the small second lines and the chart hide rather than cut
  any text.
- **Compact, always one line:** `● full` (the level; a click expands the
  band), cost, last turn's cost, agent time, `N% reuse`, `⚠ N callers open`
  (only when above 0), tests. On the right: Review, Audit, Board, Details. In a
  narrow pane "last" and the time drop out first.
- **Compact or Details:** remembered on this device for every chat.

## Buttons

- **Level pills:** send `/ponytail:ponytail <level>` as a chat message, the
  command a person types.
- **Review and Audit:** send `/ponytail:ponytail-review` and
  `/ponytail:ponytail-audit`. They are disabled while a reply is running, like
  the composer's send.
- **Board:** opens ponytail's `board.html` from the ledger folder in the default
  browser.
- **Copy:** copies the row as Markdown (task name, cost, tokens, time, reuse,
  tests).

## Limits

- **Open callers:** the row stores only the count. The `file:line` list
  ponytail shows under the count stays in the CLI view.
- **"Last turn" cost, the bar chart and the per-turn averages:** computed from
  the row (total ÷ turns) and from Nexum's own turn costs, not ponytail's turn
  list.
- **ponytail band hidden:** if the owner hides the band with `/ponytail band
off`, Nexum hides it too (the flag file `<config dir>/.ponytail-band`, a
  plain flag, not a credential).
- **Other CLIs:** Codex, Gemini and OpenCode chats get no band.

## Not doing

A general way to show any plugin's band in the chat: Claude Code doesn't send
plugin drawings outside its own screens, so each plugin would need its own
reader like this one.

## Owner's decisions

1. **Look (2026-12-15):** like the band in the Claude app, detailed by default.
2. **One row (2026-12-15):** every column, reuse and tests included, on one row
   that shrinks to fit.

## Question for the owner

1. Can it be hidden per chat, or only with ponytail's own `/ponytail band off`?
   (Proposed: only with `/ponytail band off`.)
