"""管家：工具查询只读 AI 可读的会话，修改只生成待确认操作；模型和发送均用隔离替身。"""
import json
from datetime import datetime, timedelta, timezone

import pytest

from deck import actions, ai, assistant, mcp
from deck.adapters.base import Conversation, Message
from deck.api import find
from deck.store import AssistantTurnConflict

NOW = datetime.now(timezone.utc).replace(microsecond=0)


@pytest.fixture
def model(store, monkeypatch):
    """按顺序返回脚本里的回复：列表为一组工具调用，字符串为最终回答。"""
    monkeypatch.setattr('deck.keychain.read', lambda _: '')
    monkeypatch.setattr('deck.ai.urllib.request.build_opener', lambda *_: pytest.fail('禁止真实模型请求'))
    ai.configure(store, {'enabled': True, 'base_url': 'http://127.0.0.1:19999/v1', 'model': 'mock',
                         'api_key_keychain': '', 'max_output_tokens': 1000})
    state = {'script': [], 'calls': [], 'tools': None}

    def complete(_values, messages, tools):
        state['calls'].append(json.loads(json.dumps(messages)))
        state['tools'] = tools
        step = state['script'].pop(0)
        if isinstance(step, str):
            message, reason = {'content': step}, 'stop'
        else:
            message = {'content': None, 'tool_calls': [
                {'id': f'c{i}', 'type': 'function',
                 'function': {'name': name, 'arguments': args if isinstance(args, str) else json.dumps(args)}}
                for i, (name, args) in enumerate(step)]}
            reason = 'tool_calls'
        return {'choices': [{'message': message, 'finish_reason': reason}],
                'usage': {'prompt_tokens': 30, 'completion_tokens': 20}}

    monkeypatch.setattr(ai, '_complete', complete)
    return state


@pytest.fixture
def data(store):
    """会话 1「测试群」AI 可读并关联 mx；会话 2「运维」单聊仅监听。"""
    ops = store.add_conversation(Conversation('dingtalk', 'ops', '运维'), chat='direct', mode='listen')
    store.set_rules(1, {'scope': 'all', 'keywords': []})
    yesterday = NOW - timedelta(days=1)
    store.add_messages(1, [Message('dingtalk', 'up', 'cid', 'OTHER', '张三', '@李涛 上传失败了', yesterday)], {'ME'})
    store.add_messages(ops, [Message('dingtalk', 'secret', 'ops', 'OTHER', '王五', '机密内容', yesterday)], {'ME'})
    first = store.db.execute("SELECT id FROM messages WHERE remote_id = 'up'").fetchone()[0]
    return first, ops


def ask(store, config, question='昨天有谁找我？', request='one', **options):
    turns = store.assistant_turns()
    return assistant.discuss(store, config, question, request, turns[-1]['id'] if turns else None, **options)


def tool_results(model):
    return {m['tool_call_id']: m['content'] for m in model['calls'][-1] if m['role'] == 'tool'}


def test_assistant_reads_through_tools_and_only_ai_readable_content(store, config, model, data):
    first, ops = data
    since = (NOW - timedelta(days=2)).astimezone().date().isoformat()
    model['script'] = [
        [('read_messages', {'since': since}), ('needs_reply', {}), ('list_conversations', {}),
         ('read_messages', {'conversation_id': ops}), ('nope', {}), ('get_task', '{bad')],
        f'昨天张三反馈上传失败 [M{first}]，另见 [M999]。',
    ]
    turn = ask(store, config)['turns'][-1]
    assert turn['status'] == 'done'
    result = turn['result']
    assert [r['id'] for r in result['references']] == [first]  # 没读过的编号不算引用
    assert result['usage'] == {'input_tokens': 60, 'output_tokens': 40}
    assert result['context'] == {'messages': 1, 'tasks': 0, 'limited': False} and result['actions'] == []
    assert store.db.execute("SELECT COUNT(*) FROM ai_calls WHERE status = 'done'").fetchone()[0] == 2
    assert {t['function']['name'] for t in model['tools']} >= {'read_messages', 'propose_send_message'}
    outputs = tool_results(model)
    assert '上传失败' in outputs['c0'] and '机密内容' not in json.dumps(outputs, ensure_ascii=False)
    # 仅监听的会话只给元数据：需回复里有它，但没有正文。
    threads = {t['conversation']: t for t in json.loads(outputs['c1'])['threads']}
    assert 'AI 不可读' in threads['运维']['note'] and 'messages' not in threads['运维']
    rows = {c['name']: c for c in json.loads(outputs['c2'])['conversations']}
    assert (rows['运维']['ai_readable'], rows['运维']['needs_reply'], rows['测试群']['projects']) == (False, True, ['mx'])
    for key in ('c3', 'c4', 'c5'):
        assert outputs[key].startswith('错误：')
    assert '现在是' in model['calls'][0][0]['content']


