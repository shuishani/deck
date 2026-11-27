"""会话四档与 自动起草：模型和发送均为隔离替身。"""
from datetime import datetime, timedelta, timezone

import pytest

from deck import actions, ai, replies
from deck.adapters.base import Conversation, Message
from deck.api import shapes
from deck.attention import attention


@pytest.fixture
def model(store, monkeypatch):
    monkeypatch.setattr('deck.keychain.read', lambda _: '')
    monkeypatch.setattr('deck.notify.deliver', lambda *_: pytest.fail('禁止发送消息'))
    ai.configure(store, {'enabled': True, 'base_url': 'http://127.0.0.1:19999/v1', 'model': 'mock',
                         'api_key_keychain': '', 'max_output_tokens': 1000})
    state = {'calls': 0, 'fail': False}

    def complete(_values, _messages, _tools):
        state['calls'] += 1
        if state['fail']:
            raise ai.ModelError('模拟模型超时')
        return {'choices': [{'message': {'content': '好的，我马上看 [M1]'}, 'finish_reason': 'stop'}],
                'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}

    monkeypatch.setattr(ai, '_complete', complete)
    return state


def _chat(store, remote, mode, since):
    id = store.add_conversation(Conversation('dingtalk', remote, remote), chat='direct', projects=['mx'])
    actions.update_conversations(store, [id], {'mode': mode})
    store.db.execute('UPDATE conversations SET draft_since = ? WHERE id = ?', (since.isoformat(), id))
    store.db.commit()
    return id


def _message(store, conversation, remote, at):
    store.add_messages(conversation, [Message('dingtalk', remote, str(conversation), 'OTHER', '张三', '在吗，帮忙看下', at)], {'ME'})
    return store.db.execute('SELECT id FROM messages WHERE remote_id = ?', (remote,)).fetchone()[0]


def test_modes_are_a_ladder_and_new_chats_default_to_ai_analysis(store):
    id = store.conversations()[0]['id']
    assert store.conversation(id)['mode'] == 'ai'
    for mode, readable in (('off', False), ('listen', False), ('ai', True), ('draft', True)):
        assert actions.update_conversations(store, [id], {'mode': mode})[0]['mode'] == mode
        assert ai.readable(mode) is readable
    assert store.conversation(id)['draft_since']
    for old in ('auto', 'reply'):
        with pytest.raises(ValueError, match='档位'):
            actions.update_conversations(store, [id], {'mode': old})


def test_reply_mode_drafts_new_messages_once_and_never_retries(store, config, model):
    now = datetime.now(timezone.utc)
    reply = _chat(store, 'dm-reply', 'draft', now - timedelta(minutes=30))
    listen = _chat(store, 'dm-listen', 'ai', now - timedelta(minutes=30))
    old = _message(store, reply, 'old', now - timedelta(hours=1))
    new = _message(store, reply, 'new', now - timedelta(minutes=5))
    _message(store, listen, 'other', now - timedelta(minutes=5))
    # 进入自动起草档之前的消息、AI 可读档的会话都不起草。
    assert replies.pending(store, config) == [new]
    assert replies.run_once(store, config) == 1 and model['calls'] == 1
    drafts = store.reply_drafts([old, new])
    assert list(drafts) == [new] and drafts[new]['status'] == 'done' and '[M' not in drafts[new]['text']
    assert replies.run_once(store, config) == 0 and model['calls'] == 1
    shaped = {m['id']: m for m in shapes.messages(store, [store.message(new)], {a.message['id']: a for a in attention(store, config)})}
    assert shaped[new]['reply_draft']['status'] == 'done'
    # 降到仅监听后不再给出已有草稿。
    actions.update_conversations(store, [reply], {'mode': 'listen'})
    assert shapes.messages(store, [store.message(new)], {a.message['id']: a for a in attention(store, config)})[0]['reply_draft'] is None
    actions.update_conversations(store, [reply], {'mode': 'draft'})
    store.db.execute('UPDATE conversations SET draft_since = ? WHERE id = ?', ((now - timedelta(minutes=30)).isoformat(), reply))
    store.db.commit()
    failed = _message(store, reply, 'failed', now - timedelta(minutes=1))
    # 对方连发几条合成一项，只为最新一条起草。
    assert replies.pending(store, config) == [failed]
    model['fail'] = True
    assert replies.run_once(store, config) == 1
    assert store.reply_drafts([failed])[failed]['status'] == 'failed'
    assert replies.run_once(store, config) == 0 and model['calls'] == 2
    send = store.db.execute('SELECT COUNT(*) FROM send_operations').fetchone()[0]
    assert send == 0


def test_interrupted_drafts_become_unknown_and_disabled_ai_claims_nothing(store, config, model):
    now = datetime.now(timezone.utc)
    reply = _chat(store, 'dm-reply', 'draft', now - timedelta(minutes=30))
    first = _message(store, reply, 'first', now - timedelta(minutes=5))
    assert store.claim_reply_draft(first)
    replies.Drafter()(store, config)
    assert store.reply_drafts([first])[first]['status'] == 'unknown' and model['calls'] == 0
    ai.configure(store, {'enabled': False})
    second = _message(store, reply, 'second', now - timedelta(minutes=4))
    assert replies.run_once(store, config) == 0 and model['calls'] == 0
    assert store.reply_drafts([second]) == {}
