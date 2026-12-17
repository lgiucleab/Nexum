//! Database schema as numbered migrations. Migration N moves the database
//! from `PRAGMA user_version` N-1 to N. Never edit a released migration:
//! add a new one, so existing databases upgrade cleanly.

/// Every migration, in order. Index 0 is migration 1.
pub const MIGRATIONS: &[&str] = &[
    // 1: the DESIGN.md §7 data model. Ids are UUIDv7 text, times are Unix
    // milliseconds, enums are snake_case text.
    r#"
    CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        client TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        config_dir TEXT,            -- NULL = the CLI's own default login
        created_at INTEGER NOT NULL
    );
    CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL REFERENCES accounts(id),
        client TEXT NOT NULL,
        title TEXT NOT NULL,
        model TEXT,
        mode TEXT NOT NULL,
        worktree_path TEXT,
        branch TEXT,
        cli_session_id TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (session_id, seq)
    );
    CREATE TABLE permission_rules (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        client TEXT NOT NULL,
        tool TEXT NOT NULL,
        pattern TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE usage_snapshots (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        ts INTEGER NOT NULL,
        status TEXT,
        five_hour_pct REAL,
        five_hour_resets_at INTEGER,
        seven_day_pct REAL,
        seven_day_resets_at INTEGER,
        cost_usd REAL
    );
    CREATE INDEX usage_by_account ON usage_snapshots (account_id, ts);
    CREATE TABLE layouts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        panes_json TEXT NOT NULL
    );
    CREATE TABLE queue_items (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL,
        run_after INTEGER,
        status TEXT NOT NULL
    );
    "#,
    // 2: per-session reasoning effort and permission mode (NULL = the CLI's default).
    r#"
    ALTER TABLE sessions ADD COLUMN effort TEXT;
    ALTER TABLE sessions ADD COLUMN permission_mode TEXT;
    "#,
    // 3: saved commands per project, and one layout per project.
    r#"
    CREATE TABLE commands (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        command TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX commands_by_project ON commands (project_id, created_at);
    CREATE UNIQUE INDEX layouts_by_project ON layouts (project_id);
    "#,
    // 4: OpenCode plugins installed through Nexum, per account. OpenCode has
    // no list command and Nexum never reads its config (it can hold keys).
    r#"
    CREATE TABLE market_installs (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        package TEXT NOT NULL,
        installed_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, package)
    );
    "#,
    // 5: sync-ready schema. `projects` is rebuilt (SQLite can't drop NOT NULL
    // in place) so `path` is nullable: a project synced from another device has
    // no folder here until the user picks one. The runner turns foreign keys
    // off around this, or dropping the old table would cascade-delete every
    // session, command and layout (sqlite.org/lang_altertable.html#otheralter).
    r#"
    CREATE TABLE projects_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT UNIQUE,           -- NULL = no folder chosen on this device
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO projects_new (id, name, path, created_at)
        SELECT id, name, path, created_at FROM projects;
    DROP TABLE projects;
    ALTER TABLE projects_new RENAME TO projects;
    ALTER TABLE accounts ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE accounts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;  -- deleted elsewhere, still used here
    ALTER TABLE sessions ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN origin_device TEXT;                 -- NULL = made on this device
    ALTER TABLE commands ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE layouts ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE sync_outbox (
        record_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        deleted INTEGER NOT NULL,
        queued_at INTEGER NOT NULL
    );
    CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Device private keys and the sign-in refresh token; the whole file is
    -- already SQLCipher-encrypted with its key in the OS secret store.
    CREATE TABLE sync_secrets (name TEXT PRIMARY KEY, value BLOB NOT NULL);
    "#,
    // 6: queued prompts, synced. The phase-1 placeholder table was never
    // written to, so it is replaced: an item now belongs to a session.
    r#"
    DROP TABLE queue_items;
    CREATE TABLE queue_items (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL,
        run_after INTEGER NOT NULL,
        window TEXT NOT NULL,           -- five_hour or seven_day: which reset it waits for
        origin_device TEXT,             -- NULL = queued on this device
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX queue_by_session ON queue_items (session_id);
    "#,
    // 7: cross-account. Both synced.
    r#"
    ALTER TABLE accounts ADD COLUMN icon TEXT;        -- NULL = the name's initial
    ALTER TABLE sessions ADD COLUMN handed_to TEXT;   -- the session this one was handed off to
    "#,
    // 8: agent teams. Device-only, not synced.
    r#"
    CREATE TABLE teams (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        auto INTEGER NOT NULL,
        max_rounds INTEGER NOT NULL,
        reviews INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE team_agents (
        team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        PRIMARY KEY (team_id, role)
    );
    CREATE TABLE team_handovers (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        from_role TEXT NOT NULL,
        to_role TEXT NOT NULL,
        text TEXT NOT NULL,
        with_diff INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (team_id, from_role)
    );
    "#,
    // 9: side chats. Synced. NULL = an ordinary chat; else the main chat it sits beside.
    r#"
    ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;
    "#,
    // 10: the chat menu. pinned, archived_at, section_id and nest_parent_id
    // are synced; unread, keep_awake and fork_from are this device's only.
    // section_id and nest_parent_id have no foreign key: a synced chat may
    // arrive before its section or its parent chat.
    r#"
    ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN archived_at INTEGER;      -- NULL = not archived
    ALTER TABLE sessions ADD COLUMN section_id TEXT;          -- NULL = no section
    ALTER TABLE sessions ADD COLUMN nest_parent_id TEXT;      -- NULL = not nested (not a side chat's parent)
    ALTER TABLE sessions ADD COLUMN keep_awake INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions ADD COLUMN fork_from TEXT;           -- a fork's source CLI conversation, until it starts
    CREATE TABLE sidebar_sections (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX sections_by_project ON sidebar_sections (project_id, position);
    "#,
    // 11: plugin sync (`market::synced`). Synced. One row per (client, item);
    // the id is derived from both, so every computer uses the same one.
    r#"
    CREATE TABLE synced_plugins (
        id TEXT PRIMARY KEY,
        client TEXT NOT NULL,
        item_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0
    );
    "#,
    // 12: device names (`sync::names`). Synced. The id is the device's id.
    r#"
    CREATE TABLE device_names (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        updated_at INTEGER NOT NULL DEFAULT 0
    );
    "#,
];

/// The schema version a fully migrated database has.
pub const LATEST: i64 = MIGRATIONS.len() as i64;