def test_changes_wait_for_confirmation_and_run_once(store, config, model, data):
    first, ops = data
    task = actions.add_task(store, {'title': '旧任务', 'project': 'mx'})
    model['script'] = [
        [('propose_update_conversations', {'conversation_ids': [ops], 'mode': 'draft'}),
         ('propose_create_task', {'title': '跟进上传', 'source_message_id': first}),
         ('propose_update_task', {'task_id': task['id'], 'status': 'doing'}),
         ('propose_mark_handled', {'conversation_ids': [1]}),
         ('propose_update_conversations', {'conversation_ids': [ops], 'mode': 'bad'})],
        '已生成待确认操作。',
    ]
    before_version = store.versions()['assistant']
    turn = ask(store, config, '把运维改成自动回复，再建个任务')['turns'][-1]
    asked_version = store.versions()['assistant']
    assert asked_version != before_version
    pending = turn['result']['actions']
    assert [a['status'] for a in pending] == ['pending'] * 4  # 无效的那个没生成
    assert pending[0]['summary'] == '运维：档位 仅监听 → AI 回复'
    assert pending[1]['summary'] == '新建任务「跟进上传」；项目 Management-X；优先级 中'  # 按来源会话唯一关联
    assert '状态 待处理 → 进行中' in pending[2]['summary'] and pending[3]['summary'] == '标为已处理：测试群 1 条'
    # 确认前什么都没改。
    assert store.conversation(ops)['mode'] == 'listen' and len(store.tasks()) == 1
    confirm = lambda index, yes=True: assistant.act(store, config, None, 'cli', turn['id'], index, yes)
    assert confirm(0)['turns'][-1]['result']['actions'][0]['status'] == 'done'
    assert store.versions()['assistant'] != asked_version
    assert store.conversation(ops)['mode'] == 'draft'
    with pytest.raises(ValueError, match='处理过'):
        confirm(0)
    created = confirm(1)['turns'][-1]['result']['actions'][1]['receipt']
    assert store.task(created['task_id'])['project'] == 'mx' and store.task(created['task_id'])['created_by'] == 'ai'
    # 按提出人（姓名或精确 sender_id）查任务。
    by_name = assistant._Run(store, config).list_tasks(requester='张三')['tasks']
    by_id = assistant._Run(store, config).list_tasks(requester='OTHER')['tasks']
    assert [t['id'] for t in by_name] == [created['task_id']] and [t['id'] for t in by_id] == [created['task_id']]
    assert by_id[0]['requester'] == '张三' and by_id[0]['requester_id'] == 'OTHER'
    actions.update_task(store, task['id'], {'priority': 'high'})
    failed = confirm(2)['turns'][-1]['result']['actions'][2]
    assert failed['status'] == 'failed' and '被修改过' in failed['error'] and store.task(task['id'])['status'] == 'todo'
    assert confirm(3, False)['turns'][-1]['result']['actions'][3]['status'] == 'cancelled'
    assert not store.handled_ids([first])
    # 新一轮提问后，之前的待确认操作作废，也不能再确认。
    model['script'] = [[('propose_mark_handled', {'message_ids': [first]})], '好的']
    ask(store, config, '再标一下', 'two')
    old = assistant.read(store)['turns'][0]['result']['actions']
    assert old[3]['status'] == 'cancelled'
    with pytest.raises(ValueError, match='最新一轮'):
        assistant.act(store, config, None, 'cli', turn['id'], 3, True)
    # 历史只回放问答和操作结果，不回放查询结果。
    replay = model['calls'][-2]
    assert all(m['role'] != 'tool' for m in replay[:-1])
    assert '运维：档位 仅监听 → AI 回复（已执行）' in replay[2]['content']


