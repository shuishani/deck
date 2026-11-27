"""网页接口：消息、会话设置（档位、需回复范围）与待处理。"""
import json
import time
from dataclasses import replace
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from web_support import NOW, FakeProc, _fill, _msg

from deck.adapters import Conversation
from deck.attention import attention
from deck.store import Store
from deck.sync import sync
from deck.watcher import Watcher


def test_retention_setting_does_not_hide_stored_unhandled_mentions(api, config, store):
    _fill(store, [_msg("still-waiting", "OTHER", "@李涛 两天前的问题", 60 * 48)])
    before = [a.message["remote_id"] for a in attention(store, config, now=NOW)]
    assert "still-waiting" in before
    assert api("POST", "/api/config", {"retention_days": 1}, {"X-Deck": "1"})[0] == 200
    messages = [m for t in api("GET", "/api/attention")[1]["threads"] for m in t["messages"]]
    assert any(m["remote_id"] == "still-waiting" for m in messages)
    assert store.message_by_remote(1, "still-waiting") is not None


def test_search_http_finds_old_messages_and_timeline_around(api, store):
    _fill(store, [_msg(f'search-{i}', 'OTHER', '旧的唯一搜索词' if i == 0 else f'后来消息{i}', 500-i) for i in range(230)])
    _, result = api('GET', '/api/search?q=%E6%97%A7%E7%9A%84%E5%94%AF%E4%B8%80%E6%90%9C%E7%B4%A2%E8%AF%8D')
    assert len(result['hits']) == 1
    hit = result['hits'][0]['message']
    status, around = api('GET', f'/api/timeline?conversation=1&around={hit["id"]}')
    assert status == 200 and any(m['id'] == hit['id'] for m in around['messages'])


@pytest.mark.parametrize("hour, minute, muted", [(21, 59, False), (22, 0, True), (1, 0, True), (6, 0, False)])
def test_global_quiet_hours_cross_midnight_using_server_local_time(store, hour, minute, muted):
    from deck import notify

    notify.configure(store, {"quiet_start": "22:00", "quiet_end": "06:00"})
    now = datetime.now().astimezone().replace(hour=hour, minute=minute)
    assert notify.quiet(store, now) is muted


def test_conversation_settings_only_filter_attention_not_messages(api, store, config):
    _fill(store, [_msg("mention", "OTHER", "@李涛 看下", 10),
                  _msg("issue", "OTHER", "上传失败", 9)])
    w = {"X-Deck": "1"}
    save = lambda body: api("POST", "/api/conversations/settings", {"ids": [1], **body}, w)
    rules = {"scope": "mentions", "keywords": []}
    assert save({"rules": rules})[0] == 200
    assert len(attention(store, config, now=NOW)) == 2
    assert len(store.timeline()) == 4
    assert api("GET", "/api/conversations")[1]["conversations"][0]["rules"] == rules
    rules.update(scope="keywords", keywords=["上传"])
    assert save({"rules": rules})[0] == 200
    assert [a.message["text"] for a in attention(store, config, now=NOW)] == ["上传失败"]
    rules.update(scope="off")
    assert save({"rules": rules})[0] == 200
    assert attention(store, config, now=NOW) == []
    rules.update(scope="all")
    save({"rules": rules})
    assert len(attention(store, config, now=NOW)) == 3
    # 一次保存是原子的：任何一项无效，档位、范围、关联都不变。
    for body in ({"mode": "off", "link": ["nope"]}, {"mode": "off", "rules": {"scope": "bad"}},
                 {"mode": "bad", "unlink": []}, {"rules": rules, "kind": "test"}, {"link": ["mx"], "unlink": ["mx"]}):
        assert save(body)[0] == 400
    row = store.conversation(1)
    assert (row["mode"], store.conversation_projects(1)) == ("ai", ["mx"]) and len(attention(store, config, now=NOW)) == 3
    # 禁用：不再拉取、不进待处理，消息保留；恢复后照常。
    assert save({"mode": "off"})[1]["conversations"][0]["watch"]["state"] == "off"
    assert attention(store, config, now=NOW) == [] and len(store.timeline()) == 4
    assert api("POST", "/api/sync", {}, w)[1]["results"] == []
    status, body = save({"mode": "listen", "rules": {"scope": "mentions"}, "unlink": ["mx"]})
    assert status == 200 and [(c["mode"], c["projects"]) for c in body["conversations"]] == [("listen", [])]
    assert len(attention(store, config, now=NOW)) == 2


