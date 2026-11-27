"""数据库基线与升级；会话与项目是多对多关联：关联操作、范围、AI 语义与旧接口移除。"""
import json
import sqlite3
from pathlib import Path

import pytest
from web_support import NOW, Adapter, _msg

from deck import actions, ai, api, attention, cli, logview, migrations, search, sending
from deck import config as config_module
from deck import store as store_module
from deck.adapters.base import Conversation, Message
from deck.store import Store
from deck.sync import sync


# --- 数据库结构 ---


V29 = Path(__file__).parent / "fixtures" / "schema_v29.sql"


def _shape(db) -> dict:
    """每张表的列（名称、类型、非空、默认值、主键）、索引和外键。"""
    tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
    return {t: ([tuple(r)[1:] for r in db.execute(f"PRAGMA table_info({t})")],
                sorted((r[1], r[2], r[3], tuple(c[2] for c in db.execute(f"PRAGMA index_info('{r[1]}')")))
                       for r in db.execute(f"PRAGMA index_list({t})")),
                sorted(tuple(r)[2:] for r in db.execute(f"PRAGMA foreign_key_list({t})"))) for t in sorted(tables)}


def test_v29_upgrades_to_the_clean_baseline_and_keeps_data(tmp_path):
    db = sqlite3.connect(tmp_path / "old.db")
    db.executescript(V29.read_text())
    db.executescript("""
        INSERT INTO projects (key, name, created_at) VALUES ('a', 'A', 't');
        INSERT INTO conversations (source, remote_id, name, added_at, mode) VALUES ('dingtalk', 'g1', '群一', 't', 'draft');
        INSERT INTO project_conversations VALUES ('a', 1);
        INSERT INTO messages (conversation, remote_id, sender_id, sender_name, is_me, text, sent_at, raw)
            VALUES (1, 'm', 'u', 'U', 0, '你好', '2026-11-16T00:00:00+00:00', '{}');
        INSERT INTO assistant_turns (scope, request_id, new_round, question, inputs, status, created_at)
            VALUES ('global', 'r', 1, '昨天有谁找我？', '[]', 'done', 't');
        INSERT INTO ai_calls (month, project, input_tokens, output_tokens, status, at) VALUES ('2026-11', 'a', 3, 4, 'done', 't');
        INSERT INTO settings VALUES ('removed_direct', '{}'), ('migrated:reply_to', '1'), ('notify', '{"enabled": true}');
    """)
    db.commit()
    db.close()
    fresh, old = Store(tmp_path / "fresh.db"), Store(tmp_path / "old.db")
    assert _shape(old.db) == _shape(fresh.db)
    assert migrations.version(old.db) == migrations.version(fresh.db) == migrations.BASELINE + len(migrations.STEPS)
    # 数据保留，只去掉不再用的列、旧迁移标记和设置。
    assert [(r["name"], r["mode"]) for r in old.conversations("a")] == [("群一", "draft")]
    assert old.timeline(conversation=1)[0]["text"] == "你好"
    assert [r["question"] for r in old.assistant_turns()] == ["昨天有谁找我？"]
    assert ai.settings(old)["usage"]["total_tokens"] == 7
    assert [r[0] for r in old.db.execute("SELECT key FROM settings")] == ["notify"]
    # 清理步骤可重复执行；外键仍开启，移除会话照常级联。
    with old.transaction():
        migrations._from_v29(old.db)
    assert _shape(old.db) == _shape(fresh.db)
    assert old.db.execute("PRAGMA foreign_keys").fetchone()[0] == 1 and old.remove_conversation(1)
    assert old.db.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == 0
    old.close()
    fresh.close()


def test_databases_older_than_v29_are_refused_untouched(tmp_path):
    for version in (0, 12, 28):
        path = tmp_path / f"v{version}.db"
        db = sqlite3.connect(path)
        db.execute("CREATE TABLE conversations (id INTEGER PRIMARY KEY)")
        db.execute(f"PRAGMA user_version = {version}")
        db.commit()
        db.close()
        with pytest.raises(RuntimeError, match="v29"):
            Store(path)
        db = sqlite3.connect(path)
        assert migrations.version(db) == version
        assert [r[0] for r in db.execute("SELECT name FROM sqlite_master")] == ["conversations"]
        db.close()


# --- 关联存储与范围 ---


def link(store, id, projects):
    current = set(store.conversation_projects(id))
    return actions.update_conversations(store, [id], {"link": list(projects), "unlink": sorted(current - set(projects))})[0]