def test_send_is_confirmed_on_the_web_and_goes_through_the_send_flow(api, store, config, model):
    model['script'] = [[('propose_send_message', {'conversation_id': 1, 'text': '收到，马上看'})], '已生成待确认的发送。']
    w = {'X-Deck': '1'}
    status, view = api('POST', '/api/assistant', {'question': '回复测试群收到', 'request_id': 'web-1', 'after': None}, w)
    turn = view['turns'][-1]
    assert status == 200 and turn['result']['actions'][0]['summary'].startswith('发到「测试群」：')
    assert not store.db.execute("SELECT COUNT(*) FROM audit WHERE action = 'message.send'").fetchone()[0]
    assert api('POST', '/api/assistant', {'question': 'x', 'request_id': 'stale', 'after': None}, w)[0] == 409
    status, view = api('POST', '/api/assistant/actions', {'turn': turn['id'], 'index': 0, 'confirm': True}, w)
    action = view['turns'][-1]['result']['actions'][0]
    assert status == 200 and action['status'] == 'done' and action['receipt']['text'] == '已发送到「测试群」'
    assert store.db.execute("SELECT COUNT(*) FROM audit WHERE action = 'message.send'").fetchone()[0] == 1
    assert api('GET', '/api/assistant')[1] == view
    # 确认只能由用户在网页上点：不给命令行和 MCP。
    assert find('assistant.act').web_only and not {'assistant_discuss', 'assistant_act'} & set(mcp.tools())


def test_failures_are_visible_and_never_replayed(store, config, model, data):
    model['script'] = [[('list_projects', {})]] * assistant.MAX_ROUNDS
    turn = ask(store, config)['turns'][-1]
    assert turn['status'] == 'failed' and '上限' in turn['error']
    with pytest.raises(ValueError, match='新一轮'):
        ask(store, config, request='two')
    model['script'] = ['好的']
    assert ask(store, config, request='three', restart=True)['turns'][-1]['status'] == 'done'
    calls = len(model['calls'])
    assert assistant.discuss(store, config, '昨天有谁找我？', 'three', turn['id'], restart=True)['turns'][-1]['status'] == 'done'
    assert len(model['calls']) == calls  # 同一请求编号不再调用模型
    with pytest.raises(AssistantTurnConflict):
        assistant.discuss(store, config, '换了问题', 'three', turn['id'], restart=True)
    ai.configure(store, {'enabled': False})
    with pytest.raises(ai.RequestError):
        ask(store, config, request='four')
    assert len(store.assistant_turns()) == 2


def test_cli_ask_is_the_same_assistant_conversation(tmp_path, monkeypatch, capsys):
    from deck import cli
    from deck import config as config_module
    from deck.store import Store
    monkeypatch.setenv('DECK_HOME', str(tmp_path / 'home'))
    monkeypatch.setattr('deck.keychain.read', lambda _: '')
    assert cli.main(['init', '--dws', 'dws', '--drlee', 'drlee']) == 0
    store = Store(config_module.load().db_path)
    store.add_conversation(Conversation('dingtalk', 'g', '群'))
    ai.configure(store, {'enabled': True, 'base_url': 'http://127.0.0.1:19999/v1', 'model': 'mock', 'api_key_keychain': ''})
    store.close()
    sent = []
    script = [[('propose_update_conversations', {'conversation_ids': [1], 'mode': 'draft'})], '已生成待确认操作。', '好的', '新一轮']

    def complete(_values, messages, _tools):
        sent.append(messages)
        step = script.pop(0)
        if isinstance(step, str):
            return {'choices': [{'message': {'content': step}, 'finish_reason': 'stop'}], 'usage': {}}
        calls = [{'id': 'c0', 'type': 'function', 'function': {'name': n, 'arguments': json.dumps(a)}} for n, a in step]
        return {'choices': [{'message': {'content': None, 'tool_calls': calls}, 'finish_reason': 'tool_calls'}], 'usage': {}}
    monkeypatch.setattr(ai, '_complete', complete)
    capsys.readouterr()
    assert cli.main(['ai', 'ask', '把群改成自动回复']) == 0
    assert capsys.readouterr().out == '已生成待确认操作。\n待确认（请在网页上的管家里确认）：群：档位 AI 可读 → AI 回复\n'
    # 接着上一轮：带上历史；--new 开始新一轮。
    assert cli.main(['ai', 'ask', '谢谢']) == 0 and len(sent[-1]) == 4
    assert cli.main(['ai', 'ask', '重新开始', '--new']) == 0 and len(sent[-1]) == 2
    with pytest.raises(SystemExit):
        cli.main(['ai', 'ask', 'x', '--project', 'mx'])


