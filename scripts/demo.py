"""生成演示用的 deck 数据目录：假数据、假命令行工具，不连接任何真实平台。

    uv run python scripts/demo.py /tmp/deck-demo --port 18780

刻意覆盖界面上容易出问题的情况：多个项目、二十多个群、超长群名、监听异常、
各种需回复范围、免打扰时段、未读与 @我、超时未回、各状态的任务、已清理的关联消息、失败的操作日志。
"""
import argparse
import json
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from deck import actions
from deck import config as config_module
from deck.adapters.base import Conversation, Message
from deck.store import Store

ME = "李明"
NOW = datetime.now(timezone.utc)

FAKE_DWS = """#!/bin/sh
case "$*" in
  "--version") echo "dws version v1.0.67 (demo)";;
  "auth status -f json") echo '{"user_id": "u-demo", "user_name": "%s"}';;
  "chat +chat-list --types group,p2p --page-all --page-limit 20 -f json") cat "$(dirname "$0")/dingtalk-chats.json";;
  *) echo "演示环境不连接真实平台" >&2; exit 1;;
esac
""" % ME

FAKE_DRLEE = """#!/bin/sh
case "$*" in
  "--version") echo "drlee 0.0.8";;
  "--json channel list") cat "$(dirname "$0")/channel-chats.json";;
  "--json auth list") echo '{"data": [{"current": true, "email": "liming@example.com", "credential_state": "valid", "access_expires_at": %d}]}';;
  *) echo "演示环境不连接真实平台" >&2; exit 1;;
esac
""" % int((NOW + timedelta(hours=8)).timestamp())

PROJECTS = [
    ("mx", "Management-X", "/Users/demo/code/management-x"),
    ("ops", "运维平台", None),
    ("delivery", "客户交付-华东区域二期项目", None),
    ("trial", "测试项目", None),
]

# (关联项目, 平台, 会话名, 需回复范围, 监听错误)
CONVERSATIONS = [
    ("mx", "dingtalk", "management-x-dev-TEST", None, None),
    ("mx", "dingtalk", "MX 产品需求讨论", None, None),
    ("mx", "channel", "MX 前端研发", None, None),
    ("mx", "channel", "MX 后端研发", {"scope": "all"}, None),
    ("mx", "dingtalk", "MX 测试与验收", None, None),
    ("mx", "channel", "MX 发布通知", None, "timed out"),
    ("mx", "dingtalk", "MX 设计评审", {"scope": "keywords", "keywords": ["评审", "改稿"]}, None),
    ("mx", "channel", "MX 每日站会", None, None),
    ("ops", "dingtalk", "运维值班群", {"scope": "mentions"}, None),
    ("ops", "channel", "告警通知-生产环境-华东一区-数据库与中间件-非常长的群名称用来测试截断",
     {"scope": "keywords", "keywords": ["P0", "宕机", "不可用"]}, None),
    ("ops", "dingtalk", "数据库维护", None, None),
    ("ops", "channel", "网络与安全", None, "reauthentication_required"),
    ("ops", "dingtalk", "运维周报", {"scope": "off"}, None),
    ("delivery", "dingtalk", "客户A 项目群", None, None),
    ("delivery", "dingtalk", "客户B 项目群（交付+售后）", None, None),
    ("delivery", "channel", "客户C 联调测试", None, None),
    ("delivery", "dingtalk", "客户D 验收", None, None),
    ("delivery", "channel", "交付周会", None, None),
    ("delivery", "dingtalk", "售前支持", {"scope": "mentions"}, None),
    ("delivery", "channel", "实施团队", None, None),
    ("delivery", "dingtalk", "客户E 培训群", None, None),
    ("delivery", "channel", "客户F 二期需求", None, None),
    ("delivery", "dingtalk", "合同与商务", None, None),
    ("delivery", "channel", "交付文档", None, None),
]

PEOPLE = ["张伟", "王芳", "刘洋", "陈静", "杨磊", "赵敏", "黄强", "周婷", "management-x-dev"]

