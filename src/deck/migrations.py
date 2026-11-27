"""数据库结构：v30 起是一份干净的基线，之后的升级步骤按顺序追加在 STEPS 里，版本记在 PRAGMA user_version。

新库直接按 SCHEMA 建到基线；v29 的库执行一次清理后到基线；更早的库须先用旧版 deck 升级到 v29。
新增结构变化时在 STEPS 末尾追加一个函数，不要改基线和已有步骤；步骤要能重复执行。
"""
import sqlite3

BASELINE = 30


def _butler_and_agents(db: sqlite3.Connection) -> None:
    """v31：管家对每段需回复（按最新一条）只判断一次；任务交给 agent 的每次运行。"""
    db.execute("""CREATE TABLE IF NOT EXISTS butler_reviews (
        message    INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        status     TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'unknown')),
        action     TEXT,
        task       INTEGER,
        error      TEXT,
        created_at TEXT NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS agent_runs (
        id          INTEGER PRIMARY KEY,
        task        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        status      TEXT NOT NULL CHECK (status IN ('starting', 'running', 'done', 'failed', 'unknown')),
        branch      TEXT,
        worktree    TEXT,
        base        TEXT,
        pid         INTEGER,
        commits     INTEGER,
        summary     TEXT,
        error       TEXT,
        created_by  TEXT NOT NULL,
        started_at  TEXT NOT NULL,
        finished_at TEXT
    )""")
    db.execute("CREATE INDEX IF NOT EXISTS agent_runs_by_task ON agent_runs (task)")


def _butler_reason(db: sqlite3.Connection) -> None:
    """v32：管家判断的理由，显示在管家对话里。"""
    if "reason" not in {row[1] for row in db.execute("PRAGMA table_info(butler_reviews)")}:
        db.execute("ALTER TABLE butler_reviews ADD COLUMN reason TEXT")


def _agent_permissions(db: sqlite3.Connection) -> None:
    """v33：Claude Code 运行中途的权限请求，由负责人在管家群或网页逐次允许或拒绝。"""
    db.execute("""CREATE TABLE IF NOT EXISTS agent_permissions (
        id         INTEGER PRIMARY KEY,
        run        INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        task       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        tool       TEXT NOT NULL,
        summary    TEXT NOT NULL,
        detail     TEXT,
        status     TEXT NOT NULL CHECK (status IN ('pending', 'allowed', 'denied', 'expired')),
        created_at TEXT NOT NULL,
        decided_at TEXT
    )""")
    db.execute("CREATE INDEX IF NOT EXISTS agent_permissions_by_run ON agent_permissions (run)")


STEPS: list = [_butler_and_agents, _butler_reason, _agent_permissions]

