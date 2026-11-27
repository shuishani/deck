"""管家：模型、推送和 agent 都是隔离替身，不访问钥匙串、网络或真实仓库。"""
import json
from datetime import datetime, timedelta, timezone

import pytest

from deck import actions, ai, assistant, butler
from deck.adapters.base import Conversation, Message


@pytest.fixture
def model(store, monkeypatch):
    monkeypatch.setattr('deck.keychain.read', lambda _: '')
    monkeypatch.setattr('deck.notify.deliver', lambda *_: pytest.fail('推送要走 announce 替身'))
    ai.configure(store, {'enabled': True, 'base_url': 'http://127.0.0.1:19999/v1', 'model': 'mock',
                         'api_key_keychain': '', 'max_output_tokens': 1000})
    state = {'replies': [], 'sent': [], 'announced': [], 'started': []}

    def complete(_values, messages, _tools):
        state['sent'].append(json.loads(messages[-1]['content']))
        reply = state['replies'].pop(0)
        if isinstance(reply, Exception):
            raise reply
        return {'choices': [{'message': {'content': reply}, 'finish_reason': 'stop'}], 'usage': {}}

    def start(_store, _config, task_id, actor, *, follow_up=None):
        state['started'].append((task_id, actor, follow_up))
        return {'branch': f'deck/task-{task_id}'}
    monkeypatch.setattr(ai, '_complete', complete)
    monkeypatch.setattr('deck.notify.announce', lambda _store, kind, title, text: state['announced'].append((kind, text)))
    monkeypatch.setattr('deck.agents.start', start)
    return state


def _ask(store, conversation, remote, minutes, text='登录页白屏了，帮忙看下'):
    at = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    store.add_messages(conversation, [Message('dingtalk', remote, 'x', 'u1', '王芳', text, at)], {'ME'})
    return store.db.execute('SELECT id FROM messages WHERE remote_id = ?', (remote,)).fetchone()[0]


def _direct(store, remote, mode='ai'):
    id = store.add_conversation(Conversation('dingtalk', remote, remote), chat='direct', projects=['mx'])
    store.set_mode(id, mode)
    return id


def test_only_overdue_ai_readable_threads_are_reviewed_once(store, config, model):
    store.set_setting('notify', {'wait': {'work': 15, 'off': 15}})
    readable, listen = _direct(store, 'dm-ai'), _direct(store, 'dm-listen', 'listen')
    fresh = _ask(store, readable, 'fresh', 5)
    _ask(store, listen, 'quiet', 60)
    assert butler.pending(store, config) == []  # 没超时的、仅监听的都不接手
    first = _ask(store, readable, 'old', 30)
    store.set_setting('notify', {'wait': {'work': None, 'off': None}})
    assert butler.pending(store, config) == []  # 「不推送」就不接手
    store.set_setting('notify', {'wait': {'work': 15, 'off': 15}})
    [thread] = butler.pending(store, config)
    assert [i.message['remote_id'] for i in thread.items] == ['old', 'fresh'] and first == thread.first.message['id']
    model['replies'] = ['{"action": "none", "reason": "只是问候"}']
    assert butler.run_once(store, config) == 1 and butler.run_once(store, config) == 0
    assert store.tasks() == [] and model['announced'] == [] and model['sent'][0]['thread'] == [first, fresh]
    # 同一段又来新消息：按最新一条再判断一次。
    _ask(store, readable, 'more', 1, '还是白屏')
    model['replies'] = ['```json\n{"action": "none"}\n```']
    assert butler.run_once(store, config) == 1