@pytest.fixture
def linked(store):
    """mx 独占会话 1；shared 同时关联 mx 与 ops；free 未关联任何项目。"""
    store.add_project("ops", "运维", None)
    shared = store.add_conversation(Conversation("channel", "sh", "共享群"), projects=["mx", "ops"])
    free = store.add_conversation(Conversation("channel", "free", "待归类"))
    with store.db:
        store.db.execute("UPDATE conversations SET chat = 'direct'")  # 单聊的消息都算需回复
    for conversation, remote in ((1, "a"), (shared, "b"), (free, "c")):
        store.add_messages(conversation, [Message("channel", f"r-{remote}", "c", "OTHER", "张三", f"你好 {remote}",
                                                  NOW)], {"ME"})
    return shared, free


def test_zero_to_many_links_give_each_message_exactly_once(store, config, linked):
    shared, free = linked
    assert [store.conversation_projects(i) for i in (1, shared, free)] == [["mx"], ["mx", "ops"], []]
    assert [[r["id"] for r in store.conversations(p)] for p in ("mx", "ops")] == [[1, shared], [shared]]
    mx_ids = [r["id"] for r in store.timeline("mx")]
    assert len(mx_ids) == len(set(mx_ids)) == 2 and len(store.timeline("ops")) == 1 and len(store.timeline()) == 3
    for project, expected in (("mx", 2), ("ops", 1), (None, 3)):
        hits = search.messages(store, config, "你好", project)["hits"]
        assert len(hits) == expected
    results = sync(store, lambda _: Adapter([_msg("s1", "OTHER", "同步一次", 5)]), "mx")
    assert [r.conversation["id"] for r in results] == [1, shared]
    sync(store, lambda _: Adapter([_msg("s1", "OTHER", "同步一次", 5)]), "mx")
    count = lambda c: store.db.execute("SELECT COUNT(*) FROM messages WHERE conversation = ? AND remote_id = 's1'", (c,)).fetchone()[0]
    assert (count(1), count(shared), count(free)) == (1, 1, 0)


def test_replacing_links_is_atomic_idempotent_and_keeps_messages(store, linked):
    shared, free = linked
    versions = store.versions()["conversations"]
    row = link(store, free, ["ops", "mx", "ops"])
    assert store.conversation_projects(free) == ["mx", "ops"] and row["id"] == free
    assert store.versions()["conversations"] != versions
    audits = lambda action: store.db.execute("SELECT COUNT(*) FROM audit WHERE action = ?", (action,)).fetchone()[0]
    assert audits("conversation.projects") == 1
    link(store, free, ["mx", "ops"])
    assert audits("conversation.projects") == 1  # 重复提交不再记录
    # 本项目一次替换：只动本项目，保留这些会话与其他项目的关联。
    changed = actions.set_project_conversations(store, "ops", [free])
    assert store.conversation_projects(shared) == ["mx"] and store.conversation_projects(free) == ["mx", "ops"]
    assert {r["id"] for r in changed} == {shared, free}
    actions.set_project_conversations(store, "ops", [free])
    assert audits("project.conversations") == 1
    # 解除关联不删消息、不改档位，也不停止监听。
    mode = store.conversation(shared)["mode"]
    link(store, shared, [])
    assert store.conversation_projects(shared) == [] and store.conversation(shared)["mode"] == mode == "ai"
    assert len(store.timeline(conversation=shared)) == 1 and shared in [r["id"] for r in store.conversations()]
    # 任何一项无效，整体不生效。
    before = [store.conversation_projects(i) for i in (1, shared, free)]
    for call in (lambda: link(store, 1, ["mx", "nope"]),
                 lambda: link(store, 1, "mx"),
                 lambda: link(store, 1, [1]),
                 lambda: actions.set_project_conversations(store, "mx", [1, 999]),
                 lambda: actions.set_project_conversations(store, "mx", [True]),
                 lambda: actions.set_project_conversations(store, "mx", "1")):
        with pytest.raises(ValueError):
            call()
    assert [store.conversation_projects(i) for i in (1, shared, free)] == before
    with pytest.raises(ValueError, match="会话 999 不存在"):
        link(store, 999, [])
    with pytest.raises(LookupError):
        actions.set_project_conversations(store, "nope", [])
    # 项目下还有关联会话时不能删除。
    with pytest.raises(ValueError):
        actions.remove_project(store, "ops")


def test_project_views_include_every_linked_conversation(store, config, linked):
    shared, free = linked
    def owners(project=None):
        return sorted(a.message["conversation"] for a in attention.attention(store, config, project))
    assert owners() == [1, shared, free]  # 全局每条只出现一次
    # 按项目看时关联即算：共享会话的需回复出现在它关联的每个项目里，未关联的不出现。
    assert owners("mx") == [1, shared] and owners("ops") == [shared]


# --- 任务归属 ---