def test_direct_chat_needs_reply_until_i_answer(store, config):
    with store.db:
        store.db.execute("UPDATE conversations SET chat = 'direct'")
    _fill(store, [_msg("old", "OTHER", "上周的事", 60 * 24 * 4), _msg("ask", "OTHER", "在吗", 30)])
    assert [a.message["remote_id"] for a in attention(store, config, now=NOW)] == ["ask"]
    _fill(store, [_msg("answer", "ME", "在", 20)])
    assert attention(store, config, now=NOW) == []


def test_agents_and_messages_read_on_the_platform_do_not_need_me(store, config):
    agent = replace(_msg("agent", "BOT2", "@李涛 我是 AI 助手", 15), bot=True)
    _fill(store, [_msg("me", "ME", "你好", 60), agent, _msg("q1", "OTHER", "@李涛 看下", 10),
                  _msg("q2", "OTHER", "@李涛 还有这个", 5)])
    assert [a.message["remote_id"] for a in attention(store, config, now=NOW)] == ["q1", "q2"]
    store.set_seen(1, NOW - timedelta(minutes=10))
    assert [a.message["remote_id"] for a in attention(store, config, now=NOW)] == ["q2"]
    assert store.unread_counts()[1][:2] == (1, False)


@pytest.mark.parametrize("rules", [
    {"scope": "bad"}, {"scope": "keywords", "keywords": []}, {"quiet_start": "22:00"}, {"keywords": "bug"},
])
def test_reply_scope_rejects_invalid_values(api, rules):
    assert api("POST", "/api/conversations/settings", {"ids": [1], "rules": rules}, {"X-Deck": "1"})[0] == 400


def test_attention_follows_reply_scope_until_handled(store, config):
    _fill(store, [
        _msg("old", "ME", "早上好", 300),
        _msg("q1", "OTHER", "@李涛 这个看下", 240),
        _msg("a1", "ME", "好的", 200),
        _msg("chat", "OTHER", "大家好", 100),
        _msg("bug", "OTHER", "上传一直失败，怎么回事", 95),
        replace(_msg("bot", "BOT", "排版反馈已收到 @李涛 失败", 90), bot=True),
        _msg("q3", "OTHER", "@李涛 再看下", 30),
    ])
    items = attention(store, config, now=NOW)
    ids = lambda: [a.message["remote_id"] for a in attention(store, config, now=NOW)]
    # 群聊默认仅 @我；我之后说过话不算处理：没引用回复、没标记，就还在。
    assert [a.message["remote_id"] for a in items] == ["q1", "q3"]
    # 超时跟推送等待时间：不推送就不标；设了等待时间，超过才标。
    store.set_setting("notify", {"wait": {"work": None, "off": None}})
    assert not any(a.overdue for a in attention(store, config, now=NOW))
    store.set_setting("notify", {"wait": {"work": 120, "off": 120}})
    assert [a.overdue for a in attention(store, config, now=NOW)] == [True, False]
    store.set_handled(items[0].message["id"], True)
    assert ids() == ["q3"]
    # 选了全部：别人发的每条都算（机器人除外），我之后在群里说过话就算回了；@我 的仍要引用回复或标记。
    store.set_rules(1, {"scope": "all", "keywords": []})
    assert ids() == ["chat", "bug", "q3"]
    _fill(store, [_msg("a2", "ME", "收到", 10)])
    assert ids() == ["q3"]


def test_quote_reply_clears_and_replies_to_me_count(store, config):
    _fill(store, [
        _msg("q", "OTHER", "@李涛 在吗", 50),
        replace(_msg("r", "ME", "在", 40), reply_to="q"),
        replace(_msg("to-me", "OTHER", "收到你的消息了", 30), reply_to="r"),
    ])
    assert [a.message["remote_id"] for a in attention(store, config, now=NOW)] == ["to-me"]


def test_old_messages_drop_out_unless_they_mention_me(store, config):
    store.set_rules(1, {"scope": "all", "keywords": []})
    store.add_messages(1, [_msg("me", "ME", "早", 60 * 24 * 5), _msg("old", "OTHER", "页面白屏了", 60 * 24 * 4),
                           _msg("old-q", "OTHER", "@李涛 看下", 60 * 24 * 4)], {"ME"})
    assert "old" not in [a.message["remote_id"] for a in attention(store, config, now=NOW)]
    assert "old-q" in [a.message["remote_id"] for a in attention(store, config, now=NOW)]


