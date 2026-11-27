import json
import os
import sqlite3
import stat
from datetime import datetime, timedelta, timezone

import pytest

from deck import actions, cli
from deck import config as config_module
from deck.adapters.base import ChatState, Conversation, Message
from deck.store import Store
from deck.sync import refresh_chats, sync


class FakeAdapter:
    source = "dingtalk"

    def __init__(self):
        self.pending: list[Message] = []
        self.sent = []
        self.fail = False

    def chats(self, mine):
        return [ChatState(Conversation(self.source, "cid", "测试群"), False, None)]

    def fetch(self, conversation, cursor):
        if self.fail:
            raise RuntimeError("断线")
        messages, self.pending = self.pending, []
        return messages, max([m.remote_id for m in messages] + [cursor or ""]) or None

    def send(self, conversation, text, reply_to=None, ai=False):
        self.sent.append((conversation, text, reply_to))
        self.pending.append(_message("me-1", "ME", text))

    def self_ids(self, conversation):
        return {"ME"}


def _message(id, sender, text, at=None):
    return Message("dingtalk", id, "cid", sender, "李涛" if sender == "ME" else "张三",
                   text, at or datetime.now(timezone.utc))


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path / "deck.db")
    s.add_project("mx", "Management-X", None)
    yield s
    s.close()


def test_db_file_is_private(tmp_path):
    Store(tmp_path / "deck.db").close()
    assert stat.S_IMODE(os.stat(tmp_path / "deck.db").st_mode) == 0o600


def test_sync_stores_new_messages_once_and_marks_mine(store):
    adapter = FakeAdapter()
    id = store.add_conversation(Conversation("dingtalk", "cid", "测试群"), projects=["mx"])
    adapter.pending = [_message("a", "OTHER", "有个 bug"), _message("b", "ME", "我看看")]
    [result] = sync(store, lambda _: adapter)
    assert result.added == 2 and result.error is None
    adapter.pending = [_message("b", "ME", "我看看")]
    assert sync(store, lambda _: adapter)[0].added == 0
    rows = store.timeline("mx")
    assert [(r["text"], r["is_me"]) for r in rows] == [("有个 bug", 0), ("我看看", 1)]
    assert store.conversation(id)["cursor"] == "b"
    assert [r["text"] for r in store.timeline(mine=True)] == ["我看看"]


def test_one_failing_conversation_does_not_stop_others(store):
    good, bad = FakeAdapter(), FakeAdapter()
    bad.fail = True
    store.add_conversation(Conversation("dingtalk", "cid", "坏的"), projects=["mx"])
    store.add_conversation(Conversation("channel", "ch", "好的"), projects=["mx"])
    good.pending = [_message("a", "OTHER", "hi")]
    results = sync(store, lambda source: bad if source == "dingtalk" else good)
    assert results[0].error == "断线"
    assert results[1].added == 1


def test_chats_with_new_messages_join_automatically_and_track_platform_reads(store):
    chat = Conversation("dingtalk", "d1", "张三")
    group = Conversation("dingtalk", "g1", "需求群")
    now = datetime.now(timezone.utc).replace(microsecond=0)

    class Chats(FakeAdapter):
        def __init__(self, chat_at, group_at=None, read=None, unread=None):
            super().__init__()
            self.states = [ChatState(group, False, group_at), ChatState(chat, True, chat_at, read, unread)]
            self.pending = [_message("old", "OTHER", "四天前", now - timedelta(days=4)),
                            _message("new", "OTHER", "在吗", now - timedelta(minutes=5))]

        def chats(self, mine):
            return self.states

    # 第一次只记下平台上的最新时间，已有会话一个都不加。
    assert refresh_chats(store, Chats(now - timedelta(hours=1))) == [] and store.conversations() == []
    # 之后有新消息的会话自动加入：仅监听，单聊全部计入；只补 3 天内的，并按平台已读定位置。
    assert refresh_chats(store, Chats(now, read=now - timedelta(minutes=10))) == []
    [row] = store.conversations()
    id = row["id"]
    assert (row["remote_id"], row["chat"], row["mode"], json.loads(row["rules"] or "{}").get("scope", "all")) == (
        "d1", "direct", "listen", "all")
    assert [r["text"] for r in store.timeline(conversation=id)] == ["在吗"]
    assert row["seen_at"] == (now - timedelta(minutes=10)).isoformat()
    # 丢掉了 3 天前的：本地从 3 天前起才完整；平台读到的位置比它晚，未读数是准的。
    assert now - timedelta(days=3, minutes=1) < datetime.fromisoformat(row["history_from"]) < now - timedelta(days=2)
    assert store.unread_counts()[id] == (1, False, store.timeline(conversation=id)[0]['id'])
    refresh_chats(store, Chats(now, group_at=now + timedelta(seconds=1)))
    group_row = next(r for r in store.conversations() if r["remote_id"] == "g1")
    assert (group_row["mode"], json.loads(group_row["rules"])["scope"]) == ("listen", "mentions")

    # 已有单聊比的是本地最后一条消息的时间，不是上次同步的时刻。
    store.add_messages(id, [Message("dingtalk", "m1", "d1", "U2", "张三", "还在吗", now)], set())
    assert refresh_chats(store, Chats(now.replace(microsecond=500000))) == []
    assert refresh_chats(store, Chats(now + timedelta(seconds=1))) == [id]
    # 平台上还剩 1 条未读：更早的都算读过；读到哪里只往后推。
    refresh_chats(store, Chats(now, unread=1))
    assert store.conversation(id)["seen_at"] == (now - timedelta(minutes=5)).isoformat()
    refresh_chats(store, Chats(now, read=now - timedelta(hours=1)))
    assert store.conversation(id)["seen_at"] == (now - timedelta(minutes=5)).isoformat()
    # 停止监听的不同步；移除后要等对方再发新消息才回来。
    store.set_mode(id, "off")
    assert refresh_chats(store, Chats(now + timedelta(minutes=1))) == []
    actions.remove_conversations(store, [id])
    assert refresh_chats(store, Chats(now + timedelta(minutes=1))) == []
    assert [r["remote_id"] for r in store.conversations()] == ["g1"]
    refresh_chats(store, Chats(now + timedelta(minutes=2)))
    assert sorted(r["remote_id"] for r in store.conversations()) == ["d1", "g1"]


