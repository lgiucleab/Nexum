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
];

/// The schema version a fully migrated database has.
pub const LATEST: i64 = MIGRATIONS.len() as i64;