def _wait(condition):
    deadline = time.monotonic() + 5
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.02)
    assert condition()


def _event(conversation_id):
    return json.dumps({"type": "user_im_message_receive_group_all", "conversation_id": conversation_id}) + "\n"


def test_dingtalk_streams_sync_the_conversation_and_discover_new_ones(store, config):
    direct = store.add_conversation(Conversation("dingtalk", "d1", "张三"), chat="direct")
    muted = store.add_conversation(Conversation("dingtalk", "muted", "吵闹群"), mode="off")
    argvs, synced, refreshed = [], [], []

    def popen(argv, **_):
        argvs.append(argv)
        group = "all-group" in argv
        lines = [_event("cid"), _event("muted"), _event("new-g"), _event("new-g")] if group else [_event("d1")]
        return FakeProc(lines, ["[event] ready event_key=x\n"])

    def refresh(sources):
        # 读会话列表时发现了新群（真实情况由 sync.refresh_chats 自动加入）。
        refreshed.append(sources)
        other = Store(config.db_path)
        other.add_conversation(Conversation("dingtalk", "new-g", "新群"), mode="listen")
        other.close()
        return []

    watcher = Watcher(config, sync_one=synced.append, popen=popen, refresh_chats=refresh)
    watcher._remember(store.conversations())
    watcher._reconcile({"channel"})
    try:
        _wait(lambda: watcher.status(1)[1] and watcher.status(direct)[1])
    finally:
        for stream in watcher._streams.values():
            stream.stop()
    assert sorted(a[a.index("--kind") + 1] for a in argvs) == ["all-direct", "all-group"]
    # 来消息只同步那个会话；停止监听的不同步也不重新加入；没见过的会话只重读一次列表，加入后照常同步。
    new_id = next(r["id"] for r in store.conversations() if r["remote_id"] == "new-g")
    assert sorted(synced) == sorted([1, direct, new_id, new_id]) and muted not in synced
    assert refreshed == [["dingtalk"]]
    # 进程退出后按群聊、单聊各自退回轮询并给出原因。
    assert watcher.status(1)[0] == watcher.status(direct)[0] == "poll"
    assert "监听断开" in watcher.status(1)[1]


def test_channel_event_stream_syncs_only_the_changed_conversation(store, config):
    group = store.add_conversation(Conversation("channel", "ch-1", "频道"))
    direct = store.add_conversation(Conversation("channel", "dm-1", "张三"), chat="direct")
    lines = [
        {"type": "lifecycle", "event": "session.started"},
        {"type": "event", "event_type": "message.created", "cursor": "c1", "refs": {"channel_id": "dm-1"},
         "data": {"message": {"text": "别人的正文"}}},
        {"type": "event", "event_type": "message.created", "cursor": "c2", "refs": {"channel_id": "not-added"}},
        {"type": "event", "event_type": "channel.read_updated", "cursor": "c3", "refs": {"channel_id": "ch-1"}},
    ]
    # 出错时 drlee 打一份多行 JSON；里面单独一行的字符串也是合法 JSON。
    failed = '{\n"type": "failed",\n"error": {\n"hints": [\n"drlee auth login"\n],\n"message": "登录已过期"\n}\n}\n'
    argvs, synced, refreshed = [], [], []

    def popen(argv, **_):
        argvs.append(argv)
        return FakeProc([json.dumps(line) + "\n" for line in lines] + [failed], [])

    watcher = Watcher(config, sync_one=synced.append, popen=popen,
                      refresh_chats=lambda sources: refreshed.append(sources) or [])
    watcher._remember(store.conversations())
    watcher._reconcile({"dingtalk"})
    channel = watcher._streams["channel"]
    try:
        _wait(lambda: watcher.status(group)[1])
    finally:
        channel.stop()
    assert argvs == [[config.tools["drlee"], "--json", "events", "watch",
                      "--type", "message.*", "--type", "channel.read_updated"]]
    # 消息事件只同步那一个会话；没见过的会话和已读事件都重读 channel 会话列表。
    assert synced == [direct] and refreshed == [["channel"], ["channel"]]
    # 没有续接位置的首次连接要补一轮全量同步；重启时从最后的位置接着收。
    assert watcher._catch_up.is_set()
    assert channel.argv()[-2:] == ["--after", "c3"]
    assert watcher.status(group) == watcher.status(direct) == ("poll", "监听断开（退出码 0）：登录已过期")


