-- v29（合并基线之前最后一版）的库结构，用于测试升级到基线。
CREATE TABLE projects (
    key        TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    repo       TEXT,
    created_at TEXT NOT NULL
, background TEXT NOT NULL DEFAULT '');
CREATE TABLE messages (
    id           INTEGER PRIMARY KEY,
    conversation INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    remote_id    TEXT NOT NULL,
    sender_id    TEXT NOT NULL,
    sender_name  TEXT NOT NULL,
    is_me        INTEGER NOT NULL,
    text         TEXT NOT NULL,
    sent_at      TEXT NOT NULL,
    reply_to     TEXT,
    raw          TEXT NOT NULL, edited_at TEXT, retracted_at TEXT, ai_sent INTEGER, bot INTEGER NOT NULL DEFAULT 0, received_at TEXT,
    UNIQUE (conversation, remote_id)
);
CREATE INDEX messages_by_time ON messages (sent_at);
CREATE TABLE identities (
    source TEXT PRIMARY KEY,
    ids    TEXT NOT NULL
);
CREATE TABLE audit (
    id     INTEGER PRIMARY KEY,
    at     TEXT NOT NULL,
    actor  TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT NOT NULL,
    result TEXT NOT NULL
, via TEXT);
CREATE TABLE sessions (
    id           INTEGER PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    user_agent   TEXT NOT NULL,
    ip           TEXT NOT NULL
, disabled_at TEXT, origin TEXT);
CREATE TABLE tasks (
    id          INTEGER PRIMARY KEY,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    project     TEXT REFERENCES projects(key),
    status      TEXT NOT NULL,
    priority    TEXT NOT NULL,
    due         TEXT,
    source      TEXT,
    created_by  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
, resolution TEXT NOT NULL DEFAULT '');
CREATE TABLE task_messages (
    task     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    message  INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    added_by TEXT NOT NULL,
    PRIMARY KEY (task, message)
);
CREATE INDEX task_messages_message ON task_messages(message);
CREATE TABLE send_operations (
    id         TEXT PRIMARY KEY,
    owner      TEXT NOT NULL,
    payload    TEXT NOT NULL,
    preview    TEXT NOT NULL,
    status     TEXT NOT NULL,
    result     TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE handled (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at      TEXT NOT NULL
);
CREATE TABLE pairings (
    code_hash  TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT
);
CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE ai_calls (id INTEGER PRIMARY KEY, month TEXT NOT NULL, project TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE upload (id TEXT PRIMARY KEY, owner TEXT NOT NULL, conversation INTEGER NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE reminder_deliveries ( id INTEGER PRIMARY KEY, message INTEGER NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL, remote_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, error TEXT, UNIQUE (source, conversation, remote_id, mode));
CREATE TABLE assistant_turns ( id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, parent INTEGER, new_round INTEGER NOT NULL, question TEXT NOT NULL, inputs TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('unknown', 'done', 'failed')), result TEXT, error TEXT, created_at TEXT NOT NULL);
CREATE INDEX assistant_turns_scope ON assistant_turns (scope, id);
CREATE TABLE reply_drafts ( message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'unknown')), text TEXT, error TEXT, created_at TEXT NOT NULL);
CREATE TABLE project_conversations ( project TEXT NOT NULL REFERENCES projects(key), conversation INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, PRIMARY KEY (project, conversation));
CREATE INDEX project_conversations_by_conversation ON project_conversations (conversation);
CREATE TABLE "conversations" ( id INTEGER PRIMARY KEY, source TEXT NOT NULL, remote_id TEXT NOT NULL, name TEXT NOT NULL, cursor TEXT, added_at TEXT NOT NULL, last_sync_at TEXT, last_error TEXT, rules TEXT, mode TEXT NOT NULL DEFAULT 'ai', chat TEXT NOT NULL DEFAULT 'group', seen_at TEXT, draft_since TEXT, viewed_at TEXT, history_from TEXT, UNIQUE (source, remote_id));
CREATE INDEX messages_by_conversation ON messages (conversation, sent_at, id);
PRAGMA user_version = 29;
