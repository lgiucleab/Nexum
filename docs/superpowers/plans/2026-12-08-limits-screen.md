# Limits Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Limits screen with per-account 5-hour/weekly bars, forecasts, totals and API cost in euros.

**Architecture:** The Claude adapter emits per-turn cost; a Rust command returns 8 days of snapshots plus summed turn cost per account; pure TS functions compute forecast and tiles; a React screen renders them.

**Tech Stack:** Rust (rusqlite), React + TypeScript, Zustand, react-i18next, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-limits-screen-design.md`

## Global Constraints

- No provider APIs, no credentials; data only from CLI output already parsed.
- Every string in `src/i18n/en.json` and `src/i18n/es.json`.
- Header comment per file, doc comments on every function/component.
- Conventional Commits, small commits.

## Review Focus

- A window whose `resets_at` is in the past must count as 0% (not the stale percent) in room-left and forecasts.
- A percent that drops between readings (window reset mid-history) must not produce a negative pace.
- An account with no readings at all shows "no readings yet", not 0% bars.
- Resumed CLI processes restart `total_cost_usd` at 0: the per-turn delta must reset per process.
- A rate field cleared or set to text must not render `NaN €`.

---

### Task 1: Per-turn cost in the Claude adapter

**Files:** Modify `src-tauri/src/adapters/claude.rs` (reader loop ~l.145, tests).

**Interfaces:** Produces `fn per_turn_cost(events: &mut [AgentEvent], spent: &mut f64)`.

- [ ] Test `turn_cost_is_per_turn_not_cumulative`: parse `MULTI_TURN`, apply `per_turn_cost` with one `spent` across all events; the two `TurnEnd` costs are ≈0.307892 and ≈0.1625562.
- [ ] Run, expect compile failure (no function).
- [ ] Implement; call it in the reader closure with a `spent` local per process.
- [ ] Run `cargo test --lib claude` → pass. Commit `fix(claude): report each turn's own cost`.

### Task 2: Usage history command

**Files:** Modify `src-tauri/src/usage/mod.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src/lib/api.ts`.

**Interfaces:** Produces `usage::history(db, since_ms) -> Vec<AccountUsage { account_id: Uuid, snapshots: Vec<UsageSnapshot>, cost_usd: f64 }>` (snapshots since `now - 8 d`, oldest first; cost = sum of `turn_end` `cost_usd` with `created_at >= since_ms`); command `usage_history(since: i64)`; TS `usageHistory(since: number): Promise<AccountUsage[]>`.

- [ ] Test `history_has_window_snapshots_and_cost_since`: two accounts, snapshots inside and outside 8 days, turn_end messages before/after `since`; assert per-account snapshot order, exclusions and cost sum.
- [ ] RED, implement, GREEN. Commit `feat(usage): usage history with turn cost per account`.

### Task 3: Limits math

**Files:** Create `src/features/limits/math.ts`, `src/features/limits/math.test.ts`.

**Interfaces:** Produces `windowState(snaps, key: "five_hour" | "seven_day", now) -> { pct: number | null; resetsAt: number | null; stale: boolean; runsOutAt: number | null; safe: boolean }`, `roomLeft(accounts, now) -> number`, `firstToRunOut(...)`, `nextReset(...)`, `toEuro(usd, rate)`.

- [ ] Tests: forecast from rising readings; "safe" when projection is after reset; stale window → pct 0 and no forecast; falling percent ignored; fewer than two readings → no forecast; roomLeft sums; bad rate → null.
- [ ] RED, implement, GREEN. Commit `feat(limits): forecast and totals`.

### Task 4: Screen, rail button, i18n

**Files:** Create `src/features/limits/LimitsScreen.tsx`, `LimitsScreen.test.tsx`; modify `src/stores/app.ts` (`screen` adds `"limits"`), `src/App.tsx`, `src/features/accounts/Rail.tsx`, `src/components/icons.tsx` (`GaugeIcon`), i18n files.

- [ ] Tests: rows for Claude accounts with bars and forecast text; non-Claude row note; tiles show € total with rate; period switch re-queries with new `since`; rate edit persists to localStorage and updates totals.
- [ ] RED, implement, GREEN. Commit `feat(limits): limits screen`.

### Task 5: Docs and manual check

- [ ] DESIGN.md status paragraph for phase 4; resolve the euro open item.
- [ ] Run the app in dev, screenshot the screen. Full suites green. Commit `docs: limits screen`.
