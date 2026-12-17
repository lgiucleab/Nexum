/**
 * Typed wrappers over the backend's Tauri commands (src-tauri/src/commands.rs).
 * Types mirror the Rust serde types. Every rejection is an `ApiError` whose
 * `code` is translated with `t(\`errors.${code}\`)`.
 */
import { Channel, invoke } from "@tauri-apps/api/core";

/** An error from the backend. `message` is English, for logs only. */
export type ApiError = { code: string; message: string };

/** Every code the backend sends (mirrors `ERROR_CODES` in commands.rs). */
export const ERROR_CODES = [
  "session.already_answered",
  "phone.sign_in",
  "phone.unreachable",
  "teams.invalid",
  "storage.key_unavailable",
  "storage.wrong_key",
  "storage.sql",
  "storage.io",
  "account.in_use",
  "session.not_found",
  "session.busy",
  "cli.missing",
  "cli.failed",
  "git.missing",
  "git.not_repo",
  "git.failed",
  "git.timeout",
  "git.empty_message",
  "git.no_changes",
  "market.invalid_id",
  "market.unsupported",
  "market.command_changed",
  "market.needs_confirmation",
  "market.mixed_providers",
  "market.catalog_failed",
  "market.cli_failed",
  "sync.signed_out",
  "sync.disabled",
  "sync.network",
  "sync.untrusted",
  "sync.wiped",
  "sync.removed",
  "sync.server",
  "sync.sign_in_failed",
  "sync.cancelled",
  "sync.account_deleted",
  "sync.wrong_recovery_key",
  "sync.code_mismatch",
  "sync.pro_required",
  "sync.billing_not_set_up",
  "command.bad_icon",
  "command.bad_path",
  "file.private",
  "file.failed",
  "editor.not_found",
  "editor.failed",
  "task.stopped",
  "shared.not_claude",
  "shared.same_folder",
  "shared.copy_failed",
  "profile.invalid_photo",
] as const;

/** Which official CLI. */
export type ClientKind = "claude" | "codex" | "gemini" | "open_code";

/** An account (`accounts::Account`). `configDir` null = the CLI's default login. */
export type Account = {
  id: string;
  client: ClientKind;
  name: string;
  color: string;
  configDir: string | null;
  createdAt: number;
  /** One glyph shown instead of the name's initial; null = the initial. */
  icon: string | null;
};

/** Sign-in state as the CLI reports it. */
export type AccountStatus = { signedIn: boolean; method: string | null };

/** A project folder. */
export type Project = { id: string; name: string; path: string | null; createdAt: number };

/** A session (`sessions::Session`). */
export type Session = {
  id: string;
  projectId: string;
  accountId: string;
  client: ClientKind;
  title: string;
  model: string | null;
  mode: "chat" | "cli";
  worktreePath: string | null;
  branch: string | null;
  cliSessionId: string | null;
  status: "idle" | "running" | "stopped" | "error";
  createdAt: number;
  /** `--effort` value; null = the CLI's default. */
  effort: string | null;
  /** `--permission-mode` value; null = the CLI's default. */
  permissionMode: string | null;
  /** The device a synced session was made on; null = this one (then it is read-only here). */
  originDevice: string | null;
  /** The session this one was handed off to, if any. */
  handedTo: string | null;
  /** A side chat's main chat; null or absent = an ordinary chat. */
  parentSessionId?: string | null;
  /** When the newest stored message was written (Unix ms); null = none yet. */
  lastActivityAt: number | null;
  /** Shown first in its project. Synced. */
  pinned?: boolean;
  /** Shows an unread dot until opened. This device only. */
  unread?: boolean;
  /** When the chat was archived (Unix ms); null = not archived. Synced. */
  archivedAt?: number | null;
  /** The sidebar section it is in; null = the project itself. Synced. */
  sectionId?: string | null;
  /** The chat it is shown nested under (not a side chat's parent). Synced. */
  nestParentId?: string | null;
  /** Keeps the computer awake while this chat runs. This device only. */
  keepAwake?: boolean;
  // The chat-menu fields are optional only so older test fixtures still type-check; the backend always sends them.
};

/**
 * A chat-menu change (`sessions::SessionPatch`): absent keys stay as they
 * are; for `sectionId` and `nestParentId`, null clears.
 */
export type SessionPatch = {
  title?: string;
  pinned?: boolean;
  unread?: boolean;
  /** True archives the chat now; false brings it back. */
  archived?: boolean;
  sectionId?: string | null;
  nestParentId?: string | null;
  keepAwake?: boolean;
};

/** A named group of chats inside a project (`sessions::sections::Section`). */
export type SidebarSection = {
  id: string;
  projectId: string;
  name: string;
  /** Order inside the project, lowest first. */
  position: number;
  createdAt: number;
};

/** What a new session needs. */
export type NewSession = {
  projectId: string;
  accountId: string;
  client: ClientKind;
  title: string;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  /** Work in a new git worktree on its own `nexum/` branch. */
  useWorktree?: boolean;
  /** Makes a side chat of this main chat (its folder, Plan mode by default). */
  parentSessionId?: string | null;
};

