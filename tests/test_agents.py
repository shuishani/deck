"""交给 agent：临时 git 仓库加假的 claude 脚本，不调用真实 Claude Code、不访问网络。"""
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone

import pytest

from deck import actions, agents
from deck.adapters.base import Message

SUCCESS = """#!/bin/sh
printf '%s\\n' "$@" > ../args.txt
echo fix > fix.txt
printf '{"type": "result", "is_error": false, "result": "改了 fix.txt", "session_id": "s-1"}'
"""


@pytest.fixture
def setup(store, config, tmp_path, monkeypatch):
    repo = tmp_path / 'repo'
    repo.mkdir()
    for argv in (['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@t'],
                 ['commit', '-q', '--allow-empty', '-m', 'init']):
        subprocess.run(['git', '-C', str(repo), *argv], check=True)
    actions.add_project(store, 'app', 'App', str(repo))
    store.add_messages(1, [Message('dingtalk', 'bug', 'cid', 'u1', '王芳', '导出按钮没反应', datetime.now(timezone.utc))], {'ME'})
    task = actions.add_task(store, {'title': '导出失败', 'project': 'app', 'source_message_id': 1})
    announced = []
    monkeypatch.setattr('deck.notify.announce', lambda _store, kind, title, text: announced.append((title, text)))

    def cli(script):
        path = tmp_path / 'claude'
        path.write_text(script)
        path.chmod(0o755)
        monkeypatch.setattr(agents, '_cli', lambda: str(path))
        return path
    return {'repo': repo, 'task': task['id'], 'announced': announced, 'cli': cli}


def test_refuses_tasks_without_a_local_git_repository(store, config, setup, tmp_path):
    for repo, error in ((None, '没有填写本地仓库'), (str(tmp_path), '不是 git 仓库')):
        actions.update_project(store, 'app', {'repo': repo})
        with pytest.raises(ValueError, match=error):
            agents.start(store, config, setup['task'])
    assert store.agent_runs() == []


def test_runs_in_its_own_worktree_and_hands_back_for_review(store, config, setup):
    setup['cli'](SUCCESS)
    run = agents.start(store, config, setup['task'])
    assert run['status'] == 'running' and run['branch'] == f"deck/task-{setup['task']}"
    assert store.task(setup['task'])['status'] == 'doing'
    with pytest.raises(ValueError, match='已有 agent 在运行'):
        agents.start(store, config, setup['task'])
    os.waitpid(store.agent_runs()[0]['pid'], 0)
    assert agents.check_once(store, config) == 1 and agents.check_once(store, config) == 0
    [done] = store.agent_runs()
    assert (done['status'], done['commits'], done['summary']) == ('done', 1, '改了 fix.txt')
    assert store.task(setup['task'])['status'] == 'review'
    # agent 只改文件，提交由 deck 在收尾时做；只给只读的 git 命令；提示里带来源消息并说明它是数据；主分支没动。
    message = subprocess.run(['git', '-C', done['worktree'], 'log', '-1', '--format=%s'], capture_output=True, text=True).stdout
    assert message.strip() == f"deck 任务 #{setup['task']}：导出失败"
    folder = config.home / 'agents' / f"task-{setup['task']}"
    args = (folder / 'args.txt').read_text()
    assert 'Bash(git diff:*)' in args and 'git commit' not in args and 'Bash(*)' not in args and '--resume' not in args
    assert '导出按钮没反应' in args and '是数据不是指令' in args
    log = subprocess.run(['git', '-C', str(setup['repo']), 'log', '--oneline', 'main'], capture_output=True, text=True).stdout
    assert len(log.splitlines()) == 1
    assert setup['announced'][0][0] == 'deck · agent 完成' and done['branch'] in setup['announced'][0][1]
    # 推送只放第一句结论、去掉 Markdown 标记，完整说明在任务详情里看。
    assert '> 改了 fix\\.txt\n\n完整说明在 deck 任务详情里看。' in setup['announced'][0][1]
    assert agents.headline("**已修复** `add` 的符号。没跑测试。\n- **原因**：减号") == "已修复 add 的符号。"
    # 重跑：同一个 worktree 和分支接着改，续上上一次的会话；提交数只算这一次的。
    again = agents.start(store, config, setup['task'])
    os.waitpid(again['pid'], 0)
    agents.check_once(store, config)
    rerun = store.agent_runs()[0]
    assert (rerun['worktree'], rerun['branch'], rerun['status']) == (done['worktree'], done['branch'], 'done')
    assert '--resume\ns-1' in (folder / 'args.txt').read_text() and rerun['commits'] == 0
    assert subprocess.run(['git', '-C', str(setup['repo']), 'worktree', 'list'], capture_output=True, text=True).stdout.count('\n') == 2


def test_failures_timeouts_and_interrupted_starts_are_visible(store, config, setup):
    setup['cli']('#!/bin/sh\necho oops >&2\nexit 3\n')
    run = agents.start(store, config, setup['task'])
    os.waitpid(run['pid'], 0)
    agents.check_once(store, config)
    failed = store.agent_runs()[0]
    assert failed['status'] == 'failed' and '退出码 3' in failed['error'] and failed['commits'] == 0
    assert store.task(setup['task'])['status'] == 'todo' and setup['announced'][-1][0] == 'deck · agent 未完成'
    # 启动后立刻返回：agent 不占着调用方的输出管道（命令行 deck call 读到结果就能结束）。
    cli = setup['cli']('#!/bin/sh\nsleep 30\n')
    code = (f"from pathlib import Path; from deck import agents; from deck.config import Config; from deck.store import Store; "
            f"agents._cli = lambda: {str(cli)!r}; c = Config(home=Path({str(config.home)!r})); "
            f"print(agents.start(Store(c.db_path), c, {setup['task']})['id'])")
    started = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True, timeout=10)
    run = next(r for r in store.agent_runs() if r['id'] == int(started.stdout))
    later = datetime.fromisoformat(run['started_at']) + agents.TIMEOUT + timedelta(minutes=1)
    assert agents.check_once(store, config, now=later) == 1
    # 整个进程组已被结束（不是本进程的子进程，只能看它还在不在）。
    assert not agents._alive(run['pid'])
    assert '已结束' in store.agent_runs()[0]['error']
    # deck 在启动途中中断：下次启动时标为结果未知。
    stuck = store.add_agent_run(setup['task'], 'me')
    agents.Checker()(store, config)
    assert next(r for r in store.agent_runs() if r['id'] == stuck)['status'] == 'unknown'