def test_channel_is_not_polled_while_its_events_are_live(store, config):
    group = store.add_conversation(Conversation("channel", "ch-1", "频道"))
    synced, refreshed = [], []
    watcher = Watcher(config, sync_one=synced.append, popen=lambda argv, **_: FakeProc([], []),
                      refresh_chats=lambda sources: refreshed.append(sources) or [])
    watcher._streams["channel"] = SimpleNamespace(connected=True, error=None, stop=lambda: None)
    watcher.start()
    try:
        _wait(lambda: refreshed)
        watcher.wake()
        _wait(lambda: len(refreshed) >= 2)
    finally:
        watcher.stop()
    # 首轮是兜底全量；之后推送在线的 channel 既不轮询会话，也不查会话列表。
    assert refreshed[:2] == [["dingtalk", "channel"], ["dingtalk"]]
    assert synced.count(group) == 1 and watcher.status(group) == ("realtime", None)


def test_overview_counts_and_awaiting(api):
    status, body = api("GET", "/api/overview")
    assert status == 200
    [row] = body["conversations"]
    assert row["projects"] == ["mx"] and row["awaiting"] is True
    # 接入前的消息，平台上和 deck 里都没看过也算未读；我自己的不算。
    assert (row["unread_count"], row["unread_awaiting"]) == (1, True)
    assert row["last_message"]["text"] == "@李涛 看下"
    assert row["watch"]["state"] == "poll"


def test_timeline_marks_awaiting_and_pages(api):
    _, body = api("GET", "/api/timeline?limit=1")
    assert [m["text"] for m in body["messages"]] == ["@李涛 看下"]
    assert body["messages"][0]["awaiting"] is True and body["has_more"]
    _, older = api("GET", f"/api/timeline?limit=5&before={body['messages'][0]['id']}")
    assert [m["text"] for m in older["messages"]] == ["你好"]
    assert not older["has_more"]


def test_viewing_in_deck_clears_unread_but_not_awaiting(api, store):
    def view(remote_id):
        return api("POST", f"/api/messages/{store.message_by_remote(1, remote_id)['id']}/viewed", {}, {"X-Deck": "1"})[0]

    def unread():
        [row] = api("GET", "/api/overview")[1]["conversations"]
        return row["unread_count"], row["unread_awaiting"], row["awaiting"]

    _fill(store, [_msg("chat", "OTHER", "大家下午好", 9), _msg("q2", "OTHER", "@李涛 在吗", 8)])
    assert unread() == (3, True, True)
    # 打开会话时定位到第一条未读。
    first = lambda: api("GET", "/api/overview")[1]["conversations"][0]["unread_from"]
    assert first() == next(m["id"] for m in store.timeline(conversation=1) if not m["is_me"])
    # 读到的位置早于本地完整历史的起点：更早的未读没拉到本地，显示为「N+」。
    more = lambda: api("GET", "/api/overview")[1]["conversations"][0]["unread_more"]
    assert more() is False
    store.set_history_from(1, NOW - timedelta(minutes=60))
    assert more() is True
    store.set_seen(1, NOW - timedelta(minutes=60))
    assert more() is False and unread() == (3, True, True)
    before, seen = store.versions(), store.conversation(1)["seen_at"]
    assert view("q2") == 200
    # 看过只清未读：平台已读位置不动，没回的仍要回。
    assert unread() == (0, False, True) and store.conversation(1)["seen_at"] == seen and first() is None
    after = store.versions()
    assert after["conversations"] != before["conversations"] and after["messages"] == before["messages"]
    # 只往后推；之后的新消息重新计数，不含需回复的不提示。
    assert view("q") == 200 and unread() == (0, False, True)
    _fill(store, [_msg("chat2", "OTHER", "收到", 5)])
    assert unread() == (1, False, True) and first() == store.message_by_remote(1, "chat2")["id"]
    _fill(store, [_msg("q3", "OTHER", "@李涛 看下", 4)])
    assert unread() == (2, True, True)
    # 平台上读过，未读和需回复都消失。
    store.set_seen(1, datetime.fromisoformat(store.message_by_remote(1, "q3")["sent_at"]))
    assert unread() == (0, False, False)
    assert api("POST", "/api/messages/999/viewed", {}, {"X-Deck": "1"})[0] == 404


