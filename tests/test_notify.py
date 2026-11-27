import io
import json
import re
import urllib.error
import urllib.parse

import pytest

from deck import content, notify


@pytest.fixture
def keys(monkeypatch):
    saved = {}
    monkeypatch.setattr("deck.keychain.read", lambda item: saved.get(item, ""))
    monkeypatch.setattr("deck.keychain.write", saved.__setitem__)
    return saved


def test_settings_merge_and_validate(store, keys):
    values = notify.settings(store)
    assert values["wait"] == {"work": 15, "off": 30} and not values["webhook"]
    values = notify.configure(store, {"wait": {"off": None}, "work_start": "08:00"})
    assert values["wait"] == {"work": 15, "off": None} and values["work_start"] == "08:00" and "digest" not in values
    for bad in ({"levels": {"urgent": {}}}, {"wait": {"huge": 1}}, {"wait": {"work": -1}}, {"work_end": "8:00"},
                {"digest": True},
                {"work_start": "19:00"}, {"work_days": [0]}, {"enabled": "yes"}, {"webhook": "x"}):
        with pytest.raises(ValueError):
            notify.configure(store, bad)


def test_webhook_lives_in_keychain_and_send_is_signed(store, keys, monkeypatch):
    with pytest.raises(ValueError, match="Webhook"):
        notify.set_webhook(store, "https://evil.example/robot", "")
    url = "https://oapi.dingtalk.com/robot/send?access_token=abc123"
    assert notify.set_webhook(store, url, "SEC" + "0" * 24)["signed"]
    assert keys == {notify.WEBHOOK_ITEM: url, notify.SECRET_ITEM: "SEC" + "0" * 24}
    sent = []

    def urlopen(request, timeout):
        sent.append(request)
        return io.BytesIO(json.dumps({"errcode": 0}).encode())
    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    notify.test(store)
    query = urllib.parse.parse_qs(urllib.parse.urlparse(sent[0].full_url).query)
    assert query["access_token"] == ["abc123"] and query["timestamp"] and query["sign"]
    assert json.loads(sent[0].data)["msgtype"] == "markdown"
    monkeypatch.setattr("urllib.request.urlopen", lambda *_, **__: io.BytesIO(b'{"errcode": 310000, "errmsg": "sign"}'))
    with pytest.raises(ValueError, match="sign"):
        notify.test(store)
    assert "SEC" not in json.dumps([dict(r) for r in store.db.execute("SELECT detail FROM audit")])


def test_one_notification_goes_to_every_configured_target(store, keys, monkeypatch):
    with pytest.raises(ValueError, match="还没有配置推送目标"):
        notify.deliver("test", "t", "x")
    with pytest.raises(ValueError, match="http"):
        notify.set_hook(store, "ftp://bot.local/hook")
    keys[notify.WEBHOOK_ITEM] = "https://oapi.dingtalk.com/robot/send?access_token=abc"
    assert notify.set_hook(store, "http://127.0.0.1:9/deck?token=k")["hook"]
    sent = []

    def urlopen(request, timeout):
        sent.append(request)
        if "dingtalk" in request.full_url:
            return io.BytesIO(b'{"errcode": 0}')
        raise urllib.error.HTTPError(request.full_url, 500, "boom", {}, None)
    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    # 每个目标单独记结果：一个失败不影响另一个。
    assert notify.deliver("task", "标题", "正文") == {"钉钉": None, "Webhook": "对方返回 HTTP 500"}
    assert json.loads(sent[1].data) == {"kind": "task", "title": "标题", "text": "正文"}
    with pytest.raises(ValueError, match="Webhook：对方返回 HTTP 500"):
        notify.test(store)
    monkeypatch.setattr("deck.keychain.delete", keys.pop)
    assert not notify.set_hook(store, "")["hook"] and list(notify.targets()) == ["钉钉"]
    assert "token=k" not in json.dumps([dict(r) for r in store.db.execute("SELECT detail FROM audit")])


def test_settings_tell_where_the_robot_can_be_changed(api, keys):
    # 机器人只能在本机改：设置里给出带端口的本机地址，远程打开时提示可直接点开。
    status, body = api("GET", "/api/notify")
    assert status == 200 and re.fullmatch(r"http://127\.0\.0\.1:\d+/", body["settings"]["local_url"])


def test_events_respect_the_push_switch_and_log_failures(store, keys, monkeypatch):
    sent = []
    monkeypatch.setattr(notify, "deliver", lambda *args: sent.append(args) or {"钉钉": None, "Webhook": "连接失败，请检查网络"})
    notify.announce(store, "task", "t", "x")  # 没配目标
    keys[notify.WEBHOOK_ITEM] = "https://oapi.dingtalk.com/robot/send?access_token=abc"
    notify.configure(store, {"enabled": False})
    notify.announce(store, "task", "t", "x")  # 关了自动推送
    assert sent == []
    notify.configure(store, {"enabled": True})
    notify.announce(store, "agent", "deck · agent 完成", "x")
    assert sent == [("agent", "deck · agent 完成", "x")]
    [row] = store.db.execute("SELECT action, target, result FROM audit WHERE action = 'notify.event'").fetchall()
    assert tuple(row) == ("notify.event", "agent", "error: Webhook：连接失败，请检查网络")


def test_push_text_names_the_origin_once_and_reads_waiting_time():
    for minutes, text in ((5, "5 分钟"), (60, "1 小时"), (125, "2 小时 5 分钟"), (1440, "1 天"), (3300, "2 天 7 小时")):
        assert notify.waited(minutes) == text
    direct = {"conversation_name": "吉敏宇", "sender_name": "吉敏宇", "chat": "direct"}
    assert notify.origin(direct) == "吉敏宇"
    assert notify.origin({**direct, "conversation_name": "测试群", "chat": "group"}) == "测试群 · 吉敏宇"
    # 推送和预览里的摘要去掉 Markdown 标记，不露出星号。
    text = "**文字草稿保留 7 天**，`代码` ~~旧~~\n# 标题\n> 引用 [文档](https://x.test/a)"
    assert content.summary("channel", {}, text) == "文字草稿保留 7 天，代码 旧 标题 引用 文档"
