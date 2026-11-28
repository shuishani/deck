"""规则提醒只在隔离库和模拟发送器中验证，不访问钥匙串或真实平台。"""
import json
import threading
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone

import pytest

from deck import attention, notify, reminders
from deck.adapters.base import Conversation, Message
from deck.store import Store
from web_support import FakeProc


def _deliveries(store):
    """提醒去重记录，新的在前。"""
    return store.db.execute("SELECT * FROM reminder_deliveries ORDER BY id DESC").fetchall()


@pytest.fixture(autouse=True)
def no_external_calls(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError('提醒后台不能访问真实发送通道、网络或钥匙串')
    urlopen = urllib.request.urlopen
    def local_only(request, *args, **kwargs):
        if urllib.parse.urlsplit(request.full_url).hostname != '127.0.0.1':
            return forbidden()
        return urlopen(request, *args, **kwargs)
    monkeypatch.setattr(notify, 'deliver', forbidden)
    monkeypatch.setattr('deck.keychain.read', forbidden)
    monkeypatch.setattr('urllib.request.urlopen', local_only)


def _message(remote, now, *, text='@李涛 看下', mine=False, reply_to=None, bot=False):
    return Message('dingtalk', remote, 'cid', 'ME' if mine else 'OTHER', '李涛' if mine else '张三',
                   text, now.astimezone(timezone.utc), reply_to=reply_to, bot=bot)


def _enable(store):
    store.set_setting('notify', {'wait': {'work': 15, 'off': 30}})


def _sender(sent):
    """模拟推送：记下参数，所有目标都成功。"""
    return lambda *args: sent.append(args) or {'钉钉': None}


@pytest.fixture
def pending(store):
    now = datetime(2026, 11, 16, 10).astimezone()
    store.add_messages(1, [_message('mine', now - timedelta(hours=2), mine=True),
                           _message('ask', now - timedelta(minutes=20))], {'ME'})
    return now


def _suppress(store, state, now):
    actions = {
        'handled': lambda: store.set_handled(2, True),
        'platform-read': lambda: store.set_seen(1, now),
        'off': lambda: store.set_mode(1, 'off'),
        'paused': lambda: store.set_source_paused('dingtalk', True),
        'scope': lambda: store.set_rules(1, {'scope': 'off'}),
        'keywords': lambda: store.set_rules(1, {'scope': 'keywords', 'keywords': ['不匹配']}),
        'quiet': lambda: store.set_setting('notify', {**store.setting('notify'), 'quiet_start': '00:00', 'quiet_end': '00:00'}),
        'retracted': lambda: store.mark_retracted(2),
        'replied': lambda: store.add_messages(1, [_message('reply', now, mine=True, reply_to='ask')], {'ME'}),
        'disabled': lambda: store.set_setting('notify', {'enabled': False}),
        'removed': lambda: store.remove_conversation(1),
    }
    actions[state]()


def test_rules_use_one_wait_and_local_work_hours(store, config, pending):
    store.set_setting('notify', {'wait': {'work': None, 'off': None}})
    assert reminders.due(store, config, pending) == []
    _enable(store)
    for now, minutes, expected in ((pending, 14, False), (pending, 15, True),
                                   (pending.replace(hour=19), 29, False), (pending.replace(hour=19), 30, True),
                                   (pending + timedelta(days=6), 29, False), (pending + timedelta(days=6), 30, True)):
        with store.db:
            store.db.execute('UPDATE messages SET sent_at = ? WHERE id = 2',
                             ((now - timedelta(minutes=minutes)).astimezone(timezone.utc).isoformat(),))
        assert bool(reminders.due(store, config, now)) is expected
    store.set_setting('notify', {'wait': {'work': 0, 'off': None}})
    assert reminders.due(store, config, pending.replace(hour=19)) == []
    assert len(reminders.due(store, config, pending + timedelta(days=7))) == 1


@pytest.mark.parametrize('state', ['handled', 'platform-read', 'off', 'paused', 'scope',
                                   'keywords', 'quiet', 'retracted', 'replied', 'disabled', 'removed'])
def test_suppressed_messages_never_reach_the_sender(store, config, pending, state):
    _enable(store)
    assert len(reminders.due(store, config, pending)) == 1
    _suppress(store, state, pending)
    sent = []
    assert not any(reminders.run_once(store, config, now=pending, send=_sender(sent)).values())
    assert sent == [] and _deliveries(store) == []


def test_quiet_hours_hold_pushes_only_until_they_end(store, config, pending):
    _enable(store)
    store.set_setting('notify', {**store.setting('notify'), 'quiet_start': '09:00', 'quiet_end': '11:00'})
    assert reminders.due(store, config, pending) == []
    assert [a.message['remote_id'] for a in attention.attention(store, config, now=pending)] == ['ask']
    assert len(reminders.due(store, config, pending.replace(hour=11))) == 1


def test_direct_chats_replies_and_bots_follow_attention_rules(store, config, pending):
    _enable(store)
    store.set_handled(2, True)
    direct = store.add_conversation(Conversation('dingtalk', 'dm', '单聊'), chat='direct', mode='listen', projects=['mx'])
    store.add_messages(direct, [_message('dm-ask', pending - timedelta(minutes=20), text='在吗')], {'ME'})
    assert [t.first.message['remote_id'] for t in reminders.due(store, config, pending)] == ['dm-ask']
    store.add_messages(direct, [_message('bot-answer', pending - timedelta(minutes=5), mine=True, bot=True)], {'ME'})
    assert len(reminders.due(store, config, pending)) == 1
    store.add_messages(direct, [_message('answer', pending, mine=True)], {'ME'})
    assert reminders.due(store, config, pending) == []
    store.add_messages(1, [_message('to-me', pending - timedelta(minutes=20), text='收到', reply_to='mine'),
                           _message('bot', pending - timedelta(minutes=20), bot=True),
                           _message('issue', pending - timedelta(minutes=20), text='上传失败')], {'ME'})
    # 按回复范围：群里没 @我、没回复我的不推；机器人消息不推。
    assert [t.first.message['remote_id'] for t in reminders.due(store, config, pending)] == ['to-me']


def test_delivery_deduplicates_across_restart_without_copying_content(store, config, pending, monkeypatch):
    _enable(store)
    # 还没配置推送目标：不领取，配好后照常推送。
    monkeypatch.setattr(notify, 'targets', lambda: {})
    assert not any(reminders.run_once(store, config, now=pending).values()) and _deliveries(store) == []
    sent = []
    monkeypatch.setattr(notify, 'targets', lambda: {'钉钉': 'x'})
    monkeypatch.setattr(notify, 'deliver', _sender(sent))
    assert reminders.run_once(store, config, now=pending)['sent'] == 1
    assert sent[0][0] == 'reminder' and '需回复' in sent[0][1] and '测试群 · 张三' in sent[0][2] and '已等待 20 分钟' in sent[0][2]
    with closing(Store(config.db_path)) as reopened:
        assert not any(reminders.run_once(reopened, config, now=pending).values())
        # 同一会话又来一条 @我：并进已提醒的那一项，不再提醒。
        reopened.add_messages(1, [_message('again', pending - timedelta(minutes=19))], {'ME'})
        assert not any(reminders.run_once(reopened, config, now=pending).values())
        records = _deliveries(reopened)
        assert len(records) == 1 and len(sent) == 1 and records[0]['status'] == 'sent'
        assert all('text' not in r.keys() and 'raw' not in r.keys() for r in records)
        # 单聊连发多条：先提醒一次；3 天后更早那条滑出窗口，剩下的消息不再重复提醒。
        dm = reopened.add_conversation(Conversation('dingtalk', 'dm-age', '单聊'), chat='direct', mode='listen', projects=['mx'])
        reopened.add_messages(dm, [_message('dm-1', pending - timedelta(minutes=20), text='1'),
                                   _message('dm-2', pending - timedelta(minutes=19), text='2')], {'ME'})
        assert reminders.run_once(reopened, config, now=pending)['sent'] == 1
        later = pending + timedelta(days=3) - timedelta(minutes=19, seconds=30)
        assert not any(reminders.run_once(reopened, config, now=later).values())


def test_recheck_cancels_a_handled_message_and_can_retry_after_reopening(store, config, pending, monkeypatch):
    _enable(store)
    claim = store.claim_reminder
    def handle_after_claim(*args):
        id = claim(*args)
        store.set_handled(2, True)
        return id
    monkeypatch.setattr(store, 'claim_reminder', handle_after_claim)
    sent = []
    sender = _sender(sent)
    assert reminders.run_once(store, config, now=pending, send=sender)['cancelled'] == 1
    assert sent == [] and _deliveries(store)[0]['status'] == 'cancelled'
    store.set_handled(2, False)
    monkeypatch.setattr(store, 'claim_reminder', claim)
    assert reminders.run_once(store, config, now=pending, send=sender)['sent'] == 1
    assert len(sent) == 1 and len(_deliveries(store)) == 1


def test_failed_or_interrupted_delivery_is_recorded_and_never_retried(store, config, pending):
    _enable(store)
    store.set_handled(2, True)
    for failure in (None, TimeoutError, RuntimeError, SystemExit):
        remote = f'failure-{failure.__name__ if failure else "target"}'
        # 同一会话的需回复合成一项、只提醒一次，所以每次换一个会话。
        id = store.add_conversation(Conversation('dingtalk', remote, remote), chat='direct', projects=['mx'])
        store.add_messages(id, [_message(remote, pending - timedelta(minutes=20))], {'ME'})
        calls = []
        def sender(*args):
            calls.append(args)
            if failure is None:
                return {'钉钉': None, 'Webhook': '对方返回 HTTP 500'}
            raise failure('不能进入日志的凭据内容')
        if failure is SystemExit:
            with pytest.raises(SystemExit):
                reminders.run_once(store, config, now=pending, send=sender)
        else:
            assert reminders.run_once(store, config, now=pending, send=sender)['failed' if failure is None else 'unknown'] == 1
        with closing(Store(config.db_path)) as reopened:
            assert not any(reminders.run_once(reopened, config, now=pending, send=sender).values())
        assert len(calls) == 1
    assert {r['status'] for r in _deliveries(store)} == {'failed', 'unknown'}
    assert store.audit_query(limit=1000)[0][-1]['result'].endswith('（Webhook：对方返回 HTTP 500）')
    assert '凭据内容' not in json.dumps([dict(r) for r in store.audit_query(limit=1000)[0]], ensure_ascii=False)


def test_concurrent_workers_claim_a_message_only_once(store, config, pending):
    _enable(store)
    barrier, sent = threading.Barrier(2), []
    def run():
        with closing(Store(config.db_path)) as worker_store:
            barrier.wait(timeout=5)
            return reminders.run_once(worker_store, config, now=pending, send=_sender(sent))
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: run(), range(2)))
    assert sum(r['sent'] for r in results) == 1 and len(sent) == 1


