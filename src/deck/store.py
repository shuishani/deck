import hashlib
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import migrations, rules
from .adapters.base import Conversation, Message

_MESSAGE_SELECT = (
    "SELECT m.*, c.source, c.rules, c.chat, c.mode AS conversation_mode, c.name AS conversation_name,"
    " c.draft_since"
    " FROM messages m JOIN conversations c ON c.id = m.conversation"
)


_MEDIA_NAME = re.compile(r"(\d+)-\d+(?:\.\w+)?$")


def _revision(raw: dict | str | None) -> tuple:
    data = json.loads(raw) if isinstance(raw, str) and raw else raw or {}
    return data.get("revision"), data.get("deleted_at"), data.get("edited_at")


# 会话 c 关联了项目 ?（会话可关联 0 到多个项目；按项目看时关联即算，用 EXISTS 不会因多关联重复出现）。
_IN_PROJECT = "EXISTS (SELECT 1 FROM project_conversations pc WHERE pc.conversation = c.id AND pc.project = ?)"

# AI 可读的档位（AI 可读、AI 回复）：低于这两档时起草和管家都不读取正文，也不使用已有的 AI 结果。
READABLE_MODES = ("ai", "draft")
_READABLE = f"c.mode IN {READABLE_MODES}"


def digest(value) -> str:
    """内容摘要，用作版本号：内容变了才变。"""
    return hashlib.sha1(repr(tuple(value) if isinstance(value, sqlite3.Row) else value).encode()).hexdigest()[:12]


def _like(value: str) -> str:
    return "%" + value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class AssistantTurnConflict(ValueError):
    """管家对话已前移，或同一请求编号被用于不同内容。"""