SCHEMA = """
CREATE TABLE projects (
    key        TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    repo       TEXT,
    created_at TEXT NOT NULL,
    background TEXT NOT NULL DEFAULT ''
);
CREATE TABLE conversations (
    id           INTEGER PRIMARY KEY,
    source       TEXT NOT NULL,
    remote_id    TEXT NOT NULL,
    name         TEXT NOT NULL,
    cursor       TEXT,
    added_at     TEXT NOT NULL,
    last_sync_at TEXT,
    last_error   TEXT,
    rules        TEXT,
    mode         TEXT NOT NULL DEFAULT 'ai',
    chat         TEXT NOT NULL DEFAULT 'group',
    seen_at      TEXT,
    draft_since  TEXT,
    viewed_at    TEXT,
    history_from TEXT,
    UNIQUE (source, remote_id)
);
CREATE TABLE project_conversations (
    project      TEXT NOT NULL REFERENCES projects(key),
    conversation INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    PRIMARY KEY (project, conversation)
);
CREATE INDEX project_conversations_by_conversation ON project_conversations (conversation);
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
    raw          TEXT NOT NULL,
    edited_at    TEXT,
    retracted_at TEXT,
    ai_sent      INTEGER,
    bot          INTEGER NOT NULL DEFAULT 0,
    received_at  TEXT,
    UNIQUE (conversation, remote_id)
);
CREATE INDEX messages_by_time ON messages (sent_at);
CREATE INDEX messages_by_conversation ON messages (conversation, sent_at, id);
CREATE TABLE handled (
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    at      TEXT NOT NULL
);
CREATE TABLE reply_drafts (
    message    INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    status     TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'unknown')),
    text       TEXT,
    error      TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE identities (
    source TEXT PRIMARY KEY,
    ids    TEXT NOT NULL
);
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
    updated_at  TEXT NOT NULL,
    resolution  TEXT NOT NULL DEFAULT ''
);
-- 一个任务可挂多条消息（可来自不同会话）；消息过保留期被清理后关联仍在，展示时标为已清理。
CREATE TABLE task_messages (
    task     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    message  INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    added_by TEXT NOT NULL,
    PRIMARY KEY (task, message)
);
CREATE INDEX task_messages_message ON task_messages (message);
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
CREATE TABLE upload (
    id           TEXT PRIMARY KEY,
    owner        TEXT NOT NULL,
    conversation INTEGER NOT NULL,
    name         TEXT NOT NULL,
    size         INTEGER NOT NULL,
    mime         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    path         TEXT NOT NULL,
    created_at   TEXT NOT NULL
);
-- 提醒去重只存投递元数据，不复制消息正文；平台编号避免本地消息 id 重用后误去重。
CREATE TABLE reminder_deliveries (
    id           INTEGER PRIMARY KEY,
    message      INTEGER NOT NULL,
    source       TEXT NOT NULL,
    conversation TEXT NOT NULL,
    remote_id    TEXT NOT NULL,
    mode         TEXT NOT NULL,
    status       TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    error        TEXT,
    UNIQUE (source, conversation, remote_id, mode)
);
CREATE TABLE assistant_turns (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL UNIQUE,
    parent     INTEGER,
    new_round  INTEGER NOT NULL,
    question   TEXT NOT NULL,
    status     TEXT NOT NULL CHECK (status IN ('unknown', 'done', 'failed')),
    result     TEXT,
    error      TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE ai_calls (
    id            INTEGER PRIMARY KEY,
    month         TEXT NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL,
    at            TEXT NOT NULL
);
CREATE TABLE audit (
    id     INTEGER PRIMARY KEY,
    at     TEXT NOT NULL,
    actor  TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT NOT NULL,
    result TEXT NOT NULL,
    via    TEXT
);
CREATE TABLE sessions (
    id           INTEGER PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    user_agent   TEXT NOT NULL,
    ip           TEXT NOT NULL,
    disabled_at  TEXT,
    origin       TEXT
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
)
"""


def _create(db: sqlite3.Connection) -> None:
    for statement in SCHEMA.split(";"):
        db.execute(statement)


def _from_v29(db: sqlite3.Connection) -> None:
    """v29 → 基线：去掉全局助理之后不再用的列、按项目记的 AI 用量，以及旧迁移留下的标记和设置。"""
    db.execute("DROP INDEX IF EXISTS assistant_turns_scope")
    for table, column in (("assistant_turns", "scope"), ("assistant_turns", "inputs"), ("ai_calls", "project")):
        if column in {row[1] for row in db.execute(f"PRAGMA table_info({table})")}:
            db.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
    db.execute("DELETE FROM settings WHERE key = 'removed_direct' OR key LIKE 'migrated:%'")


def version(db: sqlite3.Connection) -> int:
    return db.execute("PRAGMA user_version").fetchone()[0]


def ensure(db: sqlite3.Connection) -> None:
    latest = BASELINE + len(STEPS)
    if version(db) >= latest:
        return
    # 监听线程、网页、命令行可能同时打开旧库：写锁内再确认一次版本。
    db.execute("BEGIN IMMEDIATE")
    try:
        current = version(db)
        if current == 0 and not db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table'").fetchone():
            _create(db)
        elif current == BASELINE - 1:
            _from_v29(db)
        elif current < BASELINE:
            raise RuntimeError(f"数据库版本 {current} 过旧：请先用 2026-11-27 之前的 deck 打开一次升级到 v29，再用本版本")
        for step in STEPS[max(current, BASELINE) - BASELINE:]:
            step(db)
        db.execute(f"PRAGMA user_version = {latest}")
        db.commit()
    except BaseException:
        db.rollback()
        raise