def test_reused_local_message_ids_do_not_reuse_platform_deduplication(store, config, pending):
    _enable(store)
    sent = []
    assert reminders.run_once(store, config, now=pending, send=_sender(sent))['sent'] == 1
    with store.db:
        store.db.execute('DELETE FROM messages WHERE id = 2')
    store.add_messages(1, [_message('different-platform-id', pending - timedelta(minutes=20))], {'ME'})
    assert store.message(2)['remote_id'] == 'different-platform-id'
    assert reminders.run_once(store, config, now=pending, send=_sender(sent))['sent'] == 1
    assert len(_deliveries(store)) == 2


def test_worker_recovers_from_a_failed_check_and_stops(config, store, monkeypatch, capsys):
    from deck.background import Worker
    done, calls = threading.Event(), []
    def check(*args, **kwargs):
        assert 'send' not in kwargs
        calls.append(1)
        if len(calls) == 1:
            raise ValueError('不能进入日志的凭据内容')
        worker._stop.set()
        done.set()
    worker = Worker(config, check, 'reminder')
    monkeypatch.setattr(worker._stop, 'wait', lambda timeout: worker._stop.is_set())
    worker.start()
    try:
        assert done.wait(5)
    finally:
        worker.stop()
    assert len(calls) == 2 and not worker._thread.is_alive()
    assert 'ValueError' in capsys.readouterr().err