LINES = [
    "今天下午三点开评审会，大家记得提前看一下文档",
    f"@{ME} 帮忙看下这个接口，返回 500 了",
    "上传附件一直失败，怎么回事？",
    "收到",
    "这个需求下周一前能排进来吗",
    "我这边已经提测了，测试环境地址还是原来那个",
    f"@{ME} 合同的第三条需要你确认一下，客户那边在等",
    "登录页白屏，刷新也不行，有人遇到过吗",
    "好的，我晚点处理",
    "【构建通知】master 分支构建成功，耗时 3 分 12 秒",
    "这里是一段比较长的消息，用来测试多行展示的效果：客户反馈在导出报表的时候，如果选择的时间范围超过三个月，"
    "页面会一直转圈，最后提示超时；同时后台日志里有大量慢查询，怀疑是索引没有命中，需要后端和 DBA 一起看一下。",
    "P0：订单服务不可用，已经回滚，正在排查",
    "辛苦了 👍",
    f"@{ME} 周报今天能发吗",
    "数据库凌晨两点做主从切换，期间可能有一分钟不可用",
]


def message(source, conversation, index, sender, text, at, mine=False, reply_to=None):
    sender_id = "me" if mine else f"u-{PEOPLE.index(sender) if sender in PEOPLE else 0}"
    raw = {"text": text}
    return Message(source, f"{conversation}-{index}", conversation, sender_id, ME if mine else sender,
                   text, at, reply_to, raw)