class Store:
    def __init__(self, path: Path, via: str = "cli"):
        # 这个连接代表哪个入口：web、cli、mcp、watcher，写进操作日志。
        self.via = via
        if not path.exists():
            # 先建好只有本人能读写的空文件，再交给 sqlite。
            os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
        # 监听线程、网页、命令行会同时读写：WAL + 等锁。
        self.media_dir = path.parent / "media"
        self.db = sqlite3.connect(path, timeout=15)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.execute("PRAGMA journal_mode = WAL")
        migrations.ensure(self.db)

    def close(self) -> None:
        self.db.close()

    @contextmanager
    def transaction(self):
        """已有事务由外层提交，让任务变更、审计和管家回执原子落库。"""
        if self.db.in_transaction:
            yield
        else:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                yield

    _TRIAGE_ACTIONS = "('create', 'attach', 'reply', 'clarify', 'auto_reply', 'auto_clarify')"
    _VERSION_QUERIES = {
        "messages": (
            "SELECT IFNULL(MAX(id), 0), COUNT(*), IFNULL(MAX(edited_at), ''), IFNULL(MAX(retracted_at), ''),"
            " (SELECT COUNT(*) || ':' || IFNULL(MAX(at), '') FROM handled),"
            " (SELECT group_concat(id || ':' || IFNULL(seen_at, '')) FROM conversations),"
            " (SELECT COUNT(*) || ':' || IFNULL(group_concat(message || status), '') FROM reply_drafts)"
            " FROM messages"),
        "conversations": (
            "SELECT (SELECT group_concat(id || ':' || name || ':' || IFNULL(rules, '') || ':' || mode || ':' || IFNULL(viewed_at, ''), '|')"
            "  FROM conversations),"
            " (SELECT group_concat(project || ':' || conversation, '|')"
            "  FROM (SELECT * FROM project_conversations ORDER BY project, conversation)),"
            " (SELECT group_concat(key || ':' || name || ':' || IFNULL(repo, '') || ':' || background, '|') FROM projects)"),
        "tasks": (
            "SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(updated_at), '') FROM tasks),"
            " (SELECT COUNT(*) || ':' || IFNULL(MAX(added_at), '') FROM task_messages)"),
        "config": (
            "SELECT group_concat(key || '=' || value, '|') FROM settings"
            " WHERE key NOT IN ('local_password', 'discover')"),
        "assistant": (
            "SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || IFNULL(SUM(status = 'done'), 0) || ':' || IFNULL(SUM(status = 'failed'), 0) FROM assistant_turns),"
            " (SELECT IFNULL(result, '') FROM assistant_turns ORDER BY id DESC LIMIT 1),"
            f" (SELECT COUNT(*) || ':' || IFNULL(MAX(message), 0) FROM butler_reviews WHERE action IN {_TRIAGE_ACTIONS}),"
            " (SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || IFNULL(MAX(finished_at), '') || ':' || IFNULL(SUM(status = 'running'), 0) FROM agent_runs),"
            " (SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || IFNULL(MAX(decided_at), '') FROM agent_permissions)"),
    }

    def versions(self) -> dict[str, str]:
        """各类数据的版本：内容变了才变，网页按类只重拉变了的部分。同步时间不算在内。"""
        return {name: digest(self.db.execute(sql).fetchone()) for name, sql in self._VERSION_QUERIES.items()}

    # --- 项目 ---

    def add_project(self, key: str, name: str, repo: str | None) -> None:
        with self.db:
            self.db.execute(
                "INSERT INTO projects (key, name, repo, created_at) VALUES (?, ?, ?, ?)",
                (key, name, repo, _now()),
            )

    def update_project(self, key: str, fields: dict) -> None:
        if fields:
            columns = ", ".join(f"{k} = ?" for k in fields)
            with self.db:
                self.db.execute(f"UPDATE projects SET {columns} WHERE key = ?", [*fields.values(), key])

    def remove_project(self, key: str) -> tuple[int, int] | None:
        with self.transaction():
            if not self.project(key):
                return None
            unlinked = self.db.execute("DELETE FROM project_conversations WHERE project = ?", (key,)).rowcount
            detached = self.db.execute("UPDATE tasks SET project = NULL WHERE project = ?", (key,)).rowcount
            self.db.execute("DELETE FROM projects WHERE key = ?", (key,))
            return unlinked, detached

    def projects(self) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM projects ORDER BY key").fetchall()

    def project(self, key: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM projects WHERE key = ?", (key,)).fetchone()

    # --- 会话（群聊和单聊） ---

    def add_conversation(self, conversation: Conversation, *, chat: str = "group", mode: str = "ai",
                         projects: list[str] | tuple[str, ...] = ()) -> int:
        # 群聊默认只有 @我 才算需回复；单聊默认每条都算。
        scope = json.dumps(rules.GROUP_DEFAULT) if chat == "group" else None
        with self.transaction():
            cursor = self.db.execute(
                "INSERT INTO conversations (source, remote_id, name, added_at, chat, mode, rules) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (conversation.source, conversation.remote_id, conversation.name, _now(), chat, mode, scope),
            )
            self.db.executemany("INSERT INTO project_conversations (project, conversation) VALUES (?, ?)",
                                [(project, cursor.lastrowid) for project in dict.fromkeys(projects)])
        return int(cursor.lastrowid)

    def conversations(self, project: str | None = None) -> list[sqlite3.Row]:
        return self.db.execute(
            "SELECT c.* FROM conversations c WHERE (? IS NULL OR " + _IN_PROJECT + ") ORDER BY c.id",
            (project, project)).fetchall()

    def conversation_projects(self, id: int) -> list[str]:
        return [row[0] for row in self.db.execute(
            "SELECT project FROM project_conversations WHERE conversation = ? ORDER BY project", (id,))]

    def relink(self, added: list[tuple[str, int]], removed: list[tuple[str, int]]) -> None:
        """加上、去掉若干（项目，会话）关联，一次提交。"""
        with self.transaction():
            self.db.executemany("DELETE FROM project_conversations WHERE project = ? AND conversation = ?", removed)
            self.db.executemany("INSERT OR IGNORE INTO project_conversations (project, conversation) VALUES (?, ?)", added)

    def setting(self, key: str) -> dict:
        row = self.db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row[0]) if row else {}

    def set_setting(self, key: str, value: dict) -> None:
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                            (key, json.dumps(value, ensure_ascii=False)))

    def update_settings(self, values: dict, reset: list[str] | tuple = ()) -> dict:
        with self.db:
            # 先取得写锁再读，避免两个设备修改不同设置时互相覆盖。
            self.db.execute("INSERT OR IGNORE INTO settings (key, value) VALUES ('runtime_config', '{}')")
            merged = {k: v for k, v in {**self.setting("runtime_config"), **values}.items() if k not in reset}
            self.db.execute("UPDATE settings SET value = ? WHERE key = 'runtime_config'",
                            (json.dumps(merged, ensure_ascii=False),))
        return merged

    def set_rules(self, id: int, rules: dict) -> None:
        with self.transaction():
            self.db.execute("UPDATE conversations SET rules = ? WHERE id = ?",
                            (json.dumps(rules, ensure_ascii=False), id))

    def paused_sources(self) -> set[str]:
        rows = self.db.execute("SELECT key FROM settings WHERE key LIKE 'paused:%'").fetchall()
        return {row[0].removeprefix("paused:") for row in rows}

    def set_source_paused(self, source: str, paused: bool) -> None:
        with self.db:
            if paused:
                self.db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')",
                                (f"paused:{source}",))
            else:
                self.db.execute("DELETE FROM settings WHERE key = ?", (f"paused:{source}",))

    def conversation(self, id: int) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM conversations WHERE id = ?", (id,)).fetchone()

    def remove_conversation(self, id: int) -> bool:
        """附件缓存不在这里清：可能还在外层事务里，回滚后消息会回来。"""
        with self.transaction():
            return self.db.execute("DELETE FROM conversations WHERE id = ?", (id,)).rowcount > 0

    def unread_counts(self) -> dict[int, tuple[int, bool, int]]:
        """平台上没读、deck 里也没看过的：两个位置之后别人发的。给出条数、是否可能更多
        （读到的位置早于本地完整历史的起点，更早的未读没拉到本地）和本地第一条未读的编号。"""
        # SQLite 里与 MIN 同查的裸列取自最小值所在的那一行。
        rows = self.db.execute(
            "SELECT m.conversation, COUNT(*) AS n, IFNULL(c.history_from > c.read, 0) AS more, MIN(m.sent_at), m.id AS first"
            " FROM messages m JOIN (SELECT id, history_from, MAX(IFNULL(seen_at, ''), IFNULL(viewed_at, '')) AS read"
            "  FROM conversations) c ON c.id = m.conversation"
            " WHERE m.is_me = 0 AND m.bot = 0 AND m.sent_at > c.read"
            " GROUP BY m.conversation").fetchall()
        return {row["conversation"]: (row["n"], bool(row["more"]), row["first"]) for row in rows}

    def set_seen(self, id: int, at: datetime) -> None:
        """平台上读到了 at：之前的不算未读，也不再算需回复。"""
        self._advance(id, "seen_at", at)

    def set_viewed(self, id: int, at: datetime) -> None:
        """在 deck 里看到了 at：之前的不算未读，需回复不变。"""
        self._advance(id, "viewed_at", at)

    def _advance(self, id: int, column: str, at: datetime) -> None:
        value = at.astimezone(timezone.utc).isoformat(timespec="seconds")
        with self.db:
            self.db.execute(f"UPDATE conversations SET {column} = ? WHERE id = ? AND IFNULL({column}, '') < ?",
                            (value, id, value))

    def read_before_unread(self, id: int, unread: int) -> datetime | None:
        """平台说有 unread 条未读：别人发的最新 unread 条之前的都算读过。本地还没同步到的新消息只会让结果更保守。"""
        row = self.db.execute("SELECT sent_at FROM messages WHERE conversation = ? AND is_me = 0"
                              " ORDER BY sent_at DESC, id DESC LIMIT 1 OFFSET ?", (id, unread)).fetchone()
        return datetime.fromisoformat(row[0]) if row else None

    def rename_conversation(self, id: int, name: str) -> None:
        with self.db:
            self.db.execute("UPDATE conversations SET name = ? WHERE id = ?", (name, id))

    def set_mode(self, id: int, mode: str) -> bool:
        now = datetime.now(timezone.utc).isoformat()
        with self.transaction():
            return self.db.execute(
                "UPDATE conversations SET"
                " draft_since = CASE WHEN ? = 'draft' AND mode != 'draft' THEN ? ELSE draft_since END,"
                " mode = ? WHERE id = ?", (mode, now, mode, id)).rowcount > 0

    def set_cursor(self, id: int, cursor: str | None) -> None:
        with self.db:
            self.db.execute("UPDATE conversations SET cursor = ? WHERE id = ?", (cursor, id))

    def set_history_from(self, id: int, at: datetime) -> None:
        with self.db:
            self.db.execute("UPDATE conversations SET history_from = ? WHERE id = ?",
                            (at.astimezone(timezone.utc).isoformat(timespec="seconds"), id))

    def set_sync_status(self, id: int, error: str | None) -> None:
        with self.db:
            self.db.execute(
                "UPDATE conversations SET last_sync_at = ?, last_error = ? WHERE id = ?",
                (_now(), error, id),
            )

    # --- 我是谁 ---

    def self_ids(self, source: str) -> set[str] | None:
        row = self.db.execute("SELECT ids FROM identities WHERE source = ?", (source,)).fetchone()
        return set(json.loads(row["ids"])) if row else None

    def add_self_ids(self, source: str, ids: set[str]) -> set[str]:
        merged = (self.self_ids(source) or set()) | ids
        with self.db:
            self.db.execute(
                "INSERT INTO identities (source, ids) VALUES (?, ?)"
                " ON CONFLICT (source) DO UPDATE SET ids = excluded.ids",
                (source, json.dumps(sorted(merged))),
            )
        return merged

    def my_names(self) -> set[str]:
        rows = self.db.execute(
            "SELECT DISTINCT sender_name FROM messages WHERE is_me = 1 AND sender_name != ''"
        )
        return {row["sender_name"] for row in rows}

    # --- 消息 ---

    def add_messages(self, conversation: int, messages: list[Message], mine: set[str]) -> int:
        """存新消息，已有的跳过；返回新增条数。"""
        before = self.db.total_changes
        with self.db:
            self.db.executemany(
                "INSERT OR IGNORE INTO messages (conversation, remote_id, sender_id,"
                " sender_name, is_me, text, sent_at, reply_to, raw, bot, received_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (conversation, m.remote_id, m.sender_id, m.sender_name,
                     int(m.sender_id in mine), m.text,
                     m.sent_at.isoformat(timespec="seconds"), m.reply_to,
                     json.dumps(m.raw, ensure_ascii=False), int(m.bot), datetime.now(timezone.utc).isoformat())
                    for m in messages
                ],
            )
        return self.db.total_changes - before

    def message_by_remote(self, conversation: int, remote_id: str) -> sqlite3.Row | None:
        return self.db.execute(
            _MESSAGE_SELECT + " WHERE m.conversation = ? AND m.remote_id = ?",
            (conversation, remote_id)).fetchone()

    def message(self, id: int) -> sqlite3.Row | None:
        return self.db.execute(_MESSAGE_SELECT + " WHERE m.id = ?", (id,)).fetchone()

    def update_message(self, id: int, text: str, raw: dict) -> None:
        with self.db:
            self.db.execute("UPDATE messages SET text = ?, raw = ? WHERE id = ?",
                            (text, json.dumps(raw, ensure_ascii=False), id))

    def create_send(self, id: str, owner: str, payload: dict, preview: dict, expires: str) -> None:
        with self.db:
            self.db.execute(
                "INSERT INTO send_operations (id, owner, payload, preview, status, created_at, expires_at)"
                " VALUES (?, ?, ?, ?, 'draft', ?, ?)",
                (id, owner, json.dumps(payload, ensure_ascii=False), json.dumps(preview, ensure_ascii=False),
                 _now(), expires))

    def send_operation(self, id: str, owner: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM send_operations WHERE id = ? AND owner = ?",
                               (id, owner)).fetchone()

    def claim_send(self, id: str) -> bool:
        with self.db:
            return self.db.execute("UPDATE send_operations SET status = 'sending'"
                                   " WHERE id = ? AND status = 'draft'", (id,)).rowcount > 0

    def finish_send(self, id: str, result: dict) -> None:
        with self.db:
            self.db.execute("UPDATE send_operations SET status = ?, result = ? WHERE id = ?",
                            (result["status"], json.dumps(result, ensure_ascii=False), id))

    def sent_message(self, conversation: int, after: int, text: str | None) -> sqlite3.Row | None:
        """after 之后我发的最新一条；text 为 None 时不按文字匹配。"""
        return self.db.execute(_MESSAGE_SELECT + " WHERE m.conversation = ? AND m.id > ?"
                               " AND m.is_me = 1 AND (? IS NULL OR m.text = ?) ORDER BY m.id DESC LIMIT 1",
                               (conversation, after, text, text)).fetchone()

    def latest_message_id(self, conversation: int) -> int:
        row = self.db.execute("SELECT IFNULL(MAX(id), 0) FROM messages WHERE conversation = ?",
                              (conversation,)).fetchone()
        return int(row[0])

    def last_message_at(self, conversation: int) -> str | None:
        row = self.db.execute("SELECT MAX(sent_at) FROM messages WHERE conversation = ?",
                              (conversation,)).fetchone()
        return row[0]

    def apply_ai_sent(self, conversation: int, target: str) -> None:
        """按审计里的 AI 身份发送给刚入库的消息补标记：平台列表有延迟，发送时可能还回读不到。"""
        # 带附件时平台会改写文字、拆成多条，只能按时间认。
        recent = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        with self.db:
            self.db.execute(
                "UPDATE messages SET ai_sent = 1 WHERE conversation = ? AND is_me = 1 AND IFNULL(ai_sent, 0) = 0"
                " AND received_at >= ?"
                " AND EXISTS (SELECT 1 FROM audit a WHERE a.action = 'message.send' AND a.result = 'ok'"
                "  AND a.target = ? AND json_extract(a.detail, '$.ai')"
                "  AND abs(julianday(a.at) - julianday(messages.sent_at)) * 86400 <= 10"
                "  AND (json_extract(a.detail, '$.text') = messages.text"
                "   OR json_extract(a.detail, '$.attachments') IS NOT NULL))",
                (conversation, recent, target))

    def mark_edited(self, id: int) -> None:
        with self.db:
            self.db.execute("UPDATE messages SET edited_at = ? WHERE id = ?", (_now(), id))

    def mark_retracted(self, id: int) -> None:
        with self.db:
            self.db.execute("UPDATE messages SET retracted_at = ? WHERE id = ?", (_now(), id))

    def refresh(self, conversation: int, messages: list[Message]) -> int:
        """已存的消息在平台上被编辑、撤回后，用新内容覆盖本地。返回更新条数。"""
        changed = 0
        with self.db:
            for message in messages:
                row = self.db.execute(
                    "SELECT id, text, raw FROM messages WHERE conversation = ? AND remote_id = ?",
                    (conversation, message.remote_id)).fetchone()
                # 已读数之类一直在变，只看内容、版本号和删除时间。
                if row and (row["text"], *_revision(row["raw"])) != (message.text, *_revision(message.raw)):
                    self.db.execute("UPDATE messages SET text = ?, raw = ? WHERE id = ?",
                                    (message.text, json.dumps(message.raw, ensure_ascii=False), row["id"]))
                    changed += 1
        return changed

    def transcribing(self, conversation: int, since: datetime) -> list[sqlite3.Row]:
        """还在等语音转写结果的消息。"""
        return self.db.execute(
            "SELECT * FROM messages WHERE conversation = ? AND sent_at >= ?"
            " AND (raw LIKE '%\"transcription_status\": \"processing\"%'"
            "  OR raw LIKE '%\"transcription_status\": \"pending\"%')",
            (conversation, since.astimezone(timezone.utc).isoformat(timespec="seconds")),
        ).fetchall()

    def candidates(self, project: str | None, since: datetime | None = None, *,
                   message: int | None = None, conversation: int | None = None) -> list[sqlite3.Row]:
        """别人发的、还没标记处理的消息，附带我是否已引用回复过它，按时间从旧到新。"""
        return self.db.execute(
            _MESSAGE_SELECT.replace("SELECT m.*", "SELECT m.*, c.remote_id AS conversation_remote_id,"
                                    " EXISTS (SELECT 1 FROM messages r"
                                    " WHERE r.conversation = m.conversation AND r.is_me = 1 AND r.bot = 0"
                                    " AND r.reply_to = m.remote_id) AS quoted,"
                                    " EXISTS (SELECT 1 FROM messages r WHERE r.conversation = m.conversation"
                                    " AND r.is_me = 1 AND r.bot = 0 AND r.sent_at > m.sent_at) AS answered")
            + " WHERE m.is_me = 0 AND m.bot = 0 AND c.mode != 'off' AND m.sent_at > IFNULL(c.seen_at, '')"
            " AND (? IS NULL OR " + _IN_PROJECT + ") AND (? IS NULL OR m.sent_at >= ?)"
            " AND (? IS NULL OR m.id = ?) AND (? IS NULL OR m.conversation = ?)"
            " AND NOT EXISTS (SELECT 1 FROM handled h WHERE h.message = m.id)"
            " ORDER BY m.sent_at, m.id",
            (project, project, since, since.astimezone(timezone.utc).isoformat(timespec="seconds") if since else None,
             message, message, conversation, conversation),
        ).fetchall()

    def my_remote_ids(self) -> set[str]:
        return {row["remote_id"] for row in self.db.execute(
            "SELECT remote_id FROM messages WHERE is_me = 1")}

    def set_handled(self, id: int, handled: bool) -> None:
        with self.transaction():
            if handled:
                self.db.execute(
                    "INSERT OR IGNORE INTO handled (message, at) SELECT id, ? FROM messages WHERE id = ?",
                    (_now(), id))
            else:
                self.db.execute("DELETE FROM handled WHERE message = ?", (id,))

    def handled_ids(self, ids: list[int]) -> set[int]:
        if not ids:
            return set()
        rows = self.db.execute(
            f"SELECT message FROM handled WHERE message IN ({', '.join('?' * len(ids))})", ids)
        return {row["message"] for row in rows}

    def query_messages(self, *, conversation: int | None = None, project: str | None = None, text: str = "",
                       sender: str = "", mine: bool | None = None, since: str | None = None, until: str | None = None,
                       before: tuple | None = None, after: tuple | None = None, readable: bool = False,
                       live: bool = False, limit: int = 50) -> list[sqlite3.Row]:
        """按条件查消息（带会话信息）。before / after 为 (sent_at, id)：给 after 时取它之后最早的 limit 条（旧到新），
        否则取最新的 limit 条（新到旧）。readable 只看 AI 可读的会话；live 去掉撤回、删除的。"""
        where, args = [], []
        for condition, value in (
                ("m.conversation = ?", conversation), (_IN_PROJECT, project),
                ("m.text LIKE ? ESCAPE '\\'", text and _like(text)),
                ("m.sender_name LIKE ? ESCAPE '\\'", sender and _like(sender)),
                ("m.is_me = ?", None if mine is None else int(mine)),
                ("m.sent_at >= ?", since), ("m.sent_at < ?", until)):
            if value is not None and value != "":
                where.append(condition)
                args.append(value)
        if before:
            where.append("(m.sent_at, m.id) < (?, ?)")
            args += before
        if after:
            where.append("(m.sent_at, m.id) > (?, ?)")
            args += after
        if readable:
            where.append(_READABLE)
        if live:
            where += ["m.retracted_at IS NULL", "json_extract(m.raw, '$.deleted_at') IS NULL"]
        order = "ASC" if after else "DESC"
        return self.db.execute(
            _MESSAGE_SELECT + (" WHERE " + " AND ".join(where) if where else "")
            + f" ORDER BY m.sent_at {order}, m.id {order} LIMIT ?", [*args, limit]).fetchall()

    def timeline(self, project: str | None = None, conversation: int | None = None, mine: bool = False,
                 limit: int = 30, before: int | None = None, *, ai_only: bool = False) -> list[sqlite3.Row]:
        """最近的 limit 条（before 给定时取那条消息之前的），按时间从旧到新。"""
        key = None
        if before:
            key = self.db.execute("SELECT sent_at, id FROM messages WHERE id = ?", (before,)).fetchone()
            if not key:
                return []
        rows = self.query_messages(conversation=conversation, project=project, mine=True if mine else None,
                                   before=key and tuple(key), readable=ai_only, limit=limit)
        return list(reversed(rows))

    def last_messages(self) -> dict[int, sqlite3.Row]:
        """每个会话的最后一条消息。"""
        return {row["conversation"]: row for row in self.db.execute(
            "SELECT m.* FROM messages m WHERE m.id = (SELECT id FROM messages x"
            " WHERE x.conversation = m.conversation ORDER BY sent_at DESC, id DESC LIMIT 1)")}

    def prune(self, days: int) -> int:
        """挂在任务上的消息是任务的证据，任务还在就不删；任务删除后下次清理再删。"""
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")
        with self.db:
            removed = self.db.execute(
                "DELETE FROM messages WHERE sent_at < ? AND id NOT IN (SELECT message FROM task_messages)",
                (cutoff,)).rowcount
        self.clean_media()
        return removed

    def clean_media(self) -> int:
        """删掉消息已经不在了的附件缓存。"""
        if not self.media_dir.is_dir():
            return 0
        alive = {row["id"] for row in self.db.execute("SELECT id FROM messages")}
        removed = 0
        for file in self.media_dir.iterdir():
            match = _MEDIA_NAME.match(file.name)
            if file.is_file() and match and int(match[1]) not in alive:
                file.unlink(missing_ok=True)
                removed += 1
        return removed

    # --- 任务 ---

    def tasks(self, project: str | None = None, status: str | None = None, *,
              ai_only: bool = False) -> list[sqlite3.Row]:
        """新建的在前；AI 不读取来源或关联消息属于关闭会话的任务。"""
        scope = ""
        if ai_only:
            scope = (
                " AND (t.source IS NULL OR json_extract(t.source, '$.conversation_id')"
                " IN (SELECT id FROM conversations c WHERE " + _READABLE + "))"
                " AND NOT EXISTS (SELECT 1 FROM task_messages l"
                " LEFT JOIN messages m ON m.id = l.message"
                " LEFT JOIN conversations c ON c.id = m.conversation"
                " WHERE l.task = t.id AND NOT IFNULL(" + _READABLE + ", 0))")
        return self.db.execute(
            "SELECT t.*, (SELECT COUNT(*) FROM task_messages WHERE task = t.id) AS message_count FROM tasks t"
            " WHERE (? IS NULL OR project = ?) AND (? IS NULL OR status = ?)"
            + scope + " ORDER BY created_at DESC, id DESC",
            (project, project, status, status),
        ).fetchall()

    def task(self, id: int) -> sqlite3.Row | None:
        return self.db.execute(
            "SELECT t.*, (SELECT COUNT(*) FROM task_messages WHERE task = t.id) AS message_count FROM tasks t"
            " WHERE id = ?", (id,)).fetchone()

    def add_task(self, fields: dict, message_ids: list[int] | None = None) -> int:
        now = _now()
        row = {**fields, "created_at": now, "updated_at": now}
        source = json.loads(fields["source"]) if fields.get("source") else None
        ids = ([source["message_id"]] if source else []) + (message_ids or [])
        with self.transaction():
            cursor = self.db.execute(
                f"INSERT INTO tasks ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})",
                tuple(row.values()),
            )
            self.db.executemany(
                "INSERT OR IGNORE INTO task_messages (task, message, added_at, added_by) VALUES (?, ?, ?, ?)",
                [(cursor.lastrowid, message, now, fields["created_by"]) for message in ids])
        return int(cursor.lastrowid)

    def update_task(self, id: int, fields: dict, *, actor: str = "me") -> bool:
        row = {**fields, "updated_at": _now()}
        source = json.loads(fields["source"]) if fields.get("source") else None
        with self.transaction():
            changed = self.db.execute(
                f"UPDATE tasks SET {', '.join(f'{k} = ?' for k in row)} WHERE id = ?",
                (*row.values(), id),
            ).rowcount > 0
            if changed and source:
                self.db.execute(
                    "INSERT OR IGNORE INTO task_messages (task, message, added_at, added_by) VALUES (?, ?, ?, ?)",
                    (id, source["message_id"], row["updated_at"], actor))
        return changed

    def remove_task(self, id: int) -> bool:
        with self.db:
            return self.db.execute("DELETE FROM tasks WHERE id = ?", (id,)).rowcount > 0

    def task_links(self, message_ids: list[int]) -> dict[int, list[sqlite3.Row]]:
        """消息 id → 挂着它的任务（旧到新）。"""
        if not message_ids:
            return {}
        marks = ",".join("?" * len(message_ids))
        rows = self.db.execute(
            "SELECT t.id, t.title, t.status, l.message FROM task_messages l JOIN tasks t ON t.id = l.task"
            f" WHERE l.message IN ({marks}) ORDER BY t.id", tuple(message_ids)).fetchall()
        links: dict[int, list[sqlite3.Row]] = {}
        for row in rows:
            links.setdefault(row["message"], []).append(row)
        return links

    def task_message_ids(self, task: int) -> list[int]:
        """按消息时间排；已被清理的消息排最后。"""
        return [row[0] for row in self.db.execute(
            "SELECT l.message FROM task_messages l LEFT JOIN messages m ON m.id = l.message"
            " WHERE l.task = ? ORDER BY m.sent_at IS NULL, m.sent_at, l.message", (task,))]

    def task_messages_added_since(self, task: int, since: str) -> list[int]:
        """since 之后新挂到这个任务上的消息编号。"""
        return [row[0] for row in self.db.execute(
            "SELECT message FROM task_messages WHERE task = ? AND added_at > ? ORDER BY added_at, message",
            (task, since))]

    def link_task_message(self, task: int, message: int, actor: str) -> bool:
        with self.db:
            return self.db.execute(
                "INSERT OR IGNORE INTO task_messages (task, message, added_at, added_by) VALUES (?, ?, ?, ?)",
                (task, message, _now(), actor)).rowcount > 0

    def unlink_task_message(self, task: int, message: int) -> bool:
        with self.db:
            return self.db.execute("DELETE FROM task_messages WHERE task = ? AND message = ?",
                                   (task, message)).rowcount > 0

    # --- 管家和 agent 生成的回复草稿 ---

    def reply_drafts(self, ids: list[int]) -> dict[int, sqlite3.Row]:
        if not ids:
            return {}
        rows = self.db.execute(f"SELECT * FROM reply_drafts WHERE message IN ({','.join('?' * len(ids))})", ids)
        return {row["message"]: row for row in rows}

    def claim_reply_draft(self, message: int) -> bool:
        """每条消息只起草一次：已有记录（含失败、未知）不再领取。"""
        with self.db:
            return self.db.execute("INSERT OR IGNORE INTO reply_drafts (message, status, created_at) VALUES (?, 'running', ?)",
                                   (message, _now())).rowcount > 0

    def finish_reply_draft(self, message: int, text: str | None, error: str | None = None) -> None:
        with self.db:
            self.db.execute("UPDATE reply_drafts SET status = ?, text = ?, error = ? WHERE message = ? AND status = 'running'",
                            ("done" if error is None else "failed", text, error, message))

    def save_reply_draft(self, message: int, text: str) -> None:
        """保存管家生成的建议代答或追问草稿；已有进行中的起草时不覆盖。"""
        with self.db:
            self.db.execute(
                "INSERT INTO reply_drafts (message, status, text, error, created_at) VALUES (?, 'done', ?, NULL, ?)"
                " ON CONFLICT(message) DO UPDATE SET status = 'done', text = excluded.text, error = NULL"
                " WHERE status != 'running'",
                (message, text, _now()),
            )

    def abandon_reply_drafts(self) -> None:
        """上次进程中断时仍在起草的，结果未知，不再重试。"""
        with self.db:
            self.db.execute("UPDATE reply_drafts SET status = 'unknown' WHERE status = 'running'")

    # --- 管家判断 ---

    def butler_reviewed(self, ids: list[int]) -> set[int]:
        if not ids:
            return set()
        rows = self.db.execute(f"SELECT message FROM butler_reviews WHERE message IN ({','.join('?' * len(ids))})", ids)
        return {row["message"] for row in rows}

    def claim_butler_review(self, message: int) -> bool:
        """每段需回复（按最新一条）只判断一次：已有记录（含失败、未知）不再领取。"""
        with self.db:
            return self.db.execute("INSERT OR IGNORE INTO butler_reviews (message, status, created_at) VALUES (?, 'running', ?)",
                                   (message, _now())).rowcount > 0

    def finish_butler_review(self, message: int, action: str | None, task: int | None, error: str | None = None,
                             reason: str | None = None) -> None:
        with self.db:
            self.db.execute("UPDATE butler_reviews SET status = ?, action = ?, task = ?, error = ?, reason = ?"
                            " WHERE message = ? AND status = 'running'",
                            ("done" if error is None else "failed", action, task, error, reason, message))

    def butler_chat(self, since: str, bot_name: str) -> list[sqlite3.Row]:
        """管家群里 since 之后我发的、还没处理过的消息，从旧到新。管家群是最近一条机器人消息所在的钉钉群。"""
        return self.db.execute(
            _MESSAGE_SELECT + " WHERE m.sent_at >= ? AND m.is_me = 1 AND m.retracted_at IS NULL AND m.conversation = ("
            "SELECT p.conversation FROM messages p JOIN conversations g ON g.id = p.conversation"
            " WHERE g.source = 'dingtalk' AND g.chat = 'group' AND p.is_me = 0 AND p.sender_name = ? ORDER BY p.id DESC LIMIT 1)"
            " AND NOT EXISTS (SELECT 1 FROM butler_reviews r WHERE r.message = m.id) ORDER BY m.sent_at, m.id",
            (since, bot_name)).fetchall()

    def butler_actions(self, limit: int) -> list[sqlite3.Row]:
        """管家建过、挂过的任务和起草过的代答/追问，新的在前；带来源会话和草稿。"""
        return self.db.execute(
            "SELECT r.created_at, r.action, r.task, r.reason, r.message AS message_id,"
            " m.conversation AS conversation_id, c.name AS conversation, t.title, d.text AS draft"
            " FROM butler_reviews r JOIN messages m ON m.id = r.message JOIN conversations c ON c.id = m.conversation"
            " LEFT JOIN tasks t ON t.id = r.task LEFT JOIN reply_drafts d ON d.message = r.message"
            " WHERE r.status = 'done' AND ((r.action IN ('attach', 'create') AND t.id IS NOT NULL)"
            " OR r.action IN ('reply', 'clarify', 'auto_reply', 'auto_clarify'))"
            " ORDER BY r.created_at DESC, r.message DESC LIMIT ?", (limit,)).fetchall()

    def abandon_butler_reviews(self) -> None:
        with self.db:
            self.db.execute("UPDATE butler_reviews SET status = 'unknown' WHERE status = 'running'")

    # --- 交给 agent 的运行 ---

    def add_agent_run(self, task: int, actor: str) -> int:
        with self.db:
            return self.db.execute("INSERT INTO agent_runs (task, status, created_by, started_at) VALUES (?, 'starting', ?, ?)",
                                   (task, actor, _now())).lastrowid

    def start_agent_run(self, id: int, branch: str, worktree: str, base: str, pid: int) -> None:
        with self.db:
            self.db.execute("UPDATE agent_runs SET status = 'running', branch = ?, worktree = ?, base = ?, pid = ?"
                            " WHERE id = ? AND status = 'starting'", (branch, worktree, base, pid, id))

    def finish_agent_run(self, id: int, status: str, *, commits: int | None = None, summary: str | None = None,
                         error: str | None = None) -> bool:
        with self.db:
            return self.db.execute("UPDATE agent_runs SET status = ?, commits = ?, summary = ?, error = ?, finished_at = ?"
                                   " WHERE id = ? AND status IN ('starting', 'running')",
                                   (status, commits, summary, error, _now(), id)).rowcount > 0

    def agent_run(self, id: int) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM agent_runs WHERE id = ?", (id,)).fetchone()

    def agent_runs(self, task: int | None = None, status: tuple[str, ...] = ()) -> list[sqlite3.Row]:
        """新的在前。"""
        where, params = [], []
        if task is not None:
            where.append("task = ?")
            params.append(task)
        if status:
            where.append(f"status IN ({','.join('?' * len(status))})")
            params.extend(status)
        return self.db.execute("SELECT * FROM agent_runs" + (" WHERE " + " AND ".join(where) if where else "")
                               + " ORDER BY id DESC", params).fetchall()

    def add_agent_permission(self, run: int, task: int, tool: str, summary: str, detail: str) -> int:
        with self.db:
            return self.db.execute(
                "INSERT INTO agent_permissions (run, task, tool, summary, detail, status, created_at)"
                " VALUES (?, ?, ?, ?, ?, 'pending', ?)",
                (run, task, tool, summary, detail, _now())).lastrowid

    def agent_permission(self, id: int) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM agent_permissions WHERE id = ?", (id,)).fetchone()

    def agent_permissions(self, *, run: int | None = None, status: str | None = None, limit: int = 30) -> list[sqlite3.Row]:
        """新的在前。"""
        where, params = [], []
        if run is not None:
            where.append("run = ?")
            params.append(run)
        if status is not None:
            where.append("status = ?")
            params.append(status)
        return self.db.execute(
            "SELECT * FROM agent_permissions" + (" WHERE " + " AND ".join(where) if where else "")
            + " ORDER BY id DESC LIMIT ?", [*params, limit]).fetchall()

    def decide_agent_permission(self, id: int, status: str) -> bool:
        with self.db:
            return self.db.execute(
                "UPDATE agent_permissions SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
                (status, _now(), id)).rowcount > 0

    def expire_agent_permissions(self, run: int) -> None:
        with self.db:
            self.db.execute(
                "UPDATE agent_permissions SET status = 'expired', decided_at = ? WHERE run = ? AND status = 'pending'",
                (_now(), run))

    # --- 提醒投递 ---

    def reminded_after(self, conversation_id: int, source: str, conversation: str, sent_at: str) -> bool:
        """同一未回复段里，更早的消息若已提醒过且提醒晚于 sent_at，则旧消息滑出 3 天窗口后不再重复提醒。"""
        rows = self.db.execute(
            "SELECT d.created_at FROM reminder_deliveries d"
            " JOIN messages m ON m.conversation = ? AND m.remote_id = d.remote_id"
            " WHERE d.source = ? AND d.conversation = ? AND d.status != 'cancelled' AND m.sent_at <= ?"
            " AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.conversation = m.conversation AND r.is_me = 1"
            " AND r.bot = 0 AND r.retracted_at IS NULL AND r.sent_at > m.sent_at AND r.sent_at <= ?)",
            (conversation_id, source, conversation, sent_at, sent_at),
        ).fetchall()
        target = datetime.fromisoformat(sent_at)
        return any(datetime.fromisoformat(row["created_at"]) >= target for row in rows)

    def claim_reminder(self, message: sqlite3.Row, mode: str, at: str) -> int | None:
        key = (message["source"], message["conversation_remote_id"], message["remote_id"], mode)
        row = self.db.execute(
            "SELECT status FROM reminder_deliveries WHERE source = ? AND conversation = ? AND remote_id = ? AND mode = ?",
            key).fetchone()
        if row and row["status"] != "cancelled":
            return None
        # 调用发送器之前先持久化 unknown：进程退出后不能把结果未知的操作再次发送。
        with self.db:
            claimed = self.db.execute(
                "INSERT INTO reminder_deliveries (message, source, conversation, remote_id, mode, status, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, 'unknown', ?, ?)"
                " ON CONFLICT (source, conversation, remote_id, mode) DO UPDATE"
                " SET status = 'unknown', updated_at = excluded.updated_at, error = NULL"
                " WHERE reminder_deliveries.status = 'cancelled' RETURNING id",
                (message["id"], *key, at, at)).fetchone()
        return claimed["id"] if claimed else None

    def finish_reminder(self, id: int, status: str, at: str, error: str | None = None) -> None:
        with self.db:
            self.db.execute("UPDATE reminder_deliveries SET status = ?, updated_at = ?, error = ? WHERE id = ?",
                            (status, at, error, id))

    # --- 管家：只有一个对话 ---

    def assistant_turns(self) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM assistant_turns ORDER BY id").fetchall()

    def assistant_request(self, request_id: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM assistant_turns WHERE request_id = ?", (request_id,)).fetchone()

    def claim_assistant_turn(self, request_id: str, question: str, parent: int | None,
                             restart: bool) -> tuple[sqlite3.Row, bool]:
        """登记一轮：同一请求编号只登记一次；对话已前移或上一轮未完成时拒绝，不自动重放。"""
        expected = {"question": question, "parent": parent, "new_round": int(restart)}
        with self.transaction():
            existing = self.assistant_request(request_id)
            if existing:
                if {key: existing[key] for key in expected} != expected:
                    raise AssistantTurnConflict("请求编号已用于其他内容，请刷新对话；未调用模型")
                return existing, False
            latest = self.db.execute("SELECT id, status FROM assistant_turns ORDER BY id DESC LIMIT 1").fetchone()
            if (latest["id"] if latest else None) != parent:
                raise AssistantTurnConflict("对话已更新，请刷新后继续；未调用模型")
            if latest and latest["status"] != "done" and not restart:
                raise ValueError("上次调用未完成、失败或结果未知；请刷新查看，或明确开始新一轮，不会自动重试")
            row = self.db.execute(
                "INSERT INTO assistant_turns (question, parent, new_round, request_id, status, created_at)"
                " VALUES (?, ?, ?, ?, 'unknown', ?) RETURNING *",
                (*expected.values(), request_id, _now())).fetchone()
        return row, True

    def finish_assistant_turn(self, id: int, result: dict | None, error: str | None = None) -> None:
        with self.transaction():
            self.db.execute("UPDATE assistant_turns SET status = ?, result = ?, error = ? WHERE id = ? AND status = 'unknown'",
                            ("failed" if error else "done", json.dumps(result, ensure_ascii=False) if result else None,
                             error, id))

    def set_assistant_result(self, id: int, result: dict) -> None:
        """待确认操作的状态变化写回这一轮的结果。"""
        with self.transaction():
            self.db.execute("UPDATE assistant_turns SET result = ? WHERE id = ?", (json.dumps(result, ensure_ascii=False), id))

    # --- 审计 ---

    def audit(self, actor: str, action: str, target: str, detail: dict, result: str) -> None:
        with self.transaction():
            self.db.execute(
                "INSERT INTO audit (at, actor, action, target, detail, result, via)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (_now(), actor, action, target, json.dumps(detail, ensure_ascii=False), result, self.via),
            )

    def audit_head(self) -> int:
        return self.db.execute("SELECT IFNULL(MAX(id), 0) FROM audit").fetchone()[0]

    def audit_query(self, *, prefixes: tuple[str, ...] = (), exclude: tuple[str, ...] = (), failed: bool = False,
                    actor: str | None = None, search: str = "", since: str | None = None,
                    before: int | None = None, limit: int = 50) -> tuple[list[sqlite3.Row], bool]:
        """新到旧；多取一条判断还有没有更早的。"""
        where, params = [], []
        if prefixes:
            where.append("(" + " OR ".join("action LIKE ?" for _ in prefixes) + ")")
            params += [f"{p}%" for p in prefixes]
        if exclude:
            where.append(f"action NOT IN ({','.join('?' * len(exclude))})")
            params += exclude
        if failed:
            where.append("result LIKE 'error%'")
        if actor:
            where.append("actor = ?")
            params.append(actor)
        if search:
            where.append("(instr(detail, ?) OR instr(target, ?) OR instr(action, ?) OR instr(result, ?))")
            params += [search] * 4
        if since:
            where.append("at >= ?")
            params.append(since)
        if before:
            where.append("id < ?")
            params.append(before)
        sql = "SELECT * FROM audit" + (" WHERE " + " AND ".join(where) if where else "")
        rows = self.db.execute(sql + " ORDER BY id DESC LIMIT ?", (*params, limit + 1)).fetchall()
        return rows[:limit], len(rows) > limit