/** The user's answer to a permission request. */
export type PermissionDecision = "allow" | "deny" | "always_allow";

/** Usage percentages and reset times (`events::UsageInfo`; snake_case). */
export type UsageInfo = {
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  seven_day_pct: number | null;
  seven_day_resets_at: string | null;
};

/** A normalized CLI event (`events::AgentEvent`; fields stay snake_case). */
export type AgentEvent =
  | {
      type: "session_started";
      cli_session_id: string;
      model: string | null;
      /** The `/` commands that work in chat; older stored events lack them. */
      commands?: string[];
      /** Which of `commands` are skills. */
      skills?: string[];
      /** Models the CLI offers (OpenCode); absent for Claude. */
      models?: string[];
      /** The CLI's own modes, such as OpenCode's `build` and `plan`. */
      modes?: string[];
    }
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; output: string; is_error: boolean }
  | { type: "diff"; path: string; unified: string }
  | { type: "permission_request"; id: string; tool: string; input: unknown }
  | ({ type: "usage" } & UsageInfo)
  | {
      type: "turn_end";
      cost_usd: number | null;
      is_error: boolean;
      /** Absent in history stored before phase 1b. */
      duration_ms?: number | null;
      context_tokens?: number | null;
      context_window?: number | null;
    }
  | { type: "exited"; code: number | null }
  | { type: "error"; message: string }
  | { type: "user_message"; text: string; attachments?: AttachmentRef[]; from?: TeamRole }
  | { type: "permission_answered"; id: string; decision: PermissionDecision; automatic: boolean }
  | { type: "cli_view" }
  | { type: "unknown"; raw: string };

/** An account's latest usage reading (`usage::UsageSnapshot`). */
export type UsageSnapshot = {
  ts: number;
  status: string | null;
  usage: UsageInfo;
  costUsd: number | null;
};

/** One stored history entry. */
export type StoredMessage = { seq: number; role: string; event: AgentEvent; createdAt: number };

/** A message on a terminal channel (base64 bytes, or the exit code). */
/** Marketplace section (`market::Section`). */
export type Section = "all" | "plugins" | "skills" | "connectors";
/** Discover (what can be installed) or Installed (`market::View`). */
export type View = "discover" | "installed";
/** A button an item offers (`market::Verb`). */
export type Verb =
  "install" | "uninstall" | "enable" | "disable" | "update" | "setup" | "remove" | "openFolder";
/** How popular a catalog entry is (`market::Popularity`). */
export type Popularity =
  | { kind: "stars"; value: number }
  | { kind: "weeklyDownloads"; value: number }
  | { kind: "installs"; value: number };
/** One marketplace row (`market::Item`). All text is plain, untrusted text. */
export type MarketItem = {
  id: string;
  name: string;
  description: string;
  kinds: { plugin: boolean; skill: boolean; connector: boolean };
  source: string;
  version: string | null;
  author: string | null;
  hooks: boolean;
  setup: boolean;
  popularity: Popularity | null;
  updated: string | null;
  url: string | null;
  installed: boolean;
  enabled: boolean | null;
  verbs: Verb[];
};
/** Where a public catalog came from (`market::catalog::CatalogInfo`). */
export type CatalogInfo = {
  source: string;
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
};
/** One page of a marketplace list (`market::service::ItemsPage`). */
export type ItemsPage = {
  items: MarketItem[];
  total: number;
  catalog: CatalogInfo | null;
  cliMissing: boolean;
};
/** How an install asks for consent (`market::InstallFlow`). */
export type InstallFlow = "direct" | "terminal" | "warn";
/** The detail panel's data (`market::service::Details`). */
export type MarketDetails = { item: MarketItem; installFlow: InstallFlow };
/** A configured marketplace source (`market::Marketplace`). */
export type Marketplace = { name: string; source: string; updated: string | null };
/** A write to run in one or more accounts (`market::Action`). */
export type MarketAction =
  | { kind: "install"; id: string; accept: string | null }
  | { kind: "uninstall"; id: string }
  | { kind: "enable"; id: string }
  | { kind: "disable"; id: string }
  | { kind: "update"; id: string; accept: string | null }
  | { kind: "marketplaceAdd"; source: string }
  | { kind: "marketplaceRemove"; name: string }
  | { kind: "marketplaceUpdate"; name: string }
  | { kind: "connectorRemove"; name: string };
/** A declared command the CLI wants confirmed (`market::ShownCommand`). */
export type ShownCommand = { command: string; mode: string | null; sha256: string };
/** One account's result of an action (`market::RunResult`). */
export type RunResult = {
  accountId: string;
  ok: boolean;
  message: string;
  shownCommand: ShownCommand | null;
};
/** A run in the built-in terminal (`market::service::TerminalAction`). */
export type TerminalAction =
  | { kind: "install"; id: string }
  | { kind: "setup"; id: string }
  | { kind: "addConnector" }
  | { kind: "addKnownConnector"; id: string }
  | { kind: "providerLogin"; id: string };

export type PtyMessage = { kind: "data"; data: string } | { kind: "exit"; code: number | null };

