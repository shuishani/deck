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
    assert '正在排查' in store.reply_drafts([first])[first]['text']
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


def test_a_task_without_a_unique_project_is_created_with_suggestion_and_not_dispatched(store, config, model):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    actions.add_project(store, 'ops', '运维', None)
    conversation = store.add_conversation(Conversation('dingtalk', 'both', '两个项目'), chat='direct', projects=['mx', 'ops'])
    _ask(store, conversation, 'm1', 30, '导出报表报错')
    model['replies'] = [json.dumps({'action': 'create', 'title': '导出失败', 'needs_code': True, 'suggested_project': 'mx'})]
    assert butler.run_once(store, config) == 1
    [task] = store.tasks()
    assert task['project'] is None and model['started'] == []
    assert [p['key'] for p in model['sent'][-1]['candidate_projects']] == ['mx', 'ops']
    assert '疑似属于项目「Management-X」' in model['announced'][-1][1] and '未自动归类也未派 agent' in model['announced'][-1][1]
    # 未关联项目的群聊，也把全部项目作为候选，没给出建议时提示先指定项目。
    unlinked = store.add_conversation(Conversation('dingtalk', 'none', '未关联群'), chat='direct', projects=[])
    _ask(store, unlinked, 'm2', 30, '服务器磁盘快满了')
    model['replies'] = [json.dumps({'action': 'create', 'title': '清理磁盘', 'needs_code': True, 'suggested_project': None})]
    assert butler.run_once(store, config) == 1
    assert '未唯一关联项目，暂未交给 agent' in model['announced'][-1][1] and model['started'] == []


def test_ai_reply_mode_auto_sends_new_messages_and_falls_back_on_error(store, config, model, monkeypatch):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    conversation = _direct(store, 'dm-auto', 'draft')
    now = datetime.now(timezone.utc)
    store.db.execute('UPDATE conversations SET draft_since = ? WHERE id = ?', ((now - timedelta(minutes=20)).isoformat(), conversation))
    store.db.commit()
    sent_calls = []

    def fake_send(_store, _config, _adapter_for, conv_id, text, reply_to, is_ai, *, handle=None, actor='me'):
        if '失败' in text:
            raise ValueError('平台暂时不可用')
        sent_calls.append((conv_id, text, reply_to, is_ai, handle, actor))
        if handle is not None:
            store.set_handled(handle, True)
        return {'status': 'sent', 'sent': True, 'message_id': None, 'sync_error': None}

    monkeypatch.setattr(actions, 'send', fake_send)
    # 切到「AI 回复」之前的旧消息：只存草稿、不自动发。
    old = _ask(store, conversation, 'old', 30, '旧问题')
    model['replies'] = [json.dumps({'action': 'reply', 'reply': '旧问题草稿', 'reason': '可直接回答'})]
    assert butler.run_once(store, config) == 1
    assert sent_calls == [] and '#### 建议代答' in model['announced'][-1][1]
    # 开启后的新消息：自动代答并标已处理。
    new = _ask(store, conversation, 'new', 10, '测试地址是什么？')
    model['replies'] = [json.dumps({'action': 'reply', 'reply': '测试地址是 https://test.example.com', 'reason': '可直接回答'})]
    assert butler.run_once(store, config) == 1
    assert sent_calls == [(conversation, '测试地址是 https://test.example.com', 'new', True, new, 'ai')]
    assert new in store.handled_ids([new]) and '#### 已自动代答' in model['announced'][-1][1]
    # 开启后的追问：自动追问。
    ask_more = _ask(store, conversation, 'clarify', 5, '页面打不开')
    model['replies'] = [json.dumps({'action': 'clarify', 'reply': '请问是哪个页面报错？', 'reason': '缺信息'})]
    assert butler.run_once(store, config) == 1
    assert '#### 已自动追问' in model['announced'][-1][1]
    # 自动发送失败：降级保存为草稿并通知，不记为 auto_reply。
    fail_msg = _ask(store, conversation, 'fail', 2, '再帮我查一下')
    model['replies'] = [json.dumps({'action': 'reply', 'reply': '触发失败的回复', 'reason': '可直接回答'})]
    assert butler.run_once(store, config) == 1
    assert '自动发送失败' in model['announced'][-1][1] and store.reply_drafts([fail_msg])[fail_msg]['text'] == '触发失败的回复'
    activity = assistant._Run(store, config).background_activity()['activity']
    assert [(e['action'], e['message_id']) for e in activity] == [
        ('reply', old), ('auto_reply', new), ('auto_clarify', ask_more), ('reply', fail_msg)]


def test_butler_settings_control_triage_agent_and_prompt(store, config, model, monkeypatch):
    store.set_setting('notify', {'wait': {'work': 0, 'off': 0}})
    conversation = _direct(store, 'dm-cfg')
    _ask(store, conversation, 'm1', 30, '导出接口报 500 了')
    ai.configure(store, {'butler_auto_triage': False})
    assert butler.run_once(store, config) == 0 and model['sent'] == []
    systems = []
    orig = ai._complete

    def spy(values, messages, tools):
        systems.append(messages[0]['content'])
        return orig(values, messages, tools)

    monkeypatch.setattr(ai, '_complete', spy)
    ai.configure(store, {'butler_auto_triage': True, 'butler_auto_agent': False, 'butler_prompt': '回答尽量简短'})
    model['replies'] = [json.dumps({'action': 'create', 'title': '导出接口报 500', 'description': '导出接口报 500',
                                    'priority': 'high', 'needs_code': True, 'reason': '线上报错'})]
    assert butler.run_once(store, config) == 1
    assert model['started'] == [] and '已关闭自动派发 agent' in model['announced'][-1][1]
    assert '回答尽量简短' in systems[-1]
    # 管家对话同样带上偏好说明。
    model['replies'] = ['好的']
    monkeypatch.setattr(ai, '_complete', lambda _v, messages, _t: (
        systems.append(messages[0]['content']) or {'choices': [{'message': {'content': '好的'}, 'finish_reason': 'stop'}], 'usage': {}}))
    assistant._Run(store, config).answer('你好', [])
    assert '回答尽量简短' in systems[-1]