def test_watcher_lifecycle_delivers_once_and_preserves_deduplication(store, config, pending, monkeypatch):
    from deck.watcher import Watcher
    _enable(store)
    sent = []
    monkeypatch.setattr(notify, 'targets', lambda: {'钉钉': 'x'})
    monkeypatch.setattr(notify, 'deliver', _sender(sent))
    # channel 走假同步回调，不启动任何平台进程；提醒仍使用真实后台循环。
    with store.db:
        store.db.execute("UPDATE conversations SET source = 'channel'")
        store.db.execute('UPDATE messages SET sent_at = ? WHERE id = 2',
                         ((datetime.now(timezone.utc) - timedelta(minutes=40)).isoformat(),))
    run_once, checked = reminders.run_once, threading.Event()
    def check(*args, **kwargs):
        result = run_once(*args, **kwargs)
        checked.set()
        return result
    monkeypatch.setattr(reminders, 'run_once', check)
    for _ in range(2):
        checked.clear()
        watcher = Watcher(config, sync_one=lambda _: None, popen=lambda argv, **_: FakeProc([], []),
                          refresh_chats=lambda _: [])
        watcher.start()
        try:
            assert checked.wait(5)
        finally:
            watcher.stop()
        assert not watcher._thread.is_alive() and not watcher._reminders._thread.is_alive()
        records = _deliveries(store)
        assert len(records) == 1 and (records[0]['mode'], records[0]['status']) == ('delivery', 'sent') and len(sent) == 1


def test_reminders_are_listed_in_the_log_under_their_own_category(api, store, config):
    _enable(store)
    now = datetime.now(timezone.utc) + timedelta(minutes=30)
    assert reminders.run_once(store, config, now=now, send=_sender([]))['sent'] == 1
    # 提醒没有单独的记录页，只在日志「提醒」分类里看；去重记录不复制消息内容。
    assert api('GET', '/api/notify/reminders')[0] == 404
    body = api('GET', '/api/log?category=reminder')[1]
    [entry] = body['entries']
    assert (entry['label'], entry['outcome'], entry['object']['label']) == ('消息提醒', '成功', '测试群')
    assert {'id': 'reminder', 'label': '提醒'} in body['categories']
    assert api('GET', '/api/log?category=system')[1]['entries'] == []