def test_task_from_message_infers_project_only_from_a_single_link(store, linked):
    shared, free = linked
    owner = lambda conversation, **extra: actions.add_task(store, {
        "title": "t", "source_message_id": store.timeline(conversation=conversation)[0]["id"], **extra})["project"]
    assert (owner(1), owner(shared), owner(free)) == ("mx", None, None)
    assert owner(shared, project="ops") == "ops"
    # 默认项目只有一条规则：明确给出且已关联的优先，否则唯一关联，否则留空。
    assert [actions.default_project(store, c, p) for c, p in ((shared, "ops"), (shared, None), (1, "ops"), (free, "mx"))] == [
        "ops", None, "mx", None]
    task = actions.add_task(store, {"title": "固定归属", "source_message_id": store.timeline(conversation=1)[0]["id"]})
    link(store, 1, ["ops"])
    assert store.task(task["id"])["project"] == "mx"  # 关联变化不改已有任务


# --- 接口、旧接口与发送 ---


def test_old_kind_and_move_surfaces_are_gone():
    assert not any(hasattr(actions, name) for name in (
        "move_group", "set_group_kind", "KINDS", "set_group_projects", "set_project_groups", "set_group_mode",
        "set_group_rules", "add_group", "remove_group"))
    assert not any(hasattr(store_module, name) for name in ("guess_kind",))
    assert not any(hasattr(Store, name) for name in ("set_kind", "move_conversation", "group_stats"))
    names = {o.name for o in api.REGISTRY}
    assert not {"conversations.move", "conversations.kind", "conversations.mode", "conversations.rules",
                "conversations.projects"} & names
    assert {"conversations.update", "projects.conversations"} <= names
    assert not any(label.startswith("group.") for label in logview.LABELS)
    assert "conversation.kind" in logview.LABELS and "conversation.move" in logview.LABELS  # 历史记录仍可读


def test_http_contract_for_links(api, store, monkeypatch):
    w = {"X-Deck": "1"}

    store.add_project("ops", "运维", None)
    new, new2 = (store.add_conversation(Conversation("dingtalk", r, r)) for r in ("new", "new2"))
    # 会话由新消息自动加入，没有手动接入接口。
    assert api("POST", "/api/conversations", {"source": "dingtalk", "remote_ids": ["x"]}, w)[0] == 404
    assert api("GET", "/api/conversations/available?source=dingtalk")[0] == 404
    for path in ("/api/conversations?project=mx", "/api/conversations?kind=test"):
        assert api("GET", path)[0] == 400
    # 一个或多个会话一次保存，整批生效；有一个无效就整批不改。
    save = lambda body: api("POST", "/api/conversations/settings", body, w)
    for bad in ({"ids": [new, 999], "mode": "off"}, {"ids": [new], "mode": "bad"}, {"ids": [new]}, {"ids": [], "mode": "off"},
                {"ids": [new], "link": ["nope"]}, {"ids": [new], "projects": ["mx"]}, {"ids": [new], "project": "mx"}):
        assert save(bad)[0] == 400
    assert store.conversation(new)["mode"] == "ai"
    status, body = save({"ids": [new, new2], "mode": "off", "link": ["mx"]})
    assert status == 200 and [(c["id"], c["watch"]["state"], c["projects"]) for c in body["conversations"]] == [
        (new, "off", ["mx"]), (new2, "off", ["mx"])]
    assert not {"project", "kind"} & body["conversations"][0].keys()
    # 加上 / 去掉只动指定的项目，其他关联保留。
    save({"ids": [new2], "link": ["ops"]})
    body = save({"ids": [new, new2], "link": ["ops"], "unlink": ["mx"]})[1]
    assert [c["projects"] for c in body["conversations"]] == [["ops"], ["ops"]]
    save({"ids": [new], "link": ["mx"]})
    assert store.conversation_projects(new) == ["mx", "ops"]
    # 移除多个：删本地消息，全部成功或全部不删。
    assert api("POST", "/api/conversations/remove", {"ids": [new2, 999]}, w)[0] == 400
    assert api("POST", "/api/conversations/remove", {"ids": []}, w)[0] == 400
    assert api("POST", "/api/conversations/remove", {"ids": [new2]}, w)[1] == {"removed": [new2]}
    assert store.conversation(new2) is None and store.conversation(new)
    # 本项目一次替换，保留其他项目的关联。
    status, body = api("POST", "/api/projects/ops/conversations", {"conversation_ids": [1]}, w)
    assert status == 200 and {c["id"]: c["projects"] for c in body["conversations"]} == {1: ["mx", "ops"], new: ["mx"]}
    assert api("POST", "/api/projects/ops/conversations", {"conversation_ids": [1, 999]}, w)[0] == 400
    assert api("POST", "/api/projects/nope/conversations", {"conversation_ids": []}, w)[0] == 404
    assert store.conversation_projects(1) == ["mx", "ops"]
    # 旧路由不存在；概况里会话带关联的项目，项目只给自身信息，不再嵌一份会话。
    for old in ("project", "kind", "projects", "mode", "rules"):
        assert api("POST", f"/api/conversations/1/{old}", {}, w)[0] == 404
    for old in ("/api/conversations/1", "/api/conversations/bulk-mode"):
        assert api("POST", old, {"mode": "off"}, w)[0] == 404
    assert api("DELETE", "/api/conversations/1", None, w)[0] == 404
    overview = api("GET", "/api/overview")[1]
    assert {c["id"]: c["projects"] for c in overview["conversations"]} == {1: ["mx", "ops"], new: ["mx"]}
    assert all("kind" not in c and "project" not in c for c in overview["conversations"])
    assert all(not {"conversations", "awaiting_count"} & p.keys() for p in overview["projects"])
    # 发送预览统一两步，没有群类型字段。
    assert "kind" not in api("POST", "/api/send", {"conversation": 1, "text": "收到"}, w)[1]["preview"]