def test_attention_groups_by_conversation_and_handles_a_group_at_once(api, store):
    w = {"X-Deck": "1"}
    # 同一会话连着 @我 几条算一项；不像问题、没 @我 的群消息不算。
    _fill(store, [_msg("q2", "OTHER", "@李涛 在吗", 8), _msg("q3", "OTHER", "@李涛 1", 7), _msg("bug", "OTHER", "登录报错了", 150)])
    threads = api("GET", "/api/attention")[1]["threads"]
    assert [[m["remote_id"] for m in t["messages"]] for t in threads] == [["q", "q2", "q3"]]
    assert threads[0]["waiting_minutes"] >= 10 and threads[0]["conversation_id"] == 1
    # 概览一并带上需回复，网页一个请求拿全，后端只算一次。
    assert api("GET", "/api/overview")[1]["threads"] == threads
    # 一项的全部消息一次标记已处理，也能一次撤销；有一条不存在就都不改。
    ids = [m["id"] for m in threads[0]["messages"]]
    assert api("POST", "/api/messages/handled", {"ids": ids + [999]}, w)[0] == 400
    assert api("POST", "/api/messages/handled", {"ids": ids}, w)[0] == 200
    assert api("GET", "/api/attention")[1]["threads"] == []
    assert api("POST", "/api/messages/handled", {"ids": ids, "handled": False}, w)[0] == 200
    assert len(api("GET", "/api/attention")[1]["threads"][0]["messages"]) == 3
    assert api("POST", f"/api/messages/{ids[0]}/handled", {}, w)[0] == 404


def test_paused_source_is_neither_listened_nor_polled(store, config):
    store.set_source_paused("dingtalk", True)
    synced, started, refreshed = [], [], []
    watcher = Watcher(config, sync_one=synced.append, popen=lambda argv, **_: started.append(argv) or FakeProc([], []),
                      refresh_chats=lambda sources: refreshed.append(sources) or [])
    watcher.start()
    try:
        _wait(lambda: refreshed)
    finally:
        watcher.stop()
    assert synced == [] and refreshed == [["channel"]]
    assert [argv[0] for argv in started] == [config.tools["drlee"]]
    assert sync(store, lambda _: None) == []


def test_only_one_watcher_runs_per_deck_home(store, config):
    # 第二个监听进程会重复开平台监听，并把前一个正在起草的回复标为结果未知。
    for source in ("dingtalk", "channel"):
        store.set_source_paused(source, True)
    make = lambda: Watcher(config, sync_one=lambda _: None, popen=lambda argv, **_: None, refresh_chats=lambda _: [])
    first = make()
    first.start()
    try:
        with pytest.raises(RuntimeError, match="已有 deck 在监听"):
            make().start()
    finally:
        first.stop()
    again = make()
    again.start()
    again.stop()


def test_pause_and_resume_a_source(api):
    w = {"X-Deck": "1"}
    assert len(api("POST", "/api/sync", {"source": "dingtalk"}, w)[1]["results"]) == 1
    assert api("POST", "/api/sync", {"source": "channel"}, w)[1]["results"] == []
    assert api("POST", "/api/sources/dingtalk/paused", {"paused": True}, w)[0] == 200
    assert api("POST", "/api/sync", {"source": "dingtalk"}, w)[0] == 409
    source = next(s for s in api("GET", "/api/sources")[1]["sources"] if s["source"] == "dingtalk")
    assert source["paused"] is True and "auth_state" in source["health"]
    [row] = api("GET", "/api/overview")[1]["conversations"]
    assert row["watch"] == {**row["watch"], "state": "paused", "error": None}
    api("POST", "/api/sources/dingtalk/paused", {"paused": False}, w)
    source = next(s for s in api("GET", "/api/sources")[1]["sources"] if s["source"] == "dingtalk")
    assert source["paused"] is False and "auth_state" in source["health"]
    assert api("POST", "/api/sources/feishu/paused", {"paused": True}, w)[0] == 400