def test_butler_group_chat_answers_and_confirms_like_the_web(store, config, model, data, monkeypatch):
    from deck import butler
    _, ops = data
    replies = []
    monkeypatch.setattr('deck.notify.reply', replies.append)
    family = store.add_conversation(Conversation('dingtalk', 'family', '家庭群'), chat='group', mode='listen')
    other = store.add_conversation(Conversation('dingtalk', 'other', '别的群'), chat='group', mode='listen')

    def say(conversation, remote, text, minutes=0, sender='ME', sender_name='李涛'):
        at = NOW - timedelta(minutes=minutes)
        store.add_messages(conversation, [Message('dingtalk', remote, 'x', sender, sender_name, text, at)], {'ME'})
        return store.db.execute('SELECT id FROM messages WHERE remote_id = ?', (remote,)).fetchone()[0]
    # 管家群按机器人名称认出：别的群、太早的话都不答。
    say(family, 'push', '#### 需回复\n\n测试', 30, sender='ROBOT', sender_name='deck管家')
    say(family, 'old', '早先的话', 20)
    say(other, 'elsewhere', '别的群里的话')
    asked = say(family, 'q', '把运维改成 AI 可读，@张三 那条 [M1] 怎么样了')
    model['script'] = [[('propose_update_conversations', {'conversation_ids': [ops], 'mode': 'ai'})],
                       '张三反馈上传失败 [M1]，`已建任务` [T7]。']
    assert butler.chat_once(store, config) == 1 and butler.chat_once(store, config) == 0
    assert not replies[0].startswith('####')
    assert '张三反馈上传失败，已建任务（任务 #7）' in replies[0] and '`' not in replies[0] and '[M' not in replies[0]
    assert '运维：档位 仅监听 → AI 可读' in replies[0] and '回复「确认」或「取消」。' in replies[0] and '1. ' not in replies[0]
    # 和网页是同一个对话：这一轮按消息编号记着，网页上能看到。
    assert assistant.read(store)['turns'][-1]['request_id'] == f'dingtalk-{asked}'
    # 回「确认」和网页上点确认是同一个操作，只执行一次。
    say(family, 'yes', '确认')
    say(family, 'again', '确认 1')
    assert butler.chat_once(store, config) == 2
    assert replies[1] == '已执行 · 运维：档位 仅监听 → AI 可读' and replies[2] == '最新一轮没有第 1 个待确认操作。'
    assert store.conversation(ops)['mode'] == 'ai'
    # 管家群回复「允许」「拒绝」处理 agent 权限请求。
    task = actions.add_task(store, {'title': '导出失败', 'project': 'mx'})
    run_id = store.add_agent_run(task['id'], 'ai')
    store.start_agent_run(run_id, f"deck/task-{task['id']}", '/tmp/w', 'HEAD', 12345)
    perm_id = store.add_agent_permission(run_id, task['id'], 'Bash', 'uv run pytest', '{}')
    say(family, 'allow', '允许')
    assert butler.chat_once(store, config) == 1
    assert store.agent_permission(perm_id)['status'] == 'allowed' and '已允许' in replies[-1]
    # 管家工具支持查 agent diff、提议带意见重跑和本地合并（均需确认后执行）。
    monkeypatch.setattr('deck.agents.diff', lambda _store, _id: {
        'branch': f'deck/task-{task["id"]}', 'worktree_exists': True, 'commits': ['abc123 fix'],
        'sensitive_files': [], 'stat': 'fix.txt | 1 +', 'patch': '+fix', 'truncated': False})
    monkeypatch.setattr('deck.agents.merge', lambda _store, _config, _id: {
        'merged': True, 'branch': f'deck/task-{task["id"]}', 'target': 'main'})
    model['script'] = [[('agent_diff', {'task_id': task['id']}), ('propose_merge_agent', {'task_id': task['id']})],
                       f'任务 [T{task["id"]}] 改了 fix.txt，无敏感文件。']
    say(family, 'review', f'看看任务 {task["id"]} 改了什么，没问题就合并')
    assert butler.chat_once(store, config) == 1
    assert '合并任务' in replies[-1] and '回复「确认」或「取消」。' in replies[-1]
    say(family, 'merge_yes', '确认')
    assert butler.chat_once(store, config) == 1 and '已执行 · 合并任务' in replies[-1]
    # 每周项目汇总与发版更新说明素材工具。
    run_tools = assistant._Run(store, config)
    weekly = run_tools.weekly_summary('mx', days=7)
    assert weekly['projects'][0]['project'] == 'mx' and len(weekly['projects'][0]['created']) >= 1
    notes = run_tools.release_notes('mx', days=7)
    assert notes['project'] == 'mx' and 'repo_note' in notes
    # 回复失败：记日志，不重发。
    monkeypatch.setattr('deck.notify.reply', lambda _text: (_ for _ in ()).throw(ValueError('钉钉拒绝了这条消息')))
    say(family, 'no', '取消')
    assert butler.chat_once(store, config) == 1 and butler.chat_once(store, config) == 0
    [row] = store.db.execute("SELECT result FROM audit WHERE action = 'butler.chat' ORDER BY id DESC LIMIT 1").fetchall()
    assert row[0] == 'error: 钉钉拒绝了这条消息'
