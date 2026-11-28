export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Ordered, append-only list of schema migrations.
 * Never edit a released migration; add a new one instead.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'create_projects_and_settings',
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
        description TEXT CHECK (description IS NULL OR length(description) <= 1000),
        workspace_path TEXT NOT NULL CHECK (length(workspace_path) > 0),
        path_key TEXT NOT NULL UNIQUE CHECK (length(path_key) > 0),
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
        git_repository_root TEXT,
        is_git_repository INTEGER NOT NULL DEFAULT 0 CHECK (is_git_repository IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_opened_at TEXT,
        CHECK (is_git_repository = 1 OR git_repository_root IS NULL)
      ) STRICT;

      CREATE TABLE application_settings (
        key TEXT PRIMARY KEY NOT NULL CHECK (length(key) > 0),
        value TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 2,
    name: 'create_terminal_sessions',
    sql: `
      CREATE TABLE terminal_sessions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
        shell_id TEXT NOT NULL,
        shell_name TEXT NOT NULL,
        shell_path TEXT NOT NULL,
        cwd TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN
          ('CREATED', 'STARTING', 'RUNNING', 'EXITED', 'FAILED', 'TERMINATING', 'TERMINATED')),
        pid INTEGER,
        exit_code INTEGER,
        signal INTEGER,
        end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN
          ('exited', 'user', 'engine-shutdown', 'startup-failed', 'engine-lost')),
        failure_message TEXT,
        columns INTEGER NOT NULL CHECK (columns > 0),
        rows INTEGER NOT NULL CHECK (rows > 0),
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT
      ) STRICT;

      CREATE INDEX terminal_sessions_project ON terminal_sessions (project_id, created_at);
    `,
  },
  {
    version: 3,
    name: 'standalone_terminals_and_groups',
    // Rebuilds terminal_sessions: project association becomes optional (and is
    // cleared, not cascaded, when a project is removed), names are split into
    // automatic and custom ones, and terminals can belong to groups.
    // SDD-002 titles other than the generated "<shell>" / "<shell> N" were set by the
    // user, so they become custom names.
    // Per-project layouts are replaced by per-group layouts.
    sql: `
      CREATE TABLE terminal_groups (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        position INTEGER NOT NULL CHECK (position >= 0),
        collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE terminal_sessions_v3 (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        auto_title TEXT NOT NULL CHECK (length(auto_title) BETWEEN 1 AND 60),
        custom_title TEXT CHECK (custom_title IS NULL OR length(custom_title) BETWEEN 1 AND 60),
        group_id TEXT REFERENCES terminal_groups (id) ON DELETE SET NULL,
        group_position INTEGER NOT NULL DEFAULT 0 CHECK (group_position >= 0),
        shell_id TEXT NOT NULL,
        shell_name TEXT NOT NULL,
        shell_path TEXT NOT NULL,
        cwd TEXT NOT NULL,
        current_cwd TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN
          ('CREATED', 'STARTING', 'RUNNING', 'EXITED', 'FAILED', 'TERMINATING', 'TERMINATED')),
        pid INTEGER,
        exit_code INTEGER,
        signal INTEGER,
        end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN
          ('exited', 'user', 'engine-shutdown', 'startup-failed', 'engine-lost')),
        failure_message TEXT,
        columns INTEGER NOT NULL CHECK (columns > 0),
        rows INTEGER NOT NULL CHECK (rows > 0),
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT
      ) STRICT;

      INSERT INTO terminal_sessions_v3 (id, project_id, auto_title, custom_title, group_id,
        group_position, shell_id, shell_name, shell_path, cwd, current_cwd, status, pid,
        exit_code, signal, end_reason, failure_message, columns, rows, created_at, started_at,
        ended_at)
      SELECT id, project_id, substr(shell_name, 1, 60),
        CASE WHEN title = shell_name OR title GLOB shell_name || ' [0-9]*' THEN NULL
          ELSE title END,
        NULL,
        ROW_NUMBER() OVER (ORDER BY created_at) - 1, shell_id, shell_name, shell_path, cwd, cwd,
        status, pid, exit_code, signal, end_reason, failure_message, columns, rows, created_at,
        started_at, ended_at
      FROM terminal_sessions;

      DROP TABLE terminal_sessions;
      ALTER TABLE terminal_sessions_v3 RENAME TO terminal_sessions;
      CREATE INDEX terminal_sessions_project ON terminal_sessions (project_id);
      CREATE INDEX terminal_sessions_group ON terminal_sessions (group_id, group_position);

      DELETE FROM application_settings WHERE key LIKE 'terminal.layout.%';
    `,
  },
  {
    version: 4,
    name: 'create_atlas_sessions',
    // ATLAS Sessions (SDD-003 Milestone B). Additive: no existing table changes.
    // Removing a project clears the association (the Engine first converts its
    // sessions to standalone ones in the same directory). Dependencies reference
    // tasks of the same session through composite foreign keys.
    sql: `
      CREATE TABLE atlas_sessions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        objective TEXT NOT NULL CHECK (length(objective) BETWEEN 1 AND 4000),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        status TEXT NOT NULL CHECK (status IN ('DRAFT', 'READY', 'WAITING_EXECUTOR', 'RUNNING',
          'PAUSED', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED')),
        execution_profile TEXT NOT NULL
          CHECK (execution_profile IN ('ECONOMY', 'BALANCED', 'MAXIMUM')),
        constraints TEXT NOT NULL DEFAULT '[]'
          CHECK (json_valid(constraints) AND json_type(constraints) = 'array'),
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        ended_at TEXT,
        archived_at TEXT,
        CHECK (project_id IS NULL OR workspace_path IS NULL),
        CHECK (completed_at IS NULL OR status = 'COMPLETED'),
        CHECK (archived_at IS NULL OR status IN ('COMPLETED', 'FAILED', 'CANCELLED'))
      ) STRICT;

      CREATE INDEX atlas_sessions_status ON atlas_sessions (status);
      CREATE INDEX atlas_sessions_project ON atlas_sessions (project_id);

      CREATE TABLE session_tasks (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        session_id TEXT NOT NULL REFERENCES atlas_sessions (id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
        status TEXT NOT NULL CHECK (status IN
          ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED')),
        assigned_agent_id TEXT,
        validation_criteria TEXT NOT NULL DEFAULT '[]'
          CHECK (json_valid(validation_criteria) AND json_type(validation_criteria) = 'array'),
        position INTEGER NOT NULL CHECK (position >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (session_id, id)
      ) STRICT;

      CREATE INDEX session_tasks_session ON session_tasks (session_id, position);

      CREATE TABLE session_task_dependencies (
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        depends_on_task_id TEXT NOT NULL,
        PRIMARY KEY (task_id, depends_on_task_id),
        FOREIGN KEY (session_id, task_id)
          REFERENCES session_tasks (session_id, id) ON DELETE CASCADE,
        FOREIGN KEY (session_id, depends_on_task_id)
          REFERENCES session_tasks (session_id, id) ON DELETE RESTRICT,
        CHECK (task_id <> depends_on_task_id)
      ) STRICT;

      CREATE INDEX session_task_dependencies_target
        ON session_task_dependencies (session_id, depends_on_task_id);

      CREATE TABLE session_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES atlas_sessions (id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 64),
        occurred_at TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}'
          CHECK (json_valid(metadata) AND json_type(metadata) = 'object')
      ) STRICT;

      CREATE INDEX session_events_session ON session_events (session_id, id);

      CREATE TABLE session_approvals (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        session_id TEXT NOT NULL REFERENCES atlas_sessions (id) ON DELETE CASCADE,
        task_id TEXT REFERENCES session_tasks (id) ON DELETE SET NULL,
        summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
        requested_at TEXT NOT NULL,
        resolved_at TEXT
      ) STRICT;

      CREATE INDEX session_approvals_session ON session_approvals (session_id, status);
    `,
  },
  {
    version: 5,
    name: 'create_shared_context',
    // Shared Context (SDD-005 Milestone A). Additive: no existing table changes.
    // Records belong to a project or to a repository root (never both); global
    // entries belong to neither. Removing a project converts its records to the
    // project's directory first (Engine), like ATLAS Sessions.
    sql: `
      CREATE TABLE context_tasks (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        objective TEXT NOT NULL CHECK (length(objective) BETWEEN 1 AND 4000),
        status TEXT NOT NULL CHECK (status IN ('open', 'done', 'abandoned')),
        base_commit TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (project_id IS NULL OR workspace_path IS NULL)
      ) STRICT;
      CREATE INDEX context_tasks_owner ON context_tasks (project_id, workspace_path, status);

      CREATE TABLE ai_sessions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex', 'external')),
        capture_mode TEXT NOT NULL CHECK (capture_mode IN ('managed', 'attached')),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE SET NULL,
        terminal_id TEXT,
        handoff_id TEXT,
        start_commit TEXT,
        status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
        started_at TEXT NOT NULL,
        ended_at TEXT,
        CHECK (project_id IS NULL OR workspace_path IS NULL),
        CHECK ((status = 'ended') = (ended_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX ai_sessions_owner ON ai_sessions (project_id, workspace_path, started_at);
      CREATE INDEX ai_sessions_terminal ON ai_sessions (terminal_id, status);

      CREATE TABLE context_entries (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        scope TEXT NOT NULL
          CHECK (scope IN ('global', 'project', 'workspace', 'task', 'session', 'agent')),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE CASCADE,
        session_id TEXT REFERENCES ai_sessions (id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        body TEXT NOT NULL CHECK (length(body) <= 20000),
        status TEXT NOT NULL CHECK (status IN ('active', 'obsolete')),
        verification TEXT NOT NULL CHECK (verification IN ('verified', 'user', 'observed')),
        source_kind TEXT NOT NULL,
        source_ref TEXT,
        recorded_by TEXT NOT NULL,
        refs TEXT NOT NULL DEFAULT '{"files":[],"commit":null}' CHECK (json_valid(refs)),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (project_id IS NULL OR workspace_path IS NULL),
        CHECK ((scope = 'global') = (project_id IS NULL AND workspace_path IS NULL))
      ) STRICT;
      CREATE INDEX context_entries_owner
        ON context_entries (project_id, workspace_path, status, updated_at);
      CREATE INDEX context_entries_task ON context_entries (task_id);
      CREATE INDEX context_entries_session ON context_entries (session_id);

      CREATE TABLE context_revisions (
        entry_id TEXT NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL,
        verification TEXT NOT NULL,
        status TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        changed_by TEXT NOT NULL,
        reason TEXT,
        PRIMARY KEY (entry_id, revision)
      ) STRICT;

      -- Full-text index of entry titles and bodies, kept in sync by the repository.
      CREATE VIRTUAL TABLE context_search USING fts5 (entry_id UNINDEXED, title, body);

      CREATE TABLE context_decisions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE SET NULL,
        question TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 500),
        decision TEXT NOT NULL CHECK (length(decision) BETWEEN 1 AND 2000),
        alternatives TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(alternatives)),
        reasoning TEXT NOT NULL DEFAULT '',
        evidence TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence)),
        affected TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected)),
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'REJECTED')),
        superseded_by TEXT REFERENCES context_decisions (id) ON DELETE SET NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (project_id IS NULL OR workspace_path IS NULL),
        CHECK (project_id IS NOT NULL OR workspace_path IS NOT NULL)
      ) STRICT;
      CREATE INDEX context_decisions_owner
        ON context_decisions (project_id, workspace_path, status);

      CREATE TABLE context_handoffs (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE SET NULL,
        source_session_id TEXT REFERENCES ai_sessions (id) ON DELETE SET NULL,
        target_provider TEXT CHECK (target_provider IS NULL OR target_provider IN ('claude', 'codex')),
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        source_revision TEXT,
        created_at TEXT NOT NULL,
        CHECK (project_id IS NULL OR workspace_path IS NULL)
      ) STRICT;
      CREATE INDEX context_handoffs_owner ON context_handoffs (project_id, workspace_path, created_at);

      CREATE TABLE context_snapshots (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE SET NULL,
        markdown TEXT NOT NULL,
        head TEXT,
        created_at TEXT NOT NULL,
        CHECK (project_id IS NULL OR workspace_path IS NULL)
      ) STRICT;
    `,
  },
  {
    version: 6,
    name: 'context_retrieval',
    // Context retrieval (SDD-006 Milestone A). Additive: new columns with defaults and
    // a table of reconciliation runs. Existing rows keep their meaning.
    sql: `
      ALTER TABLE context_entries
        ADD COLUMN required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1));
      ALTER TABLE context_tasks ADD COLUMN base_branch TEXT;
      ALTER TABLE context_tasks ADD COLUMN budget_tokens INTEGER
        CHECK (budget_tokens IS NULL OR budget_tokens BETWEEN 500 AND 32000);

      CREATE TABLE context_reconciliations (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        at TEXT NOT NULL,
        head TEXT,
        branch TEXT,
        stale INTEGER NOT NULL CHECK (stale >= 0),
        conflicts INTEGER NOT NULL CHECK (conflicts >= 0),
        duplicates INTEGER NOT NULL CHECK (duplicates >= 0),
        CHECK (project_id IS NULL OR workspace_path IS NULL)
      ) STRICT;
      CREATE INDEX context_reconciliations_owner
        ON context_reconciliations (project_id, workspace_path, at);
    `,
  },
  {
    version: 7,
    name: 'git_operation_log',
    // Persistent Git operation log (PLAN-016). Additive. Repository roots are stored
    // as text (not projects): the log outlives project registrations.
    sql: `
      CREATE TABLE git_operation_log (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        repository_root TEXT NOT NULL CHECK (length(repository_root) > 0),
        kind TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
        started_at TEXT NOT NULL,
        finished_at TEXT,
        summary TEXT,
        error TEXT CHECK (error IS NULL OR json_valid(error)),
        steps TEXT CHECK (steps IS NULL OR json_valid(steps))
      ) STRICT;
      CREATE INDEX git_operation_log_started ON git_operation_log (started_at);
      CREATE INDEX git_operation_log_repository
        ON git_operation_log (repository_root, started_at);

      CREATE TABLE git_command_log (
        operation_id TEXT NOT NULL REFERENCES git_operation_log (id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        args TEXT NOT NULL CHECK (json_valid(args)),
        started_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        exit_code INTEGER,
        outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'cancelled')),
        stdout TEXT,
        stderr TEXT,
        truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
        PRIMARY KEY (operation_id, sequence)
      ) STRICT;
    `,
  },
  {
    version: 8,
    name: 'skills_hub',
    // Skills Hub (SDD-006 Milestone B). Additive. Skills are not tied to projects:
    // project ids appear only as assignment targets and are removed with the project.
    sql: `
      CREATE TABLE skills (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        description TEXT NOT NULL DEFAULT '',
        dir_name TEXT NOT NULL UNIQUE CHECK (length(dir_name) BETWEEN 1 AND 64),
        version TEXT NOT NULL,
        current_sequence INTEGER NOT NULL CHECK (current_sequence >= 1),
        source_kind TEXT NOT NULL
          CHECK (source_kind IN ('claude', 'codex', 'path', 'template', 'atlas')),
        source_path TEXT,
        template_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        validation TEXT NOT NULL CHECK (json_valid(validation)),
        storage_path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE skill_versions (
        skill_id TEXT NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        version TEXT NOT NULL,
        content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        files TEXT NOT NULL CHECK (json_valid(files)),
        validation TEXT NOT NULL CHECK (json_valid(validation)),
        skill_md TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        note TEXT,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (skill_id, sequence)
      ) STRICT;

      CREATE TABLE skill_assignments (
        skill_id TEXT NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
        scope TEXT NOT NULL CHECK (scope IN ('project', 'provider', 'role', 'session')),
        target TEXT NOT NULL CHECK (length(target) BETWEEN 1 AND 200),
        effect TEXT NOT NULL CHECK (effect IN ('enable', 'disable')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (skill_id, scope, target)
      ) STRICT;
      CREATE INDEX skill_assignments_target ON skill_assignments (scope, target);

      CREATE TABLE skill_sources (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        path TEXT NOT NULL UNIQUE CHECK (length(path) > 0),
        kind TEXT NOT NULL CHECK (kind IN ('claude', 'codex', 'path')),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        added_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE skill_sync_batches (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        target_path TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        rolled_back_at TEXT,
        changes INTEGER NOT NULL CHECK (changes >= 0)
      ) STRICT;
      CREATE INDEX skill_sync_batches_provider ON skill_sync_batches (provider, applied_at);

      CREATE TABLE skill_sync_changes (
        batch_id TEXT NOT NULL REFERENCES skill_sync_batches (id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 0),
        skill_id TEXT,
        dir_name TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('create', 'update', 'remove')),
        target_path TEXT NOT NULL,
        backup_path TEXT,
        PRIMARY KEY (batch_id, position)
      ) STRICT;
    `,
  },
  {
    version: 9,
    name: 'usage_profiles',
    // Account profiles and usage observations (SDD-008 Milestone B). Additive. Profiles
    // are provider configuration directories; no credential is stored here.
    sql: `
      CREATE TABLE usage_profiles (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
        directory TEXT NOT NULL CHECK (length(directory) > 0),
        origin TEXT NOT NULL CHECK (origin IN ('detected', 'added')),
        status TEXT NOT NULL
          CHECK (status IN ('CONNECTED', 'DISCONNECTED', 'AUTH_REQUIRED', 'LIMITED', 'UNKNOWN')),
        plan TEXT,
        status_line_enabled INTEGER NOT NULL DEFAULT 1 CHECK (status_line_enabled IN (0, 1)),
        hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT,
        last_sync_at TEXT,
        last_error TEXT CHECK (last_error IS NULL OR json_valid(last_error)),
        UNIQUE (provider, directory)
      ) STRICT;

      -- Cumulative snapshots of provider limit windows.
      CREATE TABLE usage_window_snapshots (
        profile_id TEXT NOT NULL REFERENCES usage_profiles (id) ON DELETE CASCADE,
        window_key TEXT NOT NULL CHECK (length(window_key) BETWEEN 1 AND 200),
        kind TEXT NOT NULL CHECK (kind IN ('session', 'weekly', 'other')),
        label TEXT NOT NULL,
        used_percent REAL NOT NULL CHECK (used_percent BETWEEN 0 AND 100),
        window_minutes INTEGER,
        resets_at TEXT,
        observed_at TEXT NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (profile_id, window_key, observed_at)
      ) STRICT;

      -- Daily totals: provider reports replace a day, ATLAS increments add to it.
      CREATE TABLE usage_daily (
        profile_id TEXT NOT NULL REFERENCES usage_profiles (id) ON DELETE CASCADE,
        date TEXT NOT NULL CHECK (length(date) = 10),
        metric TEXT NOT NULL,
        source TEXT NOT NULL,
        unit TEXT NOT NULL,
        is_estimated INTEGER NOT NULL CHECK (is_estimated IN (0, 1)),
        value REAL NOT NULL CHECK (value >= 0),
        PRIMARY KEY (profile_id, date, metric, source)
      ) STRICT;

      -- Last cumulative value per session, so repeated snapshots are counted once.
      CREATE TABLE usage_session_progress (
        profile_id TEXT NOT NULL REFERENCES usage_profiles (id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        metric TEXT NOT NULL,
        value REAL NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (profile_id, session_id, metric)
      ) STRICT;
    `,
  },
  {
    version: 10,
    name: 'preflight',
    // Preflight workspaces, authorizations and run history (SDD-007 Milestone A).
    // Additive. Output logs live in files; no secret is stored here.
    sql: `
      CREATE TABLE preflight_workspaces (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        path TEXT NOT NULL UNIQUE CHECK (length(path) > 0),
        project_id TEXT,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        config TEXT NOT NULL CHECK (json_valid(config)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- Check definitions the user authorized to run (digest of what runs).
      CREATE TABLE preflight_authorizations (
        workspace_id TEXT NOT NULL REFERENCES preflight_workspaces (id) ON DELETE CASCADE,
        check_id TEXT NOT NULL,
        digest TEXT NOT NULL CHECK (length(digest) = 64),
        authorized_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, check_id, digest)
      ) STRICT;

      CREATE TABLE preflight_runs (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        workspace_id TEXT NOT NULL REFERENCES preflight_workspaces (id) ON DELETE CASCADE,
        project_id TEXT,
        workspace_path TEXT NOT NULL,
        profile_id TEXT,
        profile_name TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('RUNNING', 'PASSED', 'FAILED', 'INCOMPLETE', 'CANCELLED')),
        required_outcome TEXT NOT NULL
          CHECK (required_outcome IN ('PASSED', 'FAILED', 'INCOMPLETE', 'NONE')),
        source_revision TEXT,
        branch TEXT,
        source_fingerprint TEXT,
        source_changed INTEGER NOT NULL DEFAULT 0 CHECK (source_changed IN (0, 1)),
        retry_of TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        -- Check results in run order (a JSON array of PreflightCheckResult).
        results TEXT NOT NULL CHECK (json_valid(results))
      ) STRICT;
      CREATE INDEX preflight_runs_workspace ON preflight_runs (workspace_id, started_at);
    `,
  },
  {
    version: 11,
    name: 'notifications',
    // Notification center history (SDD-009 Milestone A). Additive. Only short summaries
    // are stored: never command output.
    sql: `
      CREATE TABLE notifications (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        type TEXT NOT NULL
          CHECK (type IN ('INFO', 'SUCCESS', 'WARNING', 'ERROR', 'ACTION_REQUIRED')),
        category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 40),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
        message TEXT NOT NULL CHECK (length(message) <= 500),
        project_id TEXT,
        source_name TEXT,
        session_id TEXT,
        task_id TEXT,
        -- A validated internal destination (JSON), or NULL.
        action TEXT CHECK (action IS NULL OR json_valid(action)),
        read_at TEXT,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX notifications_created ON notifications (created_at);
      CREATE INDEX notifications_unread ON notifications (read_at, created_at);
    `,
  },
  {
    version: 12,
    name: 'project_notes',
    // Project Hub notes (SDD-010 Milestone A). Additive. A note of a project removed from
    // the registry keeps its folder and becomes a workspace note (PLAN-032 Q2).
    sql: `
      CREATE TABLE notes (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        content TEXT NOT NULL CHECK (length(content) <= 200000),
        category TEXT CHECK (category IS NULL OR length(category) BETWEEN 1 AND 60),
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        -- A project note always knows its folder; a global note has neither.
        CHECK (project_id IS NULL OR workspace_path IS NOT NULL)
      ) STRICT;
      CREATE INDEX notes_project ON notes (project_id, archived, pinned, updated_at);
      CREATE INDEX notes_workspace ON notes (workspace_path, archived, pinned, updated_at);
      CREATE VIRTUAL TABLE notes_search USING fts5 (note_id UNINDEXED, title, content);
      -- Project notes follow the project when its folder changes.
      CREATE TRIGGER notes_follow_project_folder AFTER UPDATE OF workspace_path ON projects
      BEGIN
        UPDATE notes SET workspace_path = NEW.workspace_path WHERE project_id = NEW.id;
      END;
    `,
  },
  {
    version: 13,
    name: 'background_jobs',
    // Background jobs, their attempts and status history (SDD-012 Milestone A). Additive.
    // Output logs live in files; the payload holds what the user asked to run.
    sql: `
      CREATE TABLE background_jobs (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        type TEXT NOT NULL CHECK (type IN
          ('COMMAND', 'GIT', 'PREFLIGHT', 'AGENT', 'ATLAS_SESSION', 'INTEGRATION')),
        status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'WAITING_APPROVAL',
          'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED')),
        priority TEXT NOT NULL CHECK (priority IN ('LOW', 'NORMAL', 'HIGH')),
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        session_id TEXT,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
        description TEXT CHECK (description IS NULL OR length(description) <= 500),
        origin TEXT NOT NULL CHECK (origin IN ('desktop', 'cli')),
        payload TEXT NOT NULL CHECK (json_valid(payload)),
        progress TEXT NOT NULL CHECK (json_valid(progress)),
        retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
        max_retries INTEGER NOT NULL DEFAULT 0 CHECK (max_retries >= 0),
        execution_reference TEXT
          CHECK (execution_reference IS NULL OR json_valid(execution_reference)),
        error_summary TEXT CHECK (error_summary IS NULL OR length(error_summary) <= 500),
        exit_code INTEGER,
        cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
        created_at TEXT NOT NULL,
        queued_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      ) STRICT;
      CREATE INDEX background_jobs_status ON background_jobs (status, queued_at);
      CREATE INDEX background_jobs_project ON background_jobs (project_id, created_at);
      CREATE INDEX background_jobs_created ON background_jobs (created_at);

      -- One row per run of a job: the first run and every retry.
      CREATE TABLE background_job_attempts (
        job_id TEXT NOT NULL REFERENCES background_jobs (id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL CHECK (attempt >= 1),
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        exit_code INTEGER,
        error_summary TEXT,
        execution_reference TEXT
          CHECK (execution_reference IS NULL OR json_valid(execution_reference)),
        PRIMARY KEY (job_id, attempt)
      ) STRICT;

      CREATE TABLE background_job_status_history (
        id INTEGER PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES background_jobs (id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        at TEXT NOT NULL,
        detail TEXT
      ) STRICT;
      CREATE INDEX background_job_status_history_job ON background_job_status_history (job_id, id);
    `,
  },
  {
    version: 14,
    name: 'http_workbench',
    // API Workbench collections, requests, history and saved responses (SDD-014 Milestone A).
    // Additive. Definitions never hold secret values (PLAN-042 Q1); history keeps no bodies.
    sql: `
      CREATE TABLE http_collections (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
        scope TEXT NOT NULL CHECK (scope IN ('global', 'project', 'shared')),
        -- A project collection whose project was removed keeps its scope and is listed
        -- only among all collections, never in another project.
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        cookie_jar INTEGER NOT NULL DEFAULT 1 CHECK (cookie_jar IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (scope = 'project' OR project_id IS NULL)
      ) STRICT;
      CREATE INDEX http_collections_project ON http_collections (project_id);

      -- Projects a shared collection is shown in.
      CREATE TABLE http_collection_projects (
        collection_id TEXT NOT NULL REFERENCES http_collections (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        PRIMARY KEY (collection_id, project_id)
      ) STRICT;
      CREATE INDEX http_collection_projects_project ON http_collection_projects (project_id);

      CREATE TABLE http_folders (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        collection_id TEXT NOT NULL REFERENCES http_collections (id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES http_folders (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        position INTEGER NOT NULL CHECK (position >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX http_folders_collection ON http_folders (collection_id, parent_id, position);

      CREATE TABLE http_requests (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        collection_id TEXT NOT NULL REFERENCES http_collections (id) ON DELETE CASCADE,
        folder_id TEXT REFERENCES http_folders (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        position INTEGER NOT NULL CHECK (position >= 0),
        method TEXT NOT NULL CHECK (length(method) BETWEEN 1 AND 32),
        url TEXT NOT NULL CHECK (length(url) <= 16000),
        definition TEXT NOT NULL CHECK (json_valid(definition)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX http_requests_collection ON http_requests (collection_id, folder_id, position);

      CREATE TABLE http_history (
        id INTEGER PRIMARY KEY,
        request_id TEXT REFERENCES http_requests (id) ON DELETE SET NULL,
        collection_id TEXT REFERENCES http_collections (id) ON DELETE SET NULL,
        method TEXT NOT NULL,
        url TEXT NOT NULL CHECK (length(url) <= 2000),
        status INTEGER,
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        response_bytes INTEGER,
        error_code TEXT,
        error_summary TEXT CHECK (error_summary IS NULL OR length(error_summary) <= 500),
        executed_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX http_history_request ON http_history (request_id, id);

      -- Responses saved on request, without credentials or cookies.
      CREATE TABLE http_snapshots (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        request_id TEXT REFERENCES http_requests (id) ON DELETE SET NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        status INTEGER NOT NULL,
        status_text TEXT NOT NULL,
        headers TEXT NOT NULL CHECK (json_valid(headers)),
        content_type TEXT,
        body_kind TEXT NOT NULL,
        body TEXT CHECK (body IS NULL OR length(CAST(body AS BLOB)) <= 2097152),
        body_truncated INTEGER NOT NULL CHECK (body_truncated IN (0, 1)),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX http_snapshots_request ON http_snapshots (request_id, created_at);
    `,
  },
  {
    version: 15,
    name: 'extensions',
    // Installed VS Code-compatible extensions, project overrides and diagnostics
    // (SDD-015 Milestone A). Additive. Package files live under <data>/extensions.
    sql: `
      CREATE TABLE extensions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 3 AND 257 AND id = lower(id)),
        namespace TEXT NOT NULL CHECK (length(namespace) BETWEEN 1 AND 128),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
        display_name TEXT NOT NULL CHECK (length(display_name) <= 200),
        description TEXT NOT NULL CHECK (length(description) <= 2000),
        version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 64),
        platform TEXT NOT NULL CHECK (length(platform) BETWEEN 1 AND 32),
        license TEXT CHECK (license IS NULL OR length(license) <= 200),
        -- The checked manifest subset ATLAS reads (supported contributions only).
        manifest TEXT NOT NULL CHECK (json_valid(manifest) AND length(manifest) <= 4194304),
        compatibility TEXT NOT NULL CHECK (json_valid(compatibility)),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
        installed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- Enabled or disabled in one project, overriding the global switch.
      CREATE TABLE extension_project_states (
        extension_id TEXT NOT NULL REFERENCES extensions (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        PRIMARY KEY (extension_id, project_id)
      ) STRICT;
      CREATE INDEX extension_project_states_project ON extension_project_states (project_id);

      -- Installation errors and contributions the editor could not apply; not linked to
      -- extensions so a failed first install keeps its error.
      CREATE TABLE extension_diagnostics (
        id INTEGER PRIMARY KEY,
        extension_id TEXT NOT NULL CHECK (length(extension_id) BETWEEN 3 AND 257),
        level TEXT NOT NULL CHECK (level IN ('error', 'warning', 'info')),
        code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 64),
        message TEXT NOT NULL CHECK (length(message) <= 1000),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX extension_diagnostics_extension ON extension_diagnostics (extension_id, id);
    `,
  },
  {
    version: 16,
    name: 'usage_ai_sessions',
    // Estimated cost per AI CLI session (Task E01.1). Additive. A session's cost is kept as
    // the total of earlier counter runs (`cost_base_usd`) plus the latest cumulative value
    // of the current run, so restarts never count the same amount twice.
    sql: `
      CREATE TABLE usage_ai_sessions (
        profile_id TEXT NOT NULL REFERENCES usage_profiles (id) ON DELETE CASCADE,
        session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 200),
        provider_id TEXT NOT NULL,
        model TEXT CHECK (model IS NULL OR length(model) <= 200),
        cost_base_usd REAL NOT NULL DEFAULT 0 CHECK (cost_base_usd >= 0),
        cost_run_usd REAL CHECK (cost_run_usd IS NULL OR cost_run_usd >= 0),
        billing TEXT NOT NULL CHECK (billing IN ('SUBSCRIPTION', 'API', 'UNKNOWN')),
        source TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (profile_id, session_id)
      ) STRICT;
      CREATE INDEX usage_ai_sessions_recent ON usage_ai_sessions (profile_id, updated_at);
    `,
  },
  {
    version: 17,
    name: 'project_git_monitoring',
    // Per-project Git monitoring and last known status (SDD-024 Task 01). Additive. Existing
    // projects keep being monitored (DEFAULT 1). The snapshot keeps counts and branch names
    // only: no identity, file names or file contents. Error columns describe the last failed
    // refresh and never replace the last successful snapshot.
    sql: `
      ALTER TABLE projects ADD COLUMN git_monitoring_enabled INTEGER NOT NULL DEFAULT 1
        CHECK (git_monitoring_enabled IN (0, 1));

      CREATE TABLE project_git_snapshots (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        state TEXT CHECK (state IS NULL OR state IN ('repository', 'not-repository')),
        branch TEXT CHECK (branch IS NULL OR length(branch) <= 1000),
        detached_head INTEGER NOT NULL DEFAULT 0 CHECK (detached_head IN (0, 1)),
        unborn_head INTEGER NOT NULL DEFAULT 0 CHECK (unborn_head IN (0, 1)),
        upstream TEXT CHECK (upstream IS NULL OR length(upstream) <= 1000),
        ahead INTEGER CHECK (ahead IS NULL OR ahead >= 0),
        behind INTEGER CHECK (behind IS NULL OR behind >= 0),
        upstream_gone INTEGER NOT NULL DEFAULT 0 CHECK (upstream_gone IN (0, 1)),
        changes TEXT CHECK (changes IS NULL OR json_valid(changes)),
        refreshed_at TEXT,
        error_reason TEXT CHECK (error_reason IS NULL OR length(error_reason) <= 64),
        error_at TEXT,
        CHECK ((state IS NULL) = (refreshed_at IS NULL))
      ) STRICT;
    `,
  },
  {
    version: 18,
    name: 'project_git_pending_commits',
    // Commits not pushed to the upstream (SDD-024 Task 02). Additive. Stored with the status
    // snapshot in the same row and write, so a list always belongs to the stored branch,
    // HEAD commit and upstream. At most 50 commits: hash, subject, author name and date.
    sql: `
      ALTER TABLE project_git_snapshots ADD COLUMN head_oid TEXT
        CHECK (head_oid IS NULL OR length(head_oid) IN (40, 64));
      ALTER TABLE project_git_snapshots ADD COLUMN pending TEXT
        CHECK (pending IS NULL OR (json_valid(pending) AND length(pending) <= 262144));
    `,
  },
  {
    version: 19,
    name: 'terminal_activities',
    // Tracked operations of terminals and whether their result was reviewed (SDD-023 Task
    // A02). Additive. Removed with their terminal. RUNNING rows are never trusted after a
    // restart: the Engine records them as INTERRUPTED when it loads them.
    sql: `
      CREATE TABLE terminal_activities (
        terminal_id TEXT NOT NULL REFERENCES terminal_sessions (id) ON DELETE CASCADE,
        ref TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 200),
        kind TEXT NOT NULL CHECK (kind IN ('ai')),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        state TEXT NOT NULL
          CHECK (state IN ('RUNNING', 'ATTENTION_REQUIRED', 'FAILED', 'INTERRUPTED')),
        started_at TEXT,
        finished_at TEXT,
        exit_code INTEGER,
        acknowledged_at TEXT,
        context_session_id TEXT CHECK (context_session_id IS NULL OR length(context_session_id) <= 64),
        PRIMARY KEY (terminal_id, ref)
      ) STRICT;
    `,
  },
  {
    version: 20,
    name: 'task_executions',
    // Explicit runs of shared-context tasks by an AI provider in a terminal (SDD-025 Task
    // 02). Additive. Removed with their task. `request_id` is unique, so a repeated
    // confirmation never creates a second run. The terminal is not a foreign key: history
    // outlives removed terminals. Active rows are never trusted after a restart.
    sql: `
      CREATE TABLE task_executions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        request_id TEXT NOT NULL UNIQUE CHECK (length(request_id) = 36),
        task_id TEXT NOT NULL REFERENCES context_tasks (id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        mode TEXT NOT NULL CHECK (mode IN ('new-terminal', 'existing-terminal')),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        profile_id TEXT CHECK (profile_id IS NULL OR length(profile_id) = 36),
        profile_name TEXT CHECK (profile_name IS NULL OR length(profile_name) <= 200),
        terminal_id TEXT NOT NULL CHECK (length(terminal_id) = 36),
        terminal_title TEXT NOT NULL CHECK (length(terminal_title) <= 200),
        ai_session_id TEXT CHECK (ai_session_id IS NULL OR length(ai_session_id) = 36),
        run_ref TEXT CHECK (run_ref IS NULL OR length(run_ref) BETWEEN 1 AND 200),
        status TEXT NOT NULL CHECK (status IN ('LAUNCHING', 'RUNNING', 'UNTRACKED',
          'REVIEW_REQUIRED', 'FAILED', 'INTERRUPTED', 'CANCELLED')),
        exit_code INTEGER,
        end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN ('exit-code',
          'launch-failed', 'terminal-ended', 'engine-restart', 'cancelled')),
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT,
        cancel_requested_at TEXT,
        reviewed_at TEXT,
        CHECK (project_id IS NULL OR workspace_path IS NULL)
      ) STRICT;
      CREATE INDEX task_executions_task ON task_executions (task_id, created_at);
      CREATE INDEX task_executions_active ON task_executions (status)
        WHERE status IN ('LAUNCHING', 'RUNNING');
      CREATE INDEX task_executions_terminal ON task_executions (terminal_id);
    `,
  },
  {
    version: 21,
    name: 'project_audits',
    // AI project audits and their validated findings (SDD-026 Task 01). Additive. Removed
    // with their project. `config` holds what the user chose (categories, scope, read-only
    // mode) and `result` what the audit produced; both are JSON written by the Engine.
    // QUEUED and RUNNING rows are never trusted after a restart: they become INTERRUPTED.
    sql: `
      CREATE TABLE project_audits (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        job_id TEXT CHECK (job_id IS NULL OR length(job_id) = 36),
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        profile_id TEXT CHECK (profile_id IS NULL OR length(profile_id) = 36),
        profile_name TEXT CHECK (profile_name IS NULL OR length(profile_name) <= 200),
        status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED',
          'CANCELLED', 'INTERRUPTED')),
        config TEXT NOT NULL CHECK (json_valid(config) AND length(config) <= 262144),
        result TEXT NOT NULL CHECK (json_valid(result) AND length(result) <= 262144),
        error_summary TEXT CHECK (error_summary IS NULL OR length(error_summary) <= 500),
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      ) STRICT;
      CREATE INDEX project_audits_project ON project_audits (project_id, created_at);
      CREATE INDEX project_audits_active ON project_audits (status)
        WHERE status IN ('QUEUED', 'RUNNING');
      CREATE TABLE project_audit_findings (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        audit_id TEXT NOT NULL REFERENCES project_audits (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL CHECK (length(project_id) = 36),
        ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
        category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 40),
        severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW',
          'INFORMATIONAL')),
        validation TEXT NOT NULL
          CHECK (validation IN ('evidence-located', 'needs-review', 'invalid')),
        data TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 131072),
        UNIQUE (audit_id, ordinal)
      ) STRICT;
      CREATE INDEX project_audit_findings_fingerprint
        ON project_audit_findings (project_id, fingerprint);
    `,
  },
  {
    version: 22,
    name: 'team_executions',
    // Approved "Execute with ATLAS" plans and their progress (SDD-026 Task 02). Additive.
    // Removed with their task. `request_id` is unique, so a repeated approval never starts
    // a second team. `data` holds the plan, stages and summary as JSON written by the
    // Engine; the columns are what the Engine looks up. Active rows are never trusted after
    // a restart: the Engine pauses them.
    sql: `
      CREATE TABLE team_executions (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        request_id TEXT NOT NULL UNIQUE CHECK (length(request_id) = 36),
        task_id TEXT NOT NULL REFERENCES context_tasks (id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects (id) ON DELETE SET NULL,
        workspace_path TEXT CHECK (workspace_path IS NULL OR length(workspace_path) > 0),
        status TEXT NOT NULL
          CHECK (status IN ('RUNNING', 'PAUSED', 'CHECKING', 'REVIEW_REQUIRED', 'CANCELLED')),
        data TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 262144),
        approved_at TEXT NOT NULL,
        finished_at TEXT
      ) STRICT;
      CREATE INDEX team_executions_task ON team_executions (task_id, approved_at);
      CREATE INDEX team_executions_active ON team_executions (status)
        WHERE status IN ('RUNNING', 'PAUSED', 'CHECKING');
    `,
  },
  {
    version: 23,
    name: 'audit_finding_decisions',
    // Decisions about audit findings, remembered by fingerprint across audits (SDD-026
    // Task 01 Milestone B). Additive. One decision per project and fingerprint; the
    // latest replaces the previous one. Removed with the project; a removed task only
    // clears its link, so a new task can be created for the finding.
    sql: `
      CREATE TABLE audit_finding_decisions (
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
        decision TEXT NOT NULL
          CHECK (decision IN ('APPROVED', 'REJECTED', 'DEFERRED', 'RESOLVED', 'NEEDS_REVIEW')),
        note TEXT CHECK (note IS NULL OR length(note) <= 500),
        task_id TEXT REFERENCES context_tasks (id) ON DELETE SET NULL,
        audit_id TEXT NOT NULL CHECK (length(audit_id) = 36),
        finding_id TEXT NOT NULL CHECK (length(finding_id) = 36),
        decided_at TEXT NOT NULL,
        PRIMARY KEY (project_id, fingerprint)
      ) STRICT;
    `,
  },
  {
    version: 24,
    name: 'hosting_accounts_and_remotes',
    // Pull Request Center repositories and hosting accounts (SDD-024 Task 04 Milestone A).
    // Additive. Metadata only: tokens are encrypted by the main process in their own files
    // and never stored here (FR-020). Remotes go with their project; a removed account
    // clears manual choices pointing at it and its access results.
    sql: `
      CREATE TABLE hosting_accounts (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        provider TEXT NOT NULL CHECK (provider IN ('GITHUB', 'BITBUCKET')),
        label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
        email TEXT CHECK (email IS NULL OR length(email) <= 254),
        login TEXT CHECK (login IS NULL OR length(login) <= 255),
        display_name TEXT CHECK (display_name IS NULL OR length(display_name) <= 255),
        ssh_aliases TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(ssh_aliases)),
        state TEXT NOT NULL,
        state_message TEXT CHECK (state_message IS NULL OR length(state_message) <= 300),
        checked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE hosting_remotes (
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        remote_name TEXT NOT NULL CHECK (length(remote_name) BETWEEN 1 AND 255),
        remote_url TEXT NOT NULL CHECK (length(remote_url) <= 2048),
        kind TEXT NOT NULL
          CHECK (kind IN ('SUPPORTED', 'UNRESOLVED_ALIAS', 'UNSUPPORTED_HOST', 'INVALID_URL')),
        provider TEXT CHECK (provider IS NULL OR provider IN ('GITHUB', 'BITBUCKET')),
        ssh_alias TEXT,
        host TEXT,
        owner TEXT,
        name TEXT,
        repository_key TEXT,
        manual_account_id TEXT REFERENCES hosting_accounts (id) ON DELETE SET NULL,
        removed_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, remote_name)
      ) STRICT;
      CREATE INDEX hosting_remotes_repository ON hosting_remotes (repository_key);

      CREATE TABLE hosting_repository_access (
        repository_key TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES hosting_accounts (id) ON DELETE CASCADE,
        access TEXT NOT NULL CHECK (access IN ('UNKNOWN', 'ACCESSIBLE', 'NOT_FOUND', 'ERROR')),
        checked_at TEXT NOT NULL,
        PRIMARY KEY (repository_key, account_id)
      ) STRICT;
    `,
  },
  {
    version: 25,
    name: 'quick_command_scopes',
    // Quick commands available in every project or in selected ones (SDD-025 Task 03).
    // Moves the PLAN-023 library out of application_settings, keeping order and meaning:
    //   - prioritized, hidden nowhere: every project (ALL);
    //   - prioritized, hidden somewhere: the current projects that did not hide it
    //     (PLAN-060 Q2);
    //   - not prioritized: the projects that enabled it, possibly none (available nowhere,
    //     never everywhere).
    // The old keys are removed only when the library was readable; an unreadable library
    // is left untouched, as it was already ignored. CASE guards keep invalid JSON from
    // reaching the JSON functions.
    sql: `
      CREATE TABLE quick_commands (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        command TEXT NOT NULL CHECK (length(command) BETWEEN 1 AND 1000),
        scope TEXT NOT NULL CHECK (scope IN ('ALL', 'PROJECTS')),
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE quick_command_projects (
        command_id TEXT NOT NULL REFERENCES quick_commands (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        PRIMARY KEY (command_id, project_id)
      ) STRICT;
      CREATE INDEX quick_command_projects_project ON quick_command_projects (project_id);

      CREATE TEMP TABLE quick_command_library AS
        SELECT json_extract(c.value, '$.id') AS id,
               json_extract(c.value, '$.name') AS name,
               json_extract(c.value, '$.command') AS command,
               json_extract(c.value, '$.prioritized') AS prioritized,
               CAST(c.key AS INTEGER) AS position
        FROM application_settings s,
             json_each(
               CASE WHEN json_valid(s.value)
                 THEN CASE WHEN json_extract(s.value, '$.version') = 1 THEN s.value ELSE '{}' END
                 ELSE '{}' END,
               '$.commands') c
        WHERE s.key = 'quickCommands.library' AND c.type = 'object';

      CREATE TEMP TABLE quick_command_flags AS
        SELECT p.id AS project_id, e.value AS command_id, 'hidden' AS kind
        FROM projects p
        JOIN application_settings ps ON ps.key = 'quickCommands.project.' || p.id,
             json_each(
               CASE WHEN json_valid(ps.value)
                 THEN CASE WHEN json_type(ps.value, '$.hidden') = 'array'
                   THEN ps.value ELSE '{"hidden":[]}' END
                 ELSE '{"hidden":[]}' END,
               '$.hidden') e
        UNION ALL
        SELECT p.id, e.value, 'enabled'
        FROM projects p
        JOIN application_settings ps ON ps.key = 'quickCommands.project.' || p.id,
             json_each(
               CASE WHEN json_valid(ps.value)
                 THEN CASE WHEN json_type(ps.value, '$.enabled') = 'array'
                   THEN ps.value ELSE '{"enabled":[]}' END
                 ELSE '{"enabled":[]}' END,
               '$.enabled') e;

      INSERT OR IGNORE INTO quick_commands
        (id, name, command, scope, position, created_at, updated_at)
      SELECT l.id, l.name, l.command,
             CASE WHEN l.prioritized = 1 AND NOT EXISTS (
                    SELECT 1 FROM quick_command_flags f
                    WHERE f.kind = 'hidden' AND f.command_id = l.id)
               THEN 'ALL' ELSE 'PROJECTS' END,
             l.position,
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM quick_command_library l
      WHERE typeof(l.id) = 'text' AND length(l.id) = 36
        AND typeof(l.name) = 'text' AND length(l.name) BETWEEN 1 AND 60
        AND typeof(l.command) = 'text' AND length(l.command) BETWEEN 1 AND 1000
      ORDER BY l.position;

      INSERT OR IGNORE INTO quick_command_projects (command_id, project_id, position)
      SELECT q.id, p.id, 0
      FROM quick_commands q
      JOIN quick_command_library l ON l.id = q.id
      CROSS JOIN projects p
      WHERE q.scope = 'PROJECTS' AND (
        (l.prioritized = 1 AND NOT EXISTS (
          SELECT 1 FROM quick_command_flags f
          WHERE f.kind = 'hidden' AND f.command_id = q.id AND f.project_id = p.id))
        OR (l.prioritized IS NOT 1 AND EXISTS (
          SELECT 1 FROM quick_command_flags f
          WHERE f.kind = 'enabled' AND f.command_id = q.id AND f.project_id = p.id))
      );

      DELETE FROM application_settings
      WHERE (key = 'quickCommands.library' OR key LIKE 'quickCommands.project.%')
        AND NOT EXISTS (
          SELECT 1 FROM application_settings s
          WHERE s.key = 'quickCommands.library'
            AND CASE WHEN json_valid(s.value)
                  THEN json_extract(s.value, '$.version') IS NOT 1 ELSE 1 END
        );

      DROP TABLE temp.quick_command_library;
      DROP TABLE temp.quick_command_flags;
    `,
  },
  {
    version: 26,
    name: 'team_requests',
    // AI Team requests (PLAN-066): what the user needs, the leader and its plan. The request
    // text, plan and answers live in `data` (credentials masked before storage); the task and
    // team it started are referenced by id and keep their own lifecycle.
    sql: `
      CREATE TABLE team_requests (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        status TEXT NOT NULL
          CHECK (status IN ('DRAFT', 'ANALYZING', 'PLANNED', 'ANALYSIS_FAILED', 'EXECUTED')),
        data TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 1048576),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX team_requests_project ON team_requests (project_id, created_at);
      CREATE INDEX team_requests_analyzing ON team_requests (status) WHERE status = 'ANALYZING';
    `,
  },
  {
    version: 27,
    name: 'project_worktrees',
    // Git worktrees ATLAS created for AI teams (PLAN-067). Only registered worktrees can host
    // a project's terminals, jobs and teams. Rows stay after removal as history and are
    // deleted with their project; one active worktree per path.
    sql: `
      CREATE TABLE project_worktrees (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
        branch TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 255),
        base_branch TEXT NOT NULL CHECK (length(base_branch) BETWEEN 1 AND 255),
        team_request_id TEXT CHECK (team_request_id IS NULL OR length(team_request_id) = 36),
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REMOVED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        merged_at TEXT,
        removed_at TEXT
      ) STRICT;
      CREATE INDEX project_worktrees_project ON project_worktrees (project_id, created_at);
      CREATE UNIQUE INDEX project_worktrees_active_path ON project_worktrees (path)
        WHERE status <> 'REMOVED';
    `,
  },
  {
    version: 28,
    name: 'app_builds',
    // EAS app builds read from the local `eas` CLI (PLAN-069), with the user's validation
    // checklist. The build itself lives on EAS; this keeps what was last read, so the list
    // shows without network and active builds can be followed. Deleted with their project.
    sql: `
      CREATE TABLE app_builds (
        id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
        project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
        app_dir TEXT NOT NULL CHECK (length(app_dir) <= 500),
        status TEXT NOT NULL CHECK (length(status) BETWEEN 1 AND 40),
        created_at TEXT NOT NULL,
        data TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 65536)
      ) STRICT;
      CREATE INDEX app_builds_app ON app_builds (project_id, app_dir, created_at);
      CREATE INDEX app_builds_active ON app_builds (status)
        WHERE status IN ('NEW', 'IN_QUEUE', 'IN_PROGRESS', 'PENDING_CANCEL');
    `,
  },
];