def test_cli_links_go_through_call(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("DECK_HOME", str(tmp_path / "home"))
    assert cli.main(["init", "--dws", "dws", "--drlee", "drlee"]) == 0
    for key in ("mx", "ops"):
        assert cli.main(["call", "projects.create", json.dumps({"key": key, "name": key})]) == 0
    store = Store(config_module.load().db_path)
    store.add_conversation(Conversation("dingtalk", "g", "群"))
    store.close()
    assert cli.main(["call", "conversations.update", json.dumps({"ids": [1], "link": ["mx", "ops"]})]) == 0
    assert cli.main(["call", "projects.conversations", json.dumps({"project_key": "mx", "conversation_ids": []})]) == 0
    capsys.readouterr()
    assert cli.main(["call", "conversations.list"]) == 0
    assert json.loads(capsys.readouterr().out)["conversations"][0]["projects"] == ["ops"]
    # 和操作注册表重复的子命令已删除，统一用 deck call。
    for old in (["conversation", "list"], ["project", "add", "x", "--name", "x"], ["task", "list"], ["timeline"],
                ["search", "x"], ["send", "1", "--text", "x"], ["log"], ["config", "show"], ["ai", "settings"]):
        with pytest.raises(SystemExit):
            cli.main(old)


def test_send_preview_and_mcp_confirm_share_one_rule(store, config):
    plan = sending.preview(store, config, "cli", {"conversation": 1, "text": "收到", "reply_to": None, "ai": False})
    assert "kind" not in plan and plan["conversation"] == "测试群"
    from deck import mcp
    confirm = mcp.tools()["messages_send_confirm"]
    assert "prod" not in confirm.params and "conversation_name*" in confirm.params


def test_overview_lists_every_conversation_once_with_stats_even_when_unlinked(api, store):
    store.add_project("ops", "运维", None)
    shared = store.add_conversation(Conversation("channel", "sh", "共享群"), projects=["mx", "ops"])
    free = store.add_conversation(Conversation("channel", "free", "待归类"), chat="direct")
    for conversation in (shared, free):
        store.add_messages(conversation, [Message("channel", f"o{conversation}", "c", "OTHER", "张三", "你好", NOW)], {"ME"})
    overview = api("GET", "/api/overview")[1]
    rows = {c["id"]: c for c in overview["conversations"]}
    assert sorted(rows) == [1, shared, free]  # 全局每个会话一条，不因多关联重复
    assert rows[free]["projects"] == [] and rows[free]["unread_count"] == 1
    assert rows[free]["last_message"]["text"] == "你好" and rows[free]["awaiting"] is True
    assert (rows[1]["projects"], rows[shared]["projects"]) == (["mx"], ["mx", "ops"])
    assert [p["key"] for p in overview["projects"]] == ["mx", "ops"]


def test_shared_messages_keep_their_reply_tag_in_every_view(api, store, linked):
    shared, _ = linked
    target = store.timeline(conversation=shared)[0]["id"]
    tag = lambda messages: next(m["awaiting"] for m in messages if m["id"] == target)
    for path in ("/api/timeline?project=ops", "/api/timeline?project=mx", f"/api/timeline?project=ops&around={target}",
                 f"/api/timeline?conversation={shared}&around={target}"):
        status, body = api("GET", path)
        assert status == 200 and tag(body["messages"]) is True, path
    assert api("GET", f"/api/messages/{target}")[1]["message"]["awaiting"] is True
