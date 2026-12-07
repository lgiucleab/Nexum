# Limits screen: design

Status: approved by the owner on 2026-12-08 (mockup `.superpowers/mockups/phase4-limits.html`, "Looks good, build it"). The owner opted out of design questions ("Just dive in"); the calls below marked _Claude's call_ were stated with the mockup and accepted with it.

## Intent

PROMPT.md module 4: one screen that shows how much of each account's limits is used, a total across accounts, when each limit will run out at the current pace, and what the work would have cost at API prices, in euros. It helps the user decide which account to work in next. Switching stays manual (CLAUDE.md rule 3): the screen informs, it never switches.

## Goals

- One row per account: 5-hour and weekly bars with percent used and reset time, a forecast under each bar, the age of the last reading, and the API cost equivalent for the chosen period.
- Summary tiles: API cost equivalent (all accounts, chosen period), 5-hour room left across accounts (sum of `100 - pct` / 100, in "accounts"), the account whose limit runs out first by forecast, the next reset.
- Period switch: Today, 7 days, 30 days (cost only; bars always show the current windows).
- Euro rate: a fixed € per $ number the user edits on the screen, default 0.92.

## Non-goals

- No limits for Codex, Gemini or OpenCode: their CLIs report none to Nexum. Their rows say so.
- No polling of the CLI for fresh limits (it would spend usage). Readings arrive with turns only.
- No network exchange rate. No automatic account switching. No notifications (module 7).

## Constraints

- No provider APIs and no credentials (rules 1–2): all data comes from what the CLI already prints (`rate_limit_event`, `result.total_cost_usd`).
- en/es strings, header and doc comments, macOS/Windows/Linux.

## Approaches

1. **Compute in the frontend from raw history (chosen).** One backend command returns each account's snapshots for the last 8 days and its summed turn cost since a given time; forecast and totals are pure TypeScript functions, easy to unit-test.
2. Compute everything in Rust and return a ready report. More code crossing the bridge (a report type per tile) and the numbers depend on "now", which the UI ticks anyway.
3. Keep only the latest snapshot and forecast from two points. Too noisy; the history is already stored.

## Decisions

- **Cost is a running total for the conversation** (found while designing: `total_cost_usd` grows across turns, and across resumes too). The Claude adapter takes each turn's own cost from `model_usage_since_last_result` (summed `costUSD`), falling back to the total for CLIs without that field. This also fixes the cost shown under each chat turn. Turns stored before this fix keep their running totals. _Claude's call: no data migration; history before the fix over-counts._
- **Cost source:** `SUM(cost_usd)` of `turn_end` messages joined to their session's account, `created_at >= since`. Synced messages count too, so the total covers the user's other devices.
- **Forecast** (_Claude's call_): for a window, take the readings since that window started (`resets_at - 5 h` or `- 7 d`), at least two with a rising percent; pace = (last pct − first pct) / elapsed; time to 100% = (100 − last) / pace. Show "runs out in ~X" if that is before the reset, else "won't run out before it resets". Nothing with fewer than two readings.
- **Stale window:** when `resets_at` is in the past, the bar shows the old percent faded and says the window has reset since the last turn (likely 0% now); forecasts and room-left treat it as 0%.
- **Colours:** bar grey under 60%, amber 60–89%, red 90%+.
- **Rate storage:** `localStorage` (per device, like the right-panel toggle); not synced.
- **Entry point:** a gauge button on the rail above the plugins button; `screen` gains `"limits"`.

## Left to the builder

Exact component split, the icon drawing, how the screen refreshes (on open and on each `TurnEnd`/usage event is enough).