/** Turns any rejection into an `ApiError`. */
function toApiError(e: unknown): ApiError {
  if (typeof e === "object" && e !== null && "code" in e && "message" in e) return e as ApiError;
  return { code: "unknown", message: String(e) };
}

/** Calls a command, normalizing its errors. */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw toApiError(e);
  }
}

/** Resolves if the backend opened its database; rejects with the reason otherwise. */
export const appStatus = () => call<void>("app_status");

export const accountsList = () => call<Account[]>("accounts_list");
export const accountsAdd = (
  client: ClientKind,
  name: string,
  color: string,
  useDefaultLogin: boolean,
) => call<Account>("accounts_add", { client, name, color, useDefaultLogin });
export const accountsUpdate = (id: string, name: string, color: string, icon: string | null) =>
  call<void>("accounts_update", { id, name, color, icon });
/** How a target account's shared item compares with the source's. */
export type ItemState = "same" | "differs" | "missing";
/** What the "Share config" dialog shows for one source account. */
export type SharedStatus = {
  /** Each shared item, with its file count in the source (null = the source lacks it). */
  items: { name: string; count: number | null }[];
  /** Every other Claude account; `states` follows `items` (null where the source lacks it). */
  targets: { accountId: string; states: (ItemState | null)[] }[];
  /** Hooks in the source's settings that name its own folder. */
  hooks: { event: string; command: string }[];
};
/** Compares `source`'s shared config items with every other Claude account. */
export const sharedConfigStatus = (source: string) =>
  call<SharedStatus>("shared_config_status", { source });
/** Copies `items` from `source` to `targets`, backing up what it replaces. */
export const sharedConfigCopy = (source: string, targets: string[], items: string[]) =>
  call<{ backedUp: number }>("shared_config_copy", { source, targets, items });
export const accountsRemove = (id: string) => call<void>("accounts_remove", { id });
/** The account's sign-in status; `null` when its CLI cannot tell (Gemini, OpenCode). */
export const accountsStatus = (id: string) => call<AccountStatus | null>("accounts_status", { id });
/** One official, no-admin way to install a CLI; `command` is the exact text shown and run. */
export type InstallMethod =
  { kind: "script"; command: string } | { kind: "npm"; package: string; command: string };