def build(home: Path, port: int) -> None:
    if home.exists():
        shutil.rmtree(home)
    tools = home / "bin"
    tools.mkdir(parents=True)
    for name, script in (("dws", FAKE_DWS), ("drlee", FAKE_DRLEE)):
        path = tools / name
        path.write_text(script)
        path.chmod(0o755)
    config_path = config_module.init(home, str(tools / "dws"), str(tools / "drlee"))
    text = config_path.read_text()
    text = re.sub(r"(?m)^port = .*", f"port = {port}", text)
    text = re.sub(r"(?m)^host = .*", 'host = "127.0.0.1"', text)
    config_path.write_text(text)

    store = Store(config_module.load(home).db_path)
    for key, name, repo in PROJECTS:
        store.add_project(key, name, repo)
    store.update_project("mx", {"background": "面向团队的项目与工时管理系统。MX 指 Management-X。\n线上登录、权限及数据异常需要优先核实；测试环境反馈应先补充复现条件。"})
    for source in ("dingtalk", "channel"):
        store.add_self_ids(source, {"me"})
    # 免打扰只拦推送：夜间不推提醒，需回复照常显示。
    store.set_setting("notify", {"quiet_start": "22:00", "quiet_end": "08:00"})

    first_ids = []
    for g, (project, source, name, rule, error) in enumerate(CONVERSATIONS):
        id = store.add_conversation(Conversation(source, f"demo-{g}", name), projects=[project])
        if rule:
            actions.update_conversations(store, [id], {"rules": rule})
        count = 0 if g in (17, 23) else 3 + (g * 5) % 10
        messages = []
        for i in range(count):
            at = NOW - timedelta(minutes=(count - i) * (37 + g * 11))
            mine = i % 4 == 3
            sender = PEOPLE[(g + i) % len(PEOPLE)]
            text = LINES[(g * 3 + i) % len(LINES)]
            reply_to = f"demo-{g}-{i - 1}" if not mine and i > 0 and i % 5 == 4 else None
            messages.append(message(source, f"demo-{g}", i, sender, text, at, mine, reply_to))
        store.add_messages(id, messages, {"me"})
        # 一半的群在平台上读到 3 小时前，之后的算未读。
        if g % 2 == 0 and messages:
            store.db.execute("UPDATE conversations SET seen_at = ? WHERE id = ?",
                             ((NOW - timedelta(hours=3)).isoformat(timespec="seconds"), id))
        store.db.execute("UPDATE conversations SET last_sync_at = ?, last_error = ? WHERE id = ?",
                         ((NOW - timedelta(minutes=g)).isoformat(timespec="seconds"), error, id))
        store.db.commit()
        row = store.db.execute("SELECT MIN(id) FROM messages WHERE conversation = ?", (id,)).fetchone()[0]
        first_ids.append(row)

    # 单聊：王芳、陈静在 自动起草档（一份草稿已就绪、一份起草失败），刘洋仅监听且我已回。
    for i, (source, name, mode) in enumerate((("dingtalk", "王芳", "draft"), ("dingtalk", "刘洋", "listen"),
                                               ("channel", "陈静", "draft"))):
        remote = f"demo-dm-{i}"
        id = store.add_conversation(Conversation(source, remote, name), chat="direct", projects=["mx", "ops"] if i == 0 else ["mx"])
        actions.update_conversations(store, [id], {"mode": mode})
        store.db.execute("UPDATE conversations SET draft_since = ? WHERE id = ? AND mode = 'draft'",
                         ((NOW - timedelta(days=1)).isoformat(), id))
        store.db.commit()
        store.add_messages(id, [
            message(source, remote, 0, name, "在吗？登录页又白屏了，能帮忙看下吗", NOW - timedelta(minutes=25 + i * 90)),
            *([message(source, remote, 1, name, "好的，我看下", NOW - timedelta(minutes=10), mine=True),
               message(source, remote, 2, name, "接口说明：<http://deck.demo.test:5001/swagger/index.html#/FileUpload/post_api_FileUpload_upload>",
                       NOW - timedelta(minutes=8), mine=True)] if i == 1 else []),
        ], {"me"})
        if i == 1:
            # 连发两条：第一条改过且以 AI 身份发出，只有最后一条显示时间。
            store.db.execute("UPDATE messages SET ai_sent = 1, edited_at = ? WHERE id = (SELECT MIN(id) FROM messages WHERE conversation = ? AND is_me = 1)",
                             (NOW.isoformat(timespec="seconds"), id))
            store.db.commit()
        if mode == "draft":
            first = store.db.execute("SELECT id FROM messages WHERE conversation = ? ORDER BY id LIMIT 1", (id,)).fetchone()[0]
            store.claim_reply_draft(first)
            if i == 0:
                store.finish_reply_draft(first, "你好，登录页白屏我这边先看一下，请问是哪个环境、什么时间开始出现的？")
            else:
                store.finish_reply_draft(first, None, "模型连接失败或超时；请求可能已计费，未自动重试")

    # 群里几个人接连反馈（群聊默认仅 @我，不计入需回复）；周婷连发几条，合成一项需回复。
    store.add_conversation(Conversation("dingtalk", "demo-dm-burst", "周婷"), chat="direct", projects=["mx"])
    for name, lines in (("MX 测试与验收", (("张伟", "导出报表一直转圈，最后提示超时", 18), ("赵敏", "我这边也是，导出失败", 15),
                                         ("黄强", "+1，三个月的数据也导出失败", 12),
                                         # 平台上按 Markdown 写的消息：deck 里也渲染，不露出星号。
                                         ("刘洋", "未发送的输入内容会保存在浏览器本地，**文字草稿保留 7 天**，附件草稿只保留 2 小时\n"
                                                  "**输入框：7 天。**\n不跨设备保留", 10))),
                        ("周婷", (("周婷", "在吗", 7), ("周婷", "合同发你了", 6), ("周婷", "1", 5)))):
        row = store.db.execute("SELECT id, source, remote_id FROM conversations WHERE name = ?", (name,)).fetchone()
        store.add_messages(row["id"], [message(row["source"], row["remote_id"], 100 + i, sender, text, NOW - timedelta(minutes=minutes))
                                       for i, (sender, text, minutes) in enumerate(lines)], {"me"})

    # 新加入的群只补拉到最近：平台上更早的未读没拉到本地，未读数显示为「N+」。
    store.db.execute("UPDATE conversations SET seen_at = NULL,"
                     " history_from = (SELECT MIN(sent_at) FROM messages WHERE conversation = conversations.id)"
                     " WHERE name = 'MX 测试与验收'")
    store.db.commit()

    # 已接入但尚未关联项目的会话，与项目关联无关地继续采集。
    unlinked = store.add_conversation(Conversation("channel", "demo-unlinked", "待归类沟通"), chat="direct")
    store.add_messages(unlinked, [message("channel", "demo-unlinked", 0, "王芳", "下周一起确认需求清单", NOW - timedelta(minutes=8))], {"me"})
    store.db.execute("UPDATE conversations SET seen_at = ?, last_sync_at = ? WHERE id = ?",
                     ((NOW - timedelta(hours=1)).isoformat(), NOW.isoformat(), unlinked))
    store.db.commit()

    # 平台会话列表：假命令行工具返回，含 deck 里还没有的会话。
    def ago(minutes):
        return (NOW - timedelta(minutes=minutes)).isoformat(timespec="seconds")
    dingtalk = [{"openConversationId": f"demo-{g}", "name": name, "conversationType": "group", "lastMsgCreateAt": ago(g * 30)}
                for g, (_, source, name, *_rest) in enumerate(CONVERSATIONS) if source == "dingtalk"]
    dingtalk += [{"openConversationId": "demo-dm-0", "name": "王芳", "conversationType": "direct", "lastMsgCreateAt": ago(25)},
                 {"openConversationId": "demo-new-0", "name": "MX 运营反馈", "conversationType": "group", "lastMsgCreateAt": ago(5)},
                 {"openConversationId": "demo-new-1", "name": "孙丽", "conversationType": "direct", "lastMsgCreateAt": ago(12)}]
    channel = [{"id": f"demo-{g}", "type": "group", "name": name, "last_message_created_at": ago(g * 30)}
               for g, (_, source, name, *_rest) in enumerate(CONVERSATIONS) if source == "channel"]
    channel += [{"id": "demo-new-2", "type": "dm", "name": "dm-demo", "last_message_created_at": ago(40),
                 "member_previews": [{"id": "me", "display_name": ME}, {"id": "u-9", "display_name": "吴昊"}]}]
    (tools / "dingtalk-chats.json").write_text(json.dumps({"chats": dingtalk}, ensure_ascii=False))
    (tools / "channel-chats.json").write_text(json.dumps({"data": channel}, ensure_ascii=False))

    tasks = [
        ("修复上传附件失败", "mx", "doing", "urgent", (NOW + timedelta(days=1)).date(), [first_ids[0] + 2, first_ids[0] + 1]),
        ("登录页白屏排查", "mx", "todo", "high", (NOW - timedelta(days=2)).date(), [first_ids[4]]),
        ("整理 MX 二期需求清单，和产品、设计一起过一遍优先级，周五前给出排期", "mx", "review", "medium", None, []),
        ("数据库主从切换演练", "ops", "done", "medium", (NOW - timedelta(days=1)).date(), [first_ids[10]]),
        ("订单服务 P0 复盘", "ops", "todo", "high", NOW.date(), [first_ids[9]]),
        ("客户A 验收材料", "delivery", "doing", "medium", (NOW + timedelta(days=7)).date(), [first_ids[13]]),
        ("合同第三条确认", "delivery", "todo", "low", None, [first_ids[22]]),
        ("个人：更新简历", None, "todo", "low", None, []),
    ]
    task_ids = []
    for title, project, status, priority, due, linked in tasks:
        task = actions.add_task(store, {"title": title, "project": project, "status": status, "priority": priority,
                                        "due": due.isoformat() if due else None,
                                        **({"source_message_id": linked[0]} if linked and linked[0] else {}),
                                        "message_ids": [m for m in linked if m]})
        task_ids.append(task["id"])
    actions.update_task(store, task_ids[3], {"resolution": "原因：主从切换需要验证。处理方式：完成测试环境切换演练。"
                                                          "验证结果：演示用例通过。未核对：生产环境。"})
    # 管家在后台建的任务（不调用模型）：显示在管家对话里。
    store.claim_butler_review(first_ids[4])
    store.finish_butler_review(first_ids[4], "create", task_ids[1], reason="用户反馈登录页白屏，属于需要排查的故障。")
    # 交给 agent 的记录（不启动进程）：上传附件任务先跑完一次、又由管家派出一次正在运行；登录页白屏的一次没跑完。
    for task_id, actor, status, commits, summary, error in (
            (task_ids[0], "me", "done", 2, "大附件改为分片上传，并补充了失败提示。\n\n- **原因**：上传接口对大于 10MB 的附件没有分片。\n"
             "- **改动**：`upload.ts` 按 5MB 分片上传。\n- **验证**：上传 20MB 附件。\n- **回退**：撤销该分支的提交。", None),
            (task_ids[0], "ai", "running", None, None, None),
            (task_ids[1], "ai", "failed", 0, None, "运行超过 60 分钟，已结束")):
        run = store.add_agent_run(task_id, actor)
        store.start_agent_run(run, f"deck/task-{task_id}", f"{home}/agents/task-{task_id}/worktree", "0" * 40, 0)
        if status != "running":
            store.finish_agent_run(run, status, commits=commits, summary=summary, error=error)
    # 管家的一轮假记录（不调用模型）：带一个待确认操作，截图用。
    shared = store.db.execute("SELECT id, name FROM conversations WHERE name = '刘洋'").fetchone()
    cited = store.message(first_ids[0])
    turn, _ = store.claim_assistant_turn("demo-assistant", "昨天有谁找我？把刘洋改成自动回复", None, False)
    store.finish_assistant_turn(turn["id"], {
        "answer": f"昨天找你的有 **1 人**：\n\n- **{cited['sender_name']}**：「{cited['text']}」[M{first_ids[0]}]，还没回复。\n\n"
                  "刘洋的会话已生成待确认操作：改为 `AI 回复`（超时未回时管家可直接代答或追问）。",
        "references": [{"kind": "message", "id": first_ids[0]}],
        "usage": {"input_tokens": 1200, "output_tokens": 160}, "context": {"messages": 12, "tasks": 3, "limited": False},
        "actions": [{"type": "update_conversations", "status": "pending",
                     "summary": f"{shared['name']}：档位 仅监听 → AI 回复",
                     "args": {"ids": [shared["id"]], "data": {"mode": "draft"}}}]})
    # 挂着的消息已过保留期被清理。
    store.link_task_message(task["id"] - 3, 99999, "me")

    for action, target, detail, result, _ in [
        ("message.send", "dingtalk:demo-0", {"conversation": "management-x-dev-TEST", "text": "收到"}, "ok", 50),
        ("message.send", "channel:demo-5", {"conversation": "MX 发布通知", "text": "已发布"},
         "error: drlee: Validation failed: invalid thread_root_id", 40),
        ("task.add", "1", {"title": "修复上传附件失败"}, "ok", 30),
        ("config.update", "settings", {"reply_reminder_hours": 2}, "ok", 10),
        # 后台提醒只记在日志「提醒」分类里。
        ("notify.reminder", "dingtalk:demo-0", {"delivery": 1, "message": 1}, "ok", 5),
        ("notify.reminder", "channel:demo-2", {"delivery": 2, "message": 2}, "状态已变化，取消提醒", 3),
    ]:
        store.audit("me", action, target, detail, result)
    # 操作日志按编号排序：时间也按编号递增，越新越近。
    ids = [r[0] for r in store.db.execute("SELECT id FROM audit ORDER BY id")]
    for i, id in enumerate(ids):
        at = NOW - timedelta(minutes=5 * (len(ids) - i))
        store.db.execute("UPDATE audit SET at = ? WHERE id = ?", (at.isoformat(timespec="seconds"), id))
    store.db.commit()
    store.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("home", type=Path, help="演示数据目录（会被清空重建）")
    parser.add_argument("--port", type=int, default=18780)
    args = parser.parse_args()
    home = args.home.resolve()
    if home == (Path.home() / ".deck").resolve():
        print("不能覆盖正式数据目录", file=sys.stderr)
        return 1
    build(home, args.port)
    print(json.dumps({"home": str(home), "port": args.port}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