def test_prune_removes_only_older_than_retention(store):
    id = store.add_conversation(Conversation("dingtalk", "cid", "群"), projects=["mx"])
    old = datetime.now(timezone.utc) - timedelta(days=31)
    store.add_messages(id, [_message("old", "OTHER", "旧", old), _message("kept", "OTHER", "任务证据", old),
                            _message("new", "OTHER", "新")], set())
    kept = next(r["id"] for r in store.timeline() if r["text"] == "任务证据")
    task = store.add_task({"title": "t", "description": "", "project": None, "status": "todo", "priority": "medium",
                           "due": None, "source": None, "created_by": "me"})
    store.link_task_message(task, kept, "me")
    assert store.prune(30) == 1
    assert [r["text"] for r in store.timeline()] == ["任务证据", "新"]
    store.remove_task(task)
    assert store.prune(30) == 1


@pytest.fixture
def deck_home(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DECK_HOME", str(tmp_path / "home"))
    adapter = FakeAdapter()
    monkeypatch.setattr("deck.api.adapter_for", lambda source, config: adapter)
    assert cli.main(["init", "--dws", "dws", "--drlee", "drlee"]) == 0
    store = Store(config_module.load().db_path)
    store.add_project("mx", "Management-X", None)
    store.add_conversation(Conversation("dingtalk", "cid", "测试群"), projects=["mx"])
    store.close()
    capsys.readouterr()
    return adapter


def call(capsys, name, params=None):
    """deck call：成功返回 JSON 结果，失败返回 None。"""
    code = cli.main(["call", name, json.dumps(params or {})])
    out = capsys.readouterr().out
    return json.loads(out) if code == 0 else None


def test_cli_ai_commands_and_call_share_the_core(deck_home, capsys):
    assert not call(capsys, "ai.settings")["settings"]["enabled"]
    assert cli.main(["ai", "configure", '{"model":"compatible-placeholder"}']) == 0
    assert cli.main(["ai", "ask", "你好"]) == 1
    capsys.readouterr()
    deck_home.pending.append(_message("old-search", "OTHER", "命令行搜索词"))
    assert call(capsys, "sync")
    assert call(capsys, "messages.search", {"q": "命令行搜索词"})["hits"][0]["message"]["remote_id"] == "old-search"


def test_send_through_call_previews_then_confirms_only_once(deck_home, capsys):
    preview = call(capsys, "messages.send", {"conversation": 1, "text": "收到", "ai": True})["preview"]
    # 只预览不发；钉钉自己会标「通过 AI 发送」，不加文字前缀。
    assert deck_home.sent == [] and preview["text"] == "收到"
    confirm = {"confirm": True, "operation_id": preview["operation_id"]}
    assert call(capsys, "messages.send", confirm)["sent"] and call(capsys, "messages.send", confirm)["sent"]
    assert deck_home.sent == [("cid", "收到", None)]
    mine = call(capsys, "messages.timeline", {"conversation": 1, "mine": True})["messages"]
    assert [(m["text"], m["ai"]) for m in mine] == [("收到", True)]
    entry = call(capsys, "log.query", {"category": "message"})["entries"][0]
    assert (entry["actor"], entry["as_ai"], entry["label"]) == ("me", True, "发送消息")


def test_ai_sent_is_marked_whenever_the_message_lands(store):
    from types import SimpleNamespace

    from deck import actions

    adapter = FakeAdapter()
    id = store.add_conversation(Conversation("dingtalk", "cid", "测试群"), projects=["mx"])
    config = SimpleNamespace(ai_prefix="")
    real_send = adapter.send

    # 监听在发送命令返回前就把消息同步进库。
    def send_and_listen(*args, **kwargs):
        real_send(*args, **kwargs)
        sync(store, lambda _: adapter, conversation=id)

    adapter.send = send_and_listen
    actions.send(store, config, lambda _: adapter, id, "收到", None, ai=True)

    # 平台过一会儿才让新消息出现在列表里：发送时回读不到，下一次同步才入库，标记不能丢。
    adapter.send = lambda conversation, text, reply_to=None, ai=False: None
    result = actions.send(store, config, lambda _: adapter, id, "稍后", None, ai=True)
    assert result["message_id"] is None and result["sync_error"]
    adapter.pending.append(_message("me-2", "ME", "稍后"))
    sync(store, lambda _: adapter, conversation=id)
    assert [(r["text"], r["ai_sent"]) for r in store.db.execute("SELECT text, ai_sent FROM messages ORDER BY id")] \
        == [("收到", 1), ("稍后", 1)]


def test_serve_banner_only_shows_login_code_when_given():
    known = [{"kind": "local", "url": "http://127.0.0.1:8765/", "label": "本机", "secure": True}]
    assert "code=abc" in cli._serve_banner(known, "abc", watching=True)
    background = cli._serve_banner(known, None, watching=True)
    assert "code=" not in background and "deck access link" in background


def test_log_over_limit_moves_to_backup_and_restarts(tmp_path):
    path = tmp_path / "server.out.log"
    path.write_text("旧日志" * 10)
    with open(path, "a") as stream:
        cli._trim_log(stream, limit=1 << 20)
        assert path.read_text() == "旧日志" * 10
        cli._trim_log(stream, limit=10)
        stream.write("新日志\n")
    assert path.read_text() == "新日志\n"
    backup = tmp_path / "server.out.log.1"
    assert backup.read_text() == "旧日志" * 10
    assert stat.S_IMODE(backup.stat().st_mode) == 0o600


def test_task_source_and_links_are_saved_atomically(store):
    conversation = store.add_conversation(Conversation('dingtalk', 'cid', '测试群'), projects=['mx'])
    store.add_messages(conversation, [_message('a', 'OTHER', '来源'), _message('b', 'OTHER', '关联')], {'ME'})
    with store.db:
        store.db.execute("CREATE TRIGGER fail_link BEFORE INSERT ON task_messages WHEN NEW.message = 2"
                         " BEGIN SELECT RAISE(ABORT, '模拟关联失败'); END")
    with pytest.raises(sqlite3.IntegrityError, match='模拟关联失败'):
        actions.add_task(store, {'title': '失败不留半条任务', 'source_message_id': 1, 'message_ids': [2]})
    assert store.tasks() == [] and store.db.execute('SELECT COUNT(*) FROM task_messages').fetchone()[0] == 0
    task = actions.add_task(store, {'title': '保留原来源', 'source_message_id': 1})
    with pytest.raises(sqlite3.IntegrityError, match='模拟关联失败'):
        actions.update_task(store, task['id'], {'title': '不应生效', 'source_message_id': 2})
    assert actions.task_dict(store.task(task['id'])) == task
    assert store.task_message_ids(task['id']) == [1]
    assert not store.db.execute("SELECT 1 FROM audit WHERE action = 'task.update'").fetchone()


def test_call_runs_registered_operations_and_records_the_entry(deck_home, capsys):
    assert cli.main(["call"]) == 0
    listed = capsys.readouterr().out
    assert "tasks.create" in listed and "auth.login" not in listed
    assert cli.main(["call", "tasks.create", '{"title": "对齐接口", "project": "mx"}']) == 0
    task = json.loads(capsys.readouterr().out)["task"]
    assert cli.main(["call", "tasks.get", json.dumps({"id": task["id"]})]) == 0
    assert json.loads(capsys.readouterr().out)["task"]["title"] == "对齐接口"
    assert cli.main(["call", "auth.login", "{}"]) == 1
    assert cli.main(["call", "tasks.create", "[]"]) == 1
    s = Store(config_module.load().db_path)
    assert s.db.execute("SELECT via FROM audit WHERE action = 'task.add'").fetchone()[0] == "cli"
    s.close()


def test_removed_poll_interval_left_in_old_settings_does_not_block_start(tmp_path):
    config_module.init(tmp_path, None, None)
    store = Store(tmp_path / "deck.db")
    store.set_setting("runtime_config", {"poll_seconds": 300, "retention_days": 9})
    assert config_module.load(tmp_path).retention_days == 9
    store.close()