/** Whether a CLI is installed here, and how to install it if not (`method` null = show steps). */
export type ClientCheck = {
  installed: boolean;
  method: InstallMethod | null;
  node: "ok" | "missing" | "old" | "not-writable";
  /** Every official command for this OS, in order, for the manual steps. */
  commands: string[];
};
/** Checks one CLI on this device. */
export const clientsCheck = (client: ClientKind) => call<ClientCheck>("clients_check", { client });
/** Installs the CLI in a terminal with the method Rust picks; returns the PTY id. */
export const clientsInstall = (
  client: ClientKind,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("clients_install", { client, cols, rows, onOutput });
/** Starts the account's CLI login in a terminal; returns the PTY id. */
export const accountsLogin = (
  id: string,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("accounts_login", { id, cols, rows, onOutput });

export const projectsList = () => call<Project[]>("projects_list");
export const projectsAdd = (path: string) => call<Project>("projects_add", { path });
/** The code editors installed on this machine. */
export const listEditors = () => call<{ id: string; name: string }[]>("editors_list");

/** Opens a session's worktree or a project's folder in the editor `editorId`, on `path` (relative to it) if given. */
export const openInEditor = (target: GitTarget, editorId: string, path?: string) =>
  call<void>("editor_open", { ...target, editorId, path });

export const projectsRemove = (id: string) => call<void>("projects_remove", { id });

export const sessionsList = (projectId: string) => call<Session[]>("sessions_list", { projectId });
/** Removes a session's worktree and branch, uncommitted work included. */
export const sessionsDeleteWorktree = (id: string) =>
  call<void>("sessions_delete_worktree", { id });
export const sessionsCreate = (session: NewSession) =>
  call<Session>("sessions_create", { new: session });
export const sessionsMessages = (id: string) => call<StoredMessage[]>("sessions_messages", { id });
/** Sends a message; the session's live events arrive on `onEvent`. */
/** A phone that paired with this computer. */
export type PhoneInfo = { name: string; connected: boolean };
/** Settings → Phone state; `link` and `qrSvg` hold the pairing key while on. */
export type PhoneStatus = {
  enabled: boolean;
  signedIn: boolean;
  link: string | null;
  qrSvg: string | null;
  phones: PhoneInfo[];
};
/** Phone control's state. */
export const phoneStatus = () => call<PhoneStatus>("phone_status");
/** Turns phone control on with a fresh pairing key (needs the Nexum account). */
export const phoneEnable = () => call<PhoneStatus>("phone_enable");
/** Turns phone control off; paired phones must pair again. */
export const phoneDisable = () => call<PhoneStatus>("phone_disable");

/** A session whose conversation mentions the searched text. */
export type SearchHit = {
  sessionId: string;
  projectId: string;
  accountId: string;
  title: string;
  client: ClientKind;
  snippet: string;
  /** The matching message's place in the session. */
  seq: number;
};
/** Sessions whose conversation text mentions `query` (newest match first). */
export const messagesSearch = (query: string) => call<SearchHit[]>("messages_search", { query });
/** A file sent with a message; `path` is its copy here (none when it was sent on another device). */
export type AttachmentRef = { name: string; mime: string; path?: string };
/** A file to attach: one picked from disk, or bytes that were pasted or dropped. */
export type AttachmentSource = { path: string } | { name: string; bytes: number[] };
export const sessionsSend = (
  id: string,
  text: string,
  attachments: AttachmentSource[],
  onEvent: Channel<AgentEvent>,
) => call<void>("sessions_send", { id, text, attachments, onEvent });
/**
 * Saves pasted or dropped bytes for sending; returns the staged path. The bytes
 * go as the raw request body: a JSON number array stalls on a large PDF.
 */
export const attachmentsStage = async (name: string, bytes: Uint8Array): Promise<string> => {
  try {
    return await invoke<string>("attachments_stage", bytes, {
      headers: { "x-name": encodeURIComponent(name) },
    });
  } catch (e) {
    throw toApiError(e);
  }
};
/** Opens the OS file picker for attachments; empty when cancelled. */
export const attachmentsPick = () => call<string[]>("attachments_pick");
/** A saved attachment's bytes (only files in Nexum's attachments folder). */
export const attachmentsRead = (path: string) => call<ArrayBuffer>("attachments_read", { path });
export const sessionsAnswerPermission = (
  id: string,
  requestId: string,
  decision: PermissionDecision,
) => call<void>("sessions_answer_permission", { id, requestId, decision });
export const sessionsStop = (id: string) => call<void>("sessions_stop", { id });
/** Changes start-up options; a running CLI is stopped and resumes on the next message. */
export const sessionsSetOptions = (
  id: string,
  model: string | null,
  effort: string | null,
  permissionMode: string | null,
) => call<void>("sessions_set_options", { id, model, effort, permissionMode });

/** The account's latest usage reading, or null before any turn. */
export const usageLatest = (accountId: string) =>
  call<UsageSnapshot | null>("usage_latest", { accountId });
/** One account's data for the limits screen (`usage::AccountUsage`). */
export type AccountUsage = {
  accountId: string;
  /** The last 8 days of readings, oldest first. */
  snapshots: UsageSnapshot[];
  /** API cost equivalent of its turns since `since`, in dollars. */
  costUsd: number;
};
/** Every account's recent readings and its turn cost since `since` (ms). */
export const usageHistory = (since: number) => call<AccountUsage[]>("usage_history", { since });
/** Which limit window a queued prompt waits for. */
export type QueueWindow = "five_hour" | "seven_day";
/** A prompt waiting for a limit reset (`queue::QueueItem`); `originDevice` null = this device. */
export type QueueItem = {
  id: string;
  sessionId: string;
  prompt: string;
  runAfter: number;
  window: QueueWindow;
  originDevice: string | null;
  createdAt: number;
};
export const queueList = () => call<QueueItem[]>("queue_list");
export const queueAdd = (
  sessionId: string,
  prompt: string,
  runAfter: number,
  window: QueueWindow,
) => call<QueueItem>("queue_add", { sessionId, prompt, runAfter, window });
export const queueRemove = (id: string) => call<void>("queue_remove", { id });
/** Shows an OS notification. */
export const notify = (title: string, body: string) => call<void>("notify", { title, body });
/** True if this device may send the item (exactly one device wins). */
export const queueClaim = (id: string) => call<boolean>("queue_claim", { id });
/** What a background task is (`tasks::TaskKind`). */
export type TaskKind = "continue_here" | "hand_off" | "commit_message" | "side_context";
/** A job the backend runs out of sight: a one-shot CLI run (`tasks::Task`). */
export type Task = {
  id: string;
  kind: TaskKind;
  sessionId: string | null;
  projectId: string | null;
  accountId: string | null;
  state: "running" | "done" | "failed" | "stopped";
  /** A running step (`summarizing`) or a failure's error code. */
  note: string | null;
  startedAt: number;
  endedAt: number | null;
};
export const tasksList = () => call<Task[]>("tasks_list");
/** Stops a running one-shot (its CLI's process tree is killed). */
export const tasksStop = (id: string) => call<void>("tasks_stop", { id });
/** Removes a finished task's row. */
export const tasksDismiss = (id: string) => call<void>("tasks_dismiss", { id });
/** Opens the OS folder picker; null when cancelled. */
export const projectsPickFolder = () => call<string | null>("projects_pick_folder");
/** Picks this device's folder for a synced project; false = cancelled. */
export const projectsSetPath = (id: string) => call<boolean>("projects_set_path", { id });
/** "Continue here": a new session plus its first message (a summary of `sessionId`). */
export const sessionsContinueHere = (sessionId: string, accountId: string) =>
  call<{ session: Session; text: string }>("sessions_continue_here", { sessionId, accountId });
/** Hands a session to another account (any CLI): a new session with a summary to send. */
export const sessionsHandOff = (sessionId: string, accountId: string) =>
  call<{ session: Session; text: string }>("sessions_hand_off", { sessionId, accountId });
/** "Ask about this chat": a summary of main chat `sessionId` made by `accountId`'s CLI. */
export const sessionsSideContext = (sessionId: string, accountId: string) =>
  call<string>("sessions_side_context", { sessionId, accountId });
/** "Open as chat": a side chat becomes an ordinary chat. */
export const sessionsOpenAsChat = (id: string) => call<void>("sessions_open_as_chat", { id });
/** A chat-menu change: rename, pin, unread, archive, section, nest, keep awake. */
export const sessionsUpdate = (id: string, patch: SessionPatch) =>
  call<void>("sessions_update", { id, patch });
/** Deletes a chat and its messages (stops its CLI); optionally its own worktree. */
export const sessionsDelete = (id: string, removeWorktree: boolean) =>
  call<void>("sessions_delete", { id, removeWorktree });
/** "Fork": a new chat that starts with this chat's conversation. */
export const sessionsFork = (id: string) => call<Session>("sessions_fork", { id });
/** A project's sidebar sections, in order. */
export const sectionsList = (projectId: string) =>
  call<SidebarSection[]>("sections_list", { projectId });
export const sectionsCreate = (projectId: string, name: string) =>
  call<SidebarSection>("sections_create", { projectId, name });
export const sectionsRename = (id: string, name: string) =>
  call<void>("sections_rename", { id, name });
/** Deletes a section; its chats go back to the project. */
export const sectionsDelete = (id: string) => call<void>("sections_delete", { id });

/**
 * Opens the user's shell in a terminal, in the target's folder (a session's
 * worktree, else the project's; home with none); returns the PTY id.
 */
export const ptyOpenShell = (
  target: GitTarget | null,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("pty_open_shell", { ...target, cols, rows, onOutput });

/** Opens the session in the CLI view (the interactive CLI in a PTY); returns the PTY id. */
export const sessionsOpenCli = (
  id: string,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("sessions_open_cli", { id, cols, rows, onOutput });
/** Marks the CLI view closed so the chat can send again. */
export const sessionsCloseCli = (id: string) => call<void>("sessions_close_cli", { id });

/** A command line saved in a project. */
export type SavedCommand = { id: string; projectId: string; command: string; createdAt: number };
export const commandsList = (projectId: string) =>
  call<SavedCommand[]>("commands_list", { projectId });
export const commandsAdd = (projectId: string, command: string) =>
  call<SavedCommand>("commands_add", { projectId, command });
export const commandsRemove = (id: string) => call<void>("commands_remove", { id });
/** Runs a saved command through the user's shell; returns the PTY id. */
export const commandsRun = (
  id: string,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("commands_run", { id, cols, rows, onOutput });

/** A project's split grid as stored; `panes` is the frontend's own JSON. */
export type StoredLayout = { projectId: string; kind: string; panes: unknown };
export const layoutsGet = (projectId: string) =>
  call<StoredLayout | null>("layouts_get", { projectId });
export const layoutsSave = (layout: StoredLayout) => call<void>("layouts_save", { layout });
/** One changed file; `code` is M, A, D, R, U (conflict) or ? (untracked). */
export type ChangedFile = {
  path: string;
  code: string;
  /** Something of it is kept (staged). */
  staged: boolean;
  /** Something of it isn't kept yet. */
  unstaged: boolean;
};
/** One diff line (`git::review::Line`): kind is " ", "+" or "-". */
export type DiffLine = { kind: string; old: number | null; new: number | null; text: string };
/** One chunk; `patch` goes back to `reviewApply`. */
export type Hunk = { header: string; lines: DiffLine[]; kept: boolean; patch: string };
/** One file's chunks, kept first (`git::review::FileDiff`). */
export type FileDiff = { path: string; binary: boolean; untracked: boolean; hunks: Hunk[] };
/** What a chunk's patch does. */
export type ChunkAction = "keep" | "unkeep" | "undo";
/** A folder's git state (`git::GitStatus`). `branch` null = detached HEAD. */
export type GitStatus = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  hasCommits: boolean;
  files: ChangedFile[];
  /** What is being merged in, while a merge is in progress. */
  merging: string | null;
};
/** Lines changed against HEAD, and untracked files. */
export type DiffCounts = { added: number; removed: number; untracked: number };
/** Which folder a git command works in: a session's, or a project's own. */
export type GitTarget = { sessionId: string } | { projectId: string };
/** The folder's git state; null when it is not a repository. */
export const gitStatus = (target: GitTarget) => call<GitStatus | null>("git_status", target);
/** A project file's text for the right panel's preview (at most 1 MiB, UTF-8 only). */
export const filesRead = (target: GitTarget, path: string) =>
  call<string>("files_read", { ...target, path });
/** Project files for the composer's `@` picker; null when not a repository. */
export const gitFiles = (target: GitTarget) => call<string[] | null>("git_files", target);
export const gitCounts = (projectId: string) =>
  call<DiffCounts | null>("git_counts", { projectId });
/** Lines a worktree session changed since it left the project folder's branch. */
export const gitWorktreeCounts = (sessionId: string) =>
  call<DiffCounts | null>("git_worktree_counts", { sessionId });
/** Commits the kept changes if any, else every change (untracked files included). */
export const gitCommit = (target: GitTarget, message: string) =>
  call<void>("git_commit", { ...target, message });
export const gitPull = (target: GitTarget) => call<void>("git_pull", target);
export const reviewDiff = (target: GitTarget, path: string) =>
  call<FileDiff>("review_diff", { ...target, path });
export const reviewApply = (target: GitTarget, patch: string, action: ChunkAction) =>
  call<void>("review_apply", { ...target, patch, action });
/** Keeps a whole file, or undoes it (`undo`: back to HEAD, or deleted if new). */
export const reviewFile = (target: GitTarget, path: string, undo: boolean) =>
  call<void>("review_file", { ...target, path, undo });
export const gitPush = (target: GitTarget) => call<void>("git_push", target);
/** A part of a conflicted file (`git::merge::Segment`); `base` only with diff3 markers. */
export type Segment =
  | { kind: "text"; lines: string[] }
  | { kind: "conflict"; ours: string[]; base: string[] | null; theirs: string[] };
/** A conflicted file; no segments when it can only be resolved whole. */
export type ConflictFile = { path: string; segments: Segment[] };
export type Side = "ours" | "theirs" | "both";
/** Merges a session's worktree branch into the project folder; true on conflicts. */
export const gitMergeWorktree = (sessionId: string) =>
  call<boolean>("git_merge_worktree", { sessionId });
/** Pushes a session's worktree branch and opens a PR with gh; the PR's URL. */
export const gitOpenPr = (sessionId: string) => call<string>("git_open_pr", { sessionId });
/** Pull with a merge commit; true on conflicts. */
export const gitPullMerge = (target: GitTarget) => call<boolean>("git_pull_merge", target);
/** Commits (abort false) or aborts the merge in progress. */
export const gitMergeEnd = (target: GitTarget, abort: boolean) =>
  call<void>("git_merge_end", { ...target, abort });
export const conflictFile = (target: GitTarget, path: string) =>
  call<ConflictFile>("conflict_file", { ...target, path });
/**
 * Resolves conflict `index` with `side`; `index` null resolves the whole
 * file. `seen` is [ours, theirs] as shown: a conflict that changed is refused.
 */
export const conflictResolve = (
  target: GitTarget,
  path: string,
  index: number | null,
  seen: [string[], string[]] | null,
  side: Side,
) => call<void>("conflict_resolve", { ...target, path, index, seen, side });
/** Marks a conflicted file resolved as it is now. */
export const conflictMarkResolved = (target: GitTarget, path: string) =>
  call<void>("conflict_mark_resolved", { ...target, path });
export const conflictRestart = (target: GitTarget, path: string) =>
  call<void>("conflict_restart", { ...target, path });
/** Opens an https link in the browser. */
export const openLink = (url: string) => call<void>("open_link", { url });
/** Where the Browser's webview sits: the panel's content area, in CSS pixels of the window. */
export type BrowserRect = { x: number; y: number; width: number; height: number };
/**
 * Loads `url` in the Browser's webview for `project`'s panel tab `tab`,
 * creating it over `rect` the first time. The page's reports carry both back.
 */
export const browserOpen = (url: string, rect: BrowserRect, project: string, tab: string) =>
  call<void>("browser_open", { url, rect, project, tab });
/** The project and panel tab a Browser load was started for, as its reports carry them. */
export type BrowserTag = { project: string; tab: string };
/** The page's address as the webview reports it (`browser://url`). */
export type BrowserReport = BrowserTag & { url: string };
/** The page's title as the webview reports it (`browser://title`). */
export type BrowserTitle = BrowserTag & { title: string };
/** Moves the Browser's webview over `rect` and shows it. */
export const browserBounds = (rect: BrowserRect) => call<void>("browser_bounds", { rect });
/** Hides the Browser's webview. */
export const browserHide = () => call<void>("browser_hide");
/** Back, forward or reload in the Browser's page. */
export const browserGo = (action: "back" | "forward" | "reload") =>
  call<void>("browser_go", { action });
/** One line a search matched. */
export type SearchMatch = { path: string; line: number; text: string };

/** Lines containing `query` (any case) in the project's files; null if not a repository. */
export const searchProject = (
  target: { sessionId: string } | { projectId: string },
  query: string,
) => call<SearchMatch[] | null>("search_project", { ...target, query });

/** Opens a file of the target's folder (`path` relative to it) in the default app. */
export const openProjectFile = (
  target: { sessionId: string } | { projectId: string },
  path: string,
) => call<void>("open_project_file", { ...target, path });
/** Puts back the files a reply changed (its diffs in order); refuses with `undo.changed` if one changed since. */
export const chatUndo = (sessionId: string, diffs: { path: string; unified: string }[]) =>
  call<void>("chat_undo", { sessionId, diffs });
/** One task's numbers from the ponytail plugin's ledger (`ponytail::Band`). */
export interface PonytailBand {
  level: string | null;
  costUsd: number;
  turns: number;
  agentMinutes: number;
  tokensTotal: number;
  /** Null until reused + new reaches 3. */
  reusePct: number | null;
  reused: number;
  created: number;
  callersOpen: number;
  /** `12 passed`, `2 failed`, `stale` or `not run`. */
  tests: string;
}
/** A Claude chat's ponytail band, or null when ponytail is not running in it. */
export const ponytailBand = (sessionId: string) =>
  call<PonytailBand | null>("ponytail_band", { sessionId });
/** Opens ponytail's board of every task in the default app. */
export const ponytailBoard = () => call<void>("ponytail_board");
/** A commit message for the session's changes, from a one-shot CLI run. */
export const gitWriteMessage = (sessionId: string) =>
  call<string>("git_write_message", { sessionId });
export const gitInit = (projectId: string) => call<void>("git_init", { projectId });
export const ptyWrite = (id: string, data: string) => call<void>("pty_write", { id, data });
export const ptyResize = (id: string, cols: number, rows: number) =>
  call<void>("pty_resize", { id, cols, rows });
export const ptyKill = (id: string) => call<void>("pty_kill", { id });

export const marketItems = (
  accountId: string,
  view: View,
  section: Section,
  search: string,
  refresh: boolean,
) => call<ItemsPage>("market_items", { accountId, view, section, search, refresh });
export const marketDetails = (accountId: string, id: string) =>
  call<MarketDetails>("market_details", { accountId, id });
export const marketMarketplaces = (accountId: string) =>
  call<Marketplace[]>("market_marketplaces", { accountId });
/** A plugin installed on one of the user's computers (`market::synced::SyncedPlugin`). */
export type SyncedPlugin = { itemId: string; name: string };
/** Whether plugin sync is on. */
export const marketSyncGet = () => call<boolean>("market_sync_get");
/** Turns plugin sync on or off. */
export const marketSyncSet = (on: boolean) => call<void>("market_sync_set", { on });
/** Plugins recorded for `client` on any of the user's computers. */
export const marketSynced = (client: ClientKind) =>
  call<SyncedPlugin[]>("market_synced", { client });
/** Runs `action` once per account, one after another; one result each. */
export const marketRun = (accountIds: string[], action: MarketAction) =>
  call<RunResult[]>("market_run", { accountIds, action });
/** Starts a marketplace terminal run; returns the PTY id. */
export const marketTerminal = (
  accountId: string,
  action: TerminalAction,
  cols: number,
  rows: number,
  onOutput: Channel<PtyMessage>,
) => call<string>("market_terminal", { accountId, action, cols, rows, onOutput });
export const marketOpenFolder = (accountId: string, id: string) =>
  call<void>("market_open_folder", { accountId, id });
export const marketOpenOpencodeConfig = (accountId: string) =>
  call<void>("market_open_opencode_config", { accountId });
export const marketForget = (accountId: string, packageName: string) =>
  call<void>("market_forget", { accountId, package: packageName });

// ------------------------------------------------------------------ sync

/** The Nexum account and this device's sync state (`sync::commands::SyncStatus`). */
export type SyncStatus = {
  /** This build has the sync identifiers. */
  configured: boolean;
  signedIn: boolean;
  email: string | null;
  /** Signed in and sync is allowed for the account. */
  enabled: boolean;
  /** This device holds sync keys. */
  deviceReady: boolean;
  /** Not set up here: whether the account already syncs elsewhere. */
  accountHasData: boolean | null;
  /** The sync server's base URL (its `/privacy` is linked); null when not configured. */
  syncUrl: string | null;
};
/** The joining device's progress (`sync::devices::JoinState`). */
export type JoinState = {
  step: "waiting" | "code" | "approved" | "rejected";
  code: string | null;
};
/** A device waiting for approval (`sync::devices::Pending`). */
export type PendingDevice = { id: string; code: string | null; tampered: boolean };
/** A trusted device (`sync::devices::DeviceInfo`). */
export type DeviceInfo = { id: string; thisDevice: boolean; name: string | null };
/** A likely duplicate after joining (`sync::merge::MergePair`). */
export type MergePair = {
  kind: "project" | "account";
  local: string;
  remote: string;
  name: string;
};

export const syncStatus = () => call<SyncStatus>("sync_status");
/** Signs in in the browser; `provider` goes straight to GitHub or Google. */
export const syncSignIn = (args: {
  provider?: "github" | "google";
  approvedText: string;
  closeText: string;
  refusedText: string;
  retryText: string;
}) => call<SyncStatus>("sync_sign_in", args);
/** Emails a 6-digit sign-in code to `email`, written in `lang`. */
export const syncEmailSend = (email: string, lang: string) =>
  call<void>("sync_email_send", { email, lang });
/** Signs in with the emailed code, without a browser. */
export const syncEmailSignIn = (email: string, code: string) =>
  call<SyncStatus>("sync_email_sign_in", { email, code });
/** Aborts the sign-in waiting for the browser; it then fails with `sync.cancelled`. */
export const syncSignInCancel = () => call<void>("sync_sign_in_cancel");
/** Deletes the Nexum account on the server, then forgets it here. */
export const syncDeleteAccount = () => call<void>("sync_delete_account");
export const syncSignOut = () => call<void>("sync_sign_out");
export const syncSetup = () => call<string>("sync_setup");
export const syncSetupConfirm = (lastGroup: string) =>
  call<void>("sync_setup_confirm", { lastGroup });
export const syncJoinRequest = () => call<void>("sync_join_request");
export const syncJoinPoll = () => call<JoinState>("sync_join_poll");
export const syncJoinFinish = () => call<void>("sync_join_finish");
export const syncPending = () => call<PendingDevice[]>("sync_pending");
export const syncApprove = (id: string) => call<void>("sync_approve", { id });
export const syncReject = (id: string) => call<void>("sync_reject", { id });
export const syncRecover = (text: string) => call<void>("sync_recover", { text });
export const syncDevices = () => call<DeviceInfo[]>("sync_devices");
export const syncRemoveDevice = (id: string) => call<void>("sync_remove_device", { id });
/** Names a device (empty clears it); the name syncs, sealed, to every computer. */
export const syncRenameDevice = (id: string, name: string) =>
  call<void>("sync_rename_device", { id, name });
export const syncWipe = () => call<void>("sync_wipe");
export const syncStartAgain = () => call<string>("sync_start_again");
export const syncMergeCandidates = () => call<MergePair[]>("sync_merge_candidates");
export const syncMerge = (picks: MergePair[]) => call<void>("sync_merge", { picks });

/** The account's Nexum Pro plan (`sync::billing::Plan`). */
export type Plan = {
  /** Sync may run: on trial, paid, or cancelled but not yet ended. */
  pro: boolean;
  /** Stripe's status (`trialing`, `active`, `past_due`, `canceled`…); null = never subscribed. */
  status: string | null;
  plan: "monthly" | "yearly" | null;
  renewsAt: string | null;
  /** Set when cancelled: Pro stays until then. */
  endsAt: string | null;
  trialEndsAt: string | null;
};
export const syncPlan = () => call<Plan>("sync_plan");
/** Opens Stripe's checkout for `plan` in a small Nexum window. */
export const syncCheckout = (plan: "monthly" | "yearly") => call<void>("sync_checkout", { plan });
/** Closes the checkout window, if open. */
export const syncCheckoutClose = () => call<void>("sync_checkout_close");
/** Opens Stripe's subscription page (change plan or card, cancel) in the browser. */
export const syncBillingPortal = () => call<void>("sync_billing_portal");
/** Starts the sync loop again after the plan turned Pro. */
export const syncResume = () => call<void>("sync_resume");

/** A role in a team's built-in template. */
export type TeamRole = "planner" | "builder" | "reviewer";

/** Work waiting to go from one team agent to the next. */
export type HandOver = {
  id: string;
  from: TeamRole;
  to: TeamRole;
  text: string;
  /** The Builder's: the worktree's diff is added when it is sent. */
  withDiff: boolean;
  createdAt: number;
};

/** A team of three agents working in one worktree. */
export type Team = {
  id: string;
  projectId: string;
  name: string;
  auto: boolean;
  maxRounds: number;
  /** Builder → Reviewer hand-overs sent so far. */
  reviews: number;
  createdAt: number;
  agents: { role: TeamRole; sessionId: string }[];
  handovers: HandOver[];
};

/** What New team submits. */
export type NewTeam = {
  projectId: string;
  name: string;
  agents: {
    role: TeamRole;
    accountId: string;
    client: ClientKind;
    permissionMode: string | null;
  }[];
  auto: boolean;
  maxRounds: number;
  /** A CLI effort value for all three agents, or null for the CLI's default. */
  effort?: string | null;
  /** A chat whose conversation briefs the Planner. */
  briefFrom?: string | null;
};

/** A project's active teams. */
export const teamsList = (projectId: string) => call<Team[]>("teams_list", { projectId });
/** Creates a team: its worktree and three sessions. */
export const teamCreate = (newTeam: NewTeam) => call<Team>("team_create", { new: newTeam });
/** Sends a pending hand-over, optionally to another agent or with edited text. */
export const teamSendHandover = (id: string, to: TeamRole | null, text: string | null) =>
  call<void>("team_send_handover", { id, to, text });
/** Drops a pending hand-over. */
export const teamDismissHandover = (id: string) => call<void>("team_dismiss_handover", { id });

// ---------------------------------------------------------------- profile

/** The user's name, email and picture (`profile::commands::Profile`). */
export type Profile = {
  /** The user's own full name, else the sign-in one. */
  name: string | null;
  /** The short name shown at the bottom of the sidebar, when set. */
  alias: string | null;
  email: string | null;
  /** The picture as a data URL. */
  photo: string | null;
  source: "own" | "sync" | "none";
  /** Signed in before profile data was kept: signing in again fetches it. */
  needsSignInAgain: boolean;
};
export const profileGet = () => call<Profile>("profile_get");
/** Saves the user's own picture (a PNG, at most 1 MiB); sent as the raw body. */
export const profileSetPhoto = async (bytes: Uint8Array): Promise<void> => {
  try {
    await invoke<void>("profile_set_photo", bytes);
  } catch (e) {
    throw toApiError(e);
  }
};
/** Saves the user's own full name and alias; a blank one is cleared. */
export const profileSetNames = (fullName: string, alias: string) =>
  call<void>("profile_set_names", { names: { fullName, alias } });
/** Removes the user's own picture. */
export const profileClearPhoto = () => call<void>("profile_clear_photo");
