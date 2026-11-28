import io
import json

import pytest
from web_support import Adapter, _fill, _msg

from deck import api as api_module
from deck import mcp
from deck.store import Store


@pytest.fixture
def server(config, store, monkeypatch):
    _fill(store, [_msg("me", "ME", "你好", 60), _msg("q", "OTHER", "@李涛 看下", 10)])
    calls = []

    class Platform(Adapter):
        def send(self, conversation, text, reply_to=None, ai=False):
            calls.append(("send", text))

        def retract(self, conversation, raw):
            calls.append(("retract",))

    monkeypatch.setattr(api_module, "adapter_for", lambda source, config: Platform([]))
    s = Store(config.db_path, via="mcp")
    server = mcp.Server(s, config)
    server.calls = calls
    yield server
    s.close()


def call(server, name, **args):
    result = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": {"name": name, "arguments": args}})["result"]
    text = result["content"][0]["text"]
    return result["isError"], text if result["isError"] else json.loads(text)


def test_protocol_and_conservative_tool_set(server):
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
             {"jsonrpc": "2.0", "method": "notifications/initialized"},
             {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
             {"jsonrpc": "2.0", "id": 3, "method": "ping"},
             {"jsonrpc": "2.0", "id": 4, "method": "resources/list"},
             {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "conversations_remove"}}]
    stdin = io.BytesIO(b"".join(json.dumps(m).encode() + b"\n" for m in lines) + b"\n{oops\n")
    stdout = io.BytesIO()
    mcp.run(server, stdin, stdout)
    replies = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert [r["id"] for r in replies] == [1, 2, 3, 4, 5, None]
    assert replies[0]["result"]["protocolVersion"] == "2025-06-18"
    assert [r["error"]["code"] for r in replies[3:]] == [-32601, -32602, -32700]
    tools = {t["name"]: t for t in replies[1]["result"]["tools"]}
    assert {"overview", "messages_attention", "messages_media", "tasks_create", "sync",
            "projects_create", "projects_update", "projects_remove", "projects_conversations", "conversations_update",
            "tasks_agent", "tasks_agent_stop", "tasks_agent_merge", "tasks_agent_cleanup",
            "messages_send_preview", "messages_send_confirm", "messages_edit_confirm", "messages_retract_confirm"} <= tools.keys()
    assert not tools.keys() & {"messages_send", "conversations_remove", "config_update", "ai_configure",
                               "sources_pause", "auth_login", "uploads_create", "assistant_discuss", "agents_decide_permission"}
    confirm = tools["messages_send_confirm"]
    assert set(confirm["inputSchema"]["required"]) == {"operation_id", "conversation", "text", "conversation_name"}
    assert confirm["annotations"]["destructiveHint"] and tools["tasks_agent_merge"]["annotations"]["destructiveHint"]
    assert tools["overview"]["annotations"]["readOnlyHint"]


def test_media_tool_returns_native_image_and_text_attachments(server, store):
    raw_img = {"channel_id": "c", "files": [{"id": "f1", "filename": "err.png", "mime_type": "image/png"}]}
    raw_txt = {"channel_id": "c", "files": [{"id": "f2", "filename": "run.log", "mime_type": "text/plain"}]}
    store.add_messages(1, [
        _msg("img", "OTHER", "![err.png](channel-file:f1) 看图", 5),
        _msg("txt", "OTHER", "日志", 4),
    ], {"ME"})
    img_id = store.db.execute("SELECT id FROM messages WHERE remote_id = 'img'").fetchone()[0]
    txt_id = store.db.execute("SELECT id FROM messages WHERE remote_id = 'txt'").fetchone()[0]
    store.db.execute("UPDATE conversations SET source = 'channel' WHERE id = 1")
    store.db.execute("UPDATE messages SET raw = ? WHERE id = ?", (json.dumps(raw_img), img_id))
    store.db.execute("UPDATE messages SET raw = ? WHERE id = ?", (json.dumps(raw_txt), txt_id))
    store.db.commit()
    store.media_dir.mkdir(exist_ok=True)
    (store.media_dir / f"{img_id}-0.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16)
    (store.media_dir / f"{txt_id}-0.log").write_text("ERROR 502", encoding="utf-8")
    img_res = server.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                             "params": {"name": "messages_media", "arguments": {"id": img_id, "index": 0}}})["result"]
    assert not img_res["isError"] and img_res["content"][0]["type"] == "image" and img_res["content"][0]["mimeType"] == "image/png"
    failed, txt_body = call(server, "messages_media", id=txt_id, index=0)
    assert not failed and "ERROR 502" in txt_body["text"]


def test_task_source_is_declared_and_built_from_local_message(server, store):
    specs = mcp.tools()
    for name in ('tasks_create', 'tasks_update'):
        assert specs[name].spec()['inputSchema']['properties']['source_message_id']['type'] == 'integer'
    message = store.timeline(limit=1)[0]
    failed, body = call(server, 'tasks_create', title='从消息跟进', source_message_id=message['id'],
                        message_ids=[message['id']])
    assert not failed
    task = body['task']
    assert task['project'] == 'mx' and task['message_count'] == 1
    assert task['source'] == {'conversation_id': message['conversation'], 'conversation_name': message['conversation_name'],
                              'message_id': message['id'], 'sender_name': message['sender_name'], 'text': message['text']}
    assert call(server, 'tasks_get', id=task['id'])[1]['messages'][0]['id'] == message['id']
    plain = call(server, 'tasks_create', title='后补来源')[1]['task']
    assert call(server, 'tasks_update', id=plain['id'], source_message_id=message['id'])[1]['task']['source'] == task['source']
    for invalid in (0, True, '1', 9999):
        assert call(server, 'tasks_create', title='无效来源', source_message_id=invalid)[0]
    assert len(store.tasks()) == 2 and server.calls == []


def test_platform_changes_need_a_matching_confirm(server, store):
    conversation = store.conversations()[0]["id"]
    _, body = call(server, "messages_send_preview", conversation=conversation, text="收到")
    plan = body["preview"]
    assert plan["conversation"] == "测试群" and "kind" not in plan
    ok = {"operation_id": plan["operation_id"], "conversation": conversation, "text": "收到", "conversation_name": "测试群"}
    for wrong, error in [({"conversation_name": "别的群"}, "conversation_name 与预览不一致"), ({"text": "改了"}, "与预览不一致"),
                         ({"conversation_name": None}, "缺少参数：conversation_name")]:
        args = {k: v for k, v in {**ok, **wrong}.items() if v is not None}
        failed, text = call(server, "messages_send_confirm", **args)
        assert failed and error in text
    assert server.calls == []
    assert call(server, "messages_send_confirm", **ok)[1]["sent"]

    mine = store.db.execute("SELECT id FROM messages WHERE remote_id = 'me'").fetchone()[0]
    _, body = call(server, "messages_retract_preview", id=mine)
    assert body["preview"]["text"] == "你好" and "kind" not in body["preview"]
    failed, text = call(server, "messages_retract_confirm", id=mine, conversation_name="别的群")
    assert failed and "conversation_name 与预览不一致" in text
    assert not call(server, "messages_retract_confirm", id=mine, conversation_name="测试群")[0]
    assert server.calls == [("send", "收到"), ("retract",)]
    via = {r[0]: r[1] for r in store.db.execute("SELECT action, via FROM audit WHERE action LIKE 'message.%'")}
    assert via == {"message.send": "mcp", "message.retract": "mcp"}