def test_creates_a_task_dispatches_code_work_and_attaches_follow_ups(store, config, model):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    conversation = _direct(store, 'dm')
    first = _ask(store, conversation, 'bug', 30)
    model['replies'] = [json.dumps({'action': 'create', 'title': '登录页白屏', 'description': '王芳反馈登录页白屏',
                                    'priority': 'high', 'needs_code': True, 'reason': '明确故障'})]
    assert butler.run_once(store, config) == 1
    [task] = store.tasks()
    assert (task['title'], task['project'], task['priority'], task['created_by']) == ('登录页白屏', 'mx', 'high', 'ai')
    assert store.task_message_ids(task['id']) == [first] and model['started'] == [(task['id'], 'ai', None)]
    assert model['announced'][0][0] == 'task' and 'deck/task-' in model['announced'][0][1]
    # 模拟已有一次完成的 agent 运行：后续消息挂到任务时自动唤醒原 agent 并带上补充消息。
    run_id = store.add_agent_run(task['id'], 'ai')
    store.finish_agent_run(run_id, 'done', commits=1, summary='已修复')
    follow = _ask(store, conversation, 'again', 1, '刷新也不行')
    model['replies'] = [json.dumps({'action': 'attach', 'task_id': str(task['id']), 'reason': '同一件事'})]
    assert butler.run_once(store, config) == 1
    assert len(store.tasks()) == 1 and follow in store.task_message_ids(task['id'])
    assert any(ref['kind'] == 'task' and ref['id'] == task['id'] for ref in model['sent'][-1]['context'])
    assert '挂到任务「登录页白屏」' in model['announced'][-1][1] and '唤醒原 agent' in model['announced'][-1][1]
    assert model['started'][-1] == (task['id'], 'ai', [follow])
    # 建、挂和 agent 运行都显示在管家对话里，带理由；后台记录不算一轮。
    view = assistant.read(store)
    butler_events = [e for e in view['activity'] if e['kind'] == 'butler']
    assert view['turns'] == [] and [(e['action'], e['task_id'], e['reason']) for e in butler_events] == [
        ('create', task['id'], '明确故障'), ('attach', task['id'], '同一件事')]
    # 对话里问起时，管家用工具查这些记录。
    assert [e['task_id'] for e in assistant._Run(store, config).background_activity()['activity']] == [task['id']] * 3


def test_bad_answers_fail_visibly_and_are_never_retried(store, config, model):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    for i, reply in enumerate(['不是 JSON', '{"action": "attach", "task_id": 999}', '{"action": "create"}',
                               ai.ModelError('模拟超时')]):
        _ask(store, _direct(store, f'dm-{i}'), f'm-{i}', 30)
        model['replies'].append(reply)
    assert butler.run_once(store, config) == 3 and butler.run_once(store, config) == 1
    assert butler.run_once(store, config) == 0 and store.tasks() == []
    errors = [r['error'] for r in store.db.execute('SELECT error FROM butler_reviews ORDER BY message')]
    assert errors == ['管家返回的格式无效', '管家选的任务不存在或已完成', '管家没有给出任务标题', '模拟超时']
    # 中断时留下的判断标为未知，不再重试；AI 未就绪时不调用模型。
    store.claim_butler_review(_ask(store, _direct(store, 'dm-x'), 'x', 30))
    butler.Butler()(store, config)
    assert store.db.execute("SELECT status FROM butler_reviews WHERE status = 'running'").fetchall() == []
    ai.configure(store, {'enabled': False})
    _ask(store, _direct(store, 'dm-y'), 'y', 30)
    assert butler.run_once(store, config) == 0


def test_reply_and_clarify_draft_without_auto_sending(store, config, model):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    conversation = _direct(store, 'dm-reply')
    first = _ask(store, conversation, 'q1', 30, '测试环境地址是多少？')
    model['replies'] = [json.dumps({'action': 'reply', 'reply': '测试环境地址是 https://test.example.com [M1]。', 'reason': '可直接回答'})]
    assert butler.run_once(store, config) == 1
    assert store.tasks() == [] and store.reply_drafts([first])[first]['text'] == '测试环境地址是 https://test.example.com。'
    assert '#### 建议代答' in model['announced'][0][1] and '未自动发送' in model['announced'][0][1]
    second = _ask(store, conversation, 'q2', 1, '页面有点卡，帮忙看下')
    model['replies'] = [json.dumps({'action': 'clarify', 'reply': '请问具体是哪个页面、做什么操作时卡？', 'reason': '缺少复现信息'})]
    assert butler.run_once(store, config) == 1
    assert store.tasks() == [] and store.reply_drafts([second])[second]['text'] == '请问具体是哪个页面、做什么操作时卡？'
    assert '#### 建议追问' in model['announced'][1][1]
    # 代答和追问都进入管家后台记录，供网页展示和管家工具查询。
    activity = assistant._Run(store, config).background_activity()['activity']
    assert [(e['action'], e['message_id']) for e in activity] == [('reply', first), ('clarify', second)]


def test_a_task_without_a_unique_project_is_created_but_not_dispatched(store, config, model, monkeypatch):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    actions.add_project(store, 'ops', '运维', None)
    conversation = store.add_conversation(Conversation('dingtalk', 'both', '两个项目'), chat='direct', projects=['mx', 'ops'])
    _ask(store, conversation, 'm', 30)

    def refuse(_store, _config, task_id, actor):
        raise ValueError('任务所属项目没有填写本地仓库路径，不能交给 agent')
    monkeypatch.setattr('deck.agents.start', refuse)
    model['replies'] = [json.dumps({'action': 'create', 'title': '导出失败', 'needs_code': True})]
    assert butler.run_once(store, config) == 1
    [task] = store.tasks()
    assert task['project'] is None and '没能交给 agent' in model['announced'][0][1]
