"""管家的后台部分。
一是超时的需回复：AI 可读会话里超过提醒等待时间仍未处理的，由 AI 判断是不是要跟进的事；对得上已有未完成任务就把消息挂上去，
否则新建任务；需要改代码且项目有本地仓库的交给 agent。结果都推送。自动起草档照常只起草，不发送。
二是管家群里的对话：推送所在的钉钉群里你发的话交给管家（和网页上是同一个对话），答复由机器人发回群里；
回「确认」「取消」处理最新一轮的待确认操作，和在网页上点一样。"""

import json
import re
from datetime import datetime, timedelta, timezone

from . import actions, agents, ai, assistant, notify
from .adapters import adapter_for
from .attention import Thread, attention, threads
from .config import Config
from .labels import BOT_NAME, PRIORITIES
from .store import Store

# 每轮最多判断几段，避免积压时集中消耗模型额度。
PER_ROUND = 3
# 管家群里只答最近这段时间发的话：deck 停过一阵再启动时，不补答早先的话。
CHAT_WINDOW = timedelta(minutes=10)
_COMMAND = re.compile(r"(确认|取消)\s*(\d+)?")
_PERM_COMMAND = re.compile(r"(允许|拒绝)\s*(\d+)?")
_RESTART = "新一轮"
PROMPT = ("你是 deck 管家，替用户判断一段超时未回的会话消息该怎么处理。" + ai.SAFETY_PROMPT +
          "thread 是这段需回复的消息编号；context 里有会话最近的消息、相关的未完成任务和项目背景。"
          "纯闲聊、问候、通知、不需要回复也不需要跟进选 none；"
          "不需要建任务、能根据已有上下文/项目背景/任务直接回答的普通问题或进度询问选 reply，并在 reply 里写出回复正文；"
          "对方提了故障或需求但缺少关键信息（复现步骤、期望结果、具体页面或范围）、现在建任务容易猜错时选 clarify，并在 reply 里写 1～2 个最关键的追问；"
          "和某个未完成任务说的是同一件事选 attach；"
          "信息明确的故障、需求或要有人动手处理的事选 create。needs_code 只在明确是软件缺陷或要改代码实现时为 true。"
          "判断是不是同一件事，按项目、具体事项、提出人和原消息核对；同一人在同一会话提的新问题也要单独建。"
          "description 写清问题、期望结果和关键范围，沿用对方原话，不要改写成你的方案。"
          "写 reply 时直接回答对方关心的事，用对方熟悉的词；只说已核实的进度、有用的下一步，或一句需要对方回答的问题；"
          "不复述对方原话，不写模板回执和内部任务编号，不带 [M编号] 等引用标记；不知道就不要编造。"
          "只输出一个 JSON 对象，不要其他文字："
          '{"action": "none" | "reply" | "clarify" | "attach" | "create", '
          '"reply": 给对方的建议回复或追问（reply / clarify 时）, '
          '"task_id": 已有任务编号（attach 时）, '
          '"title": 任务标题（create 时，30 字以内）, "description": 问题描述（create 时，沿用对方原话的要点）, '
          '"priority": "urgent" | "high" | "medium" | "low", "needs_code": true | false, "reason": 一句话理由}')


def pending(store: Store, config: Config, now: datetime | None = None) -> list[Thread]:
    """AI 可读会话里、最早一条已超过提醒等待时间、最新一条还没判断过的需回复，从旧到新。"""
    paused = store.paused_sources()
    due = [thread for thread in threads(attention(store, config, now=now or datetime.now(timezone.utc)))
           if ai.readable(thread.latest.message["conversation_mode"]) and thread.latest.message["source"] not in paused
           and thread.first.wait is not None and thread.first.waiting_minutes >= thread.first.wait]
    reviewed = store.butler_reviewed([thread.latest.message["id"] for thread in due])
    return [thread for thread in due if thread.latest.message["id"] not in reviewed]


def _open_tasks(store: Store, conversation: int) -> dict[int, dict]:
    """可挂的任务：会话关联项目里、或来源是这个会话的未完成任务。"""
    projects = set(store.conversation_projects(conversation))
    return {row["id"]: row for row in store.tasks(ai_only=True) if row["status"] != "done" and (
        row["project"] in projects or (row["source"] and json.loads(row["source"]).get("conversation_id") == conversation))}


def decide(store: Store, thread: Thread, tasks: dict[int, dict]) -> dict:
    target = thread.latest.message
    refs = ai.conversation_context(store, target)
    known = {ref["id"] for ref in refs if ref["kind"] == "task"}
    refs.extend({"kind": "task", "id": row["id"], "title": row["title"], "text": row["description"][:500],
                 "status": row["status"], "project": row["project"]} for id, row in tasks.items() if id not in known)
    payload = json.dumps({"thread": [item.message["id"] for item in thread.items], "context": refs}, ensure_ascii=False)
    if len(payload) > 48000:
        raise ValueError("会话上下文过大，管家暂不判断；未静默截断")
    reply = ai.complete(store, [{"role": "system", "content": PROMPT}, {"role": "user", "content": payload}],
                        action="ai.butler")
    return _parse(reply["text"], tasks)


def _parse(text: str, tasks: dict[int, dict]) -> dict:
    match = re.search(r"\{.*\}", text, re.S)
    try:
        data = json.loads(match.group(0)) if match else None
    except json.JSONDecodeError:
        data = None
    if not isinstance(data, dict) or data.get("action") not in ("none", "reply", "clarify", "attach", "create"):
        raise ValueError("管家返回的格式无效")
    reply_text = re.sub(r"\s*\[[MT]\d+\]", "", str(data.get("reply") or "")).strip()[:2000]
    if data["action"] in ("reply", "clarify") and not reply_text:
        raise ValueError("管家没有给出回复内容")
    if data["action"] == "attach":
        try:
            data["task_id"] = int(data.get("task_id"))
        except (TypeError, ValueError):
            data["task_id"] = None
        if data["task_id"] not in tasks:
            raise ValueError("管家选的任务不存在或已完成")
    if data["action"] == "create" and not (isinstance(data.get("title"), str) and data["title"].strip()):
        raise ValueError("管家没有给出任务标题")
    return {"action": data["action"], "reply": reply_text, "task_id": data.get("task_id"),
            "title": str(data.get("title") or "").strip()[:100], "description": str(data.get("description") or "")[:8000],
            "priority": data.get("priority") if data.get("priority") in PRIORITIES else "medium",
            "needs_code": data.get("needs_code") is True, "reason": str(data.get("reason") or "")[:200]}


def apply(store: Store, config: Config, thread: Thread, decision: dict) -> int | None:
    """执行判断，返回相关任务编号；代答和追问只存草稿并推送，不自动发送。"""
    ids = [item.message["id"] for item in thread.items]
    row = thread.latest.message
    where = notify.origin(row)
    if decision["action"] == "none":
        return None
    if decision["action"] in ("reply", "clarify"):
        store.save_reply_draft(row["id"], decision["reply"])
        title = "建议代答" if decision["action"] == "reply" else "建议追问"
        hint = ("未自动发送；在 deck 点「使用草稿」，或在这里让我发出去即可确认发送。"
                if decision["action"] == "reply"
                else "需求信息还不完整，未建任务也未自动发送；确认后可发给对方。")
        notify.announce(store, "task", f"deck · 管家{title}",
                        f"#### {title}\n\n{where}\n\n> {notify.escape(decision['reply'], 400)}\n\n{hint}")
        return None
    if decision["action"] == "attach":
        existing = set(store.task_message_ids(decision["task_id"]))
        added = [id for id in ids if id not in existing]
        task = actions.link_task_message(store, decision["task_id"], ids, actor="ai")
        resumed = ""
        if added and store.agent_runs(task["id"]):
            if store.agent_runs(task["id"], ("starting", "running")):
                resumed = "\n\nagent 正在处理这个任务，本轮结束后可再重跑。"
            else:
                try:
                    run = agents.start(store, config, task["id"], actor="ai", follow_up=added)
                    resumed = f"\n\n已唤醒原 agent 继续跟进，分支 `{run['branch']}`。"
                except ValueError as error:
                    resumed = f"\n\n没能唤醒原 agent：{notify.escape(str(error), 200)}"
        notify.announce(store, "task", "deck · 管家跟进",
                        f"#### 跟进已有任务\n\n{where}\n\n新消息已挂到任务「{notify.escape(task['title'], 80)}」。{resumed}")
        return task["id"]
    task = actions.add_task(store, {"title": decision["title"], "description": decision["description"],
                                    "priority": decision["priority"], "source_message_id": ids[0],
                                    "message_ids": ids[1:]}, actor="ai")
    dispatched = ""
    if decision["needs_code"]:
        try:
            run = agents.start(store, config, task["id"], actor="ai")
            dispatched = f"\n\n已交给 agent，分支 `{run['branch']}`。"
        except ValueError as error:
            dispatched = f"\n\n需要改代码，但没能交给 agent：{notify.escape(str(error), 200)}"
    notify.announce(store, "task", "deck · 管家建了任务",
                    f"#### 新任务\n\n{where}\n\n「{notify.escape(task['title'], 80)}」"
                    f"（{PRIORITIES[task['priority']]}）{dispatched}")
    return task["id"]


def run_once(store: Store, config: Config) -> int:
    if not ai.ready(store):
        return 0
    count = 0
    for thread in pending(store, config)[:PER_ROUND]:
        row = thread.latest.message
        if not store.claim_butler_review(row["id"]):
            continue
        count += 1
        target = f"{row['source']}:{row['conversation_remote_id']}"
        try:
            decision = decide(store, thread, _open_tasks(store, row["conversation"]))
            task = apply(store, config, thread, decision)
        except (ValueError, LookupError) as error:  # ModelError、RequestError 也是 ValueError；原因可展示。
            store.finish_butler_review(row["id"], None, None, str(error))
            store.audit("ai", "butler.review", target, {"message": row["id"]}, f"error: {error}")
            if isinstance(error, ai.RequestError):
                break
            continue
        except Exception as error:  # noqa: BLE001 - 失败可见、不重试，异常原文可能含消息内容，只记类型。
            store.finish_butler_review(row["id"], None, None, type(error).__name__)
            store.audit("ai", "butler.review", target, {"message": row["id"]}, f"error: {type(error).__name__}")
            continue
        store.finish_butler_review(row["id"], decision["action"], task, reason=decision["reason"] or None)
        store.audit("ai", "butler.review", target, {"message": row["id"], "action": decision["action"],
                                                    "task": task, "reason": decision["reason"]}, "ok")
    return count


def _for_dingtalk(text: str) -> str:
    """答复发到钉钉：引用编号换成文字，去掉钉钉显示不了的反引号，@ 换成全角免得真的 @ 人。"""
    text = re.sub(r"\s?\[M\d+\]", "", re.sub(r"\s?\[T(\d+)\]", r"（任务 #\1）", text)).replace("`", "").replace("@", "＠")
    return text if len(text) <= 3000 else text[:3000] + "…（完整答复在 deck 网页的管家里）"


def _ask(store: Store, config: Config, row) -> str:
    text = row["text"].strip()
    restart = text.startswith(_RESTART)
    question = text.removeprefix(_RESTART).lstrip(" ：:，,") if restart else text
    turns = store.assistant_turns()
    try:
        view = assistant.discuss(store, config, question, f"dingtalk-{row['id']}", turns[-1]["id"] if turns else None,
                                 restart=restart)
    except ValueError as error:  # 含对话已前移、需要新一轮、AI 未就绪；都没调用模型。
        hint = "发「新一轮 + 问题」开始新一轮。" if "新一轮" in str(error) else ""
        return f"没能回答：{notify.escape(str(error), 300)}。{hint}"
    turn = next(turn for turn in view["turns"] if turn["request_id"] == f"dingtalk-{row['id']}")
    if turn["status"] != "done":
        return f"没能回答：{notify.escape(turn['error'] or '结果未知，请在 deck 网页的管家里查看', 300)}"
    parts = [text] if (text := _for_dingtalk(turn["result"]["answer"]).strip()) else []
    pending = [(i, a) for i, a in enumerate(turn["result"]["actions"], 1) if a["status"] == "pending"]
    if pending:
        if len(pending) == 1:
            parts.append(f"**待确认**\n\n{notify.escape(pending[0][1]['summary'])}")
            parts.append("回复「确认」或「取消」。")
        else:
            parts.append("**待确认**\n\n" + "\n".join(f"{i}. {notify.escape(a['summary'])}" for i, a in pending))
            parts.append("回复「确认」全部执行，「确认 1」执行第 1 条，或「取消」。")
    return "\n\n".join(parts)


def _format_outcome(action: dict) -> str:
    """钉钉里的执行结果：单行、不重复泛化回执；新建任务直接用带任务编号的回执。"""
    status = action["status"]
    if status == "done":
        if action.get("type") == "create_task" and (receipt := (action.get("receipt") or {}).get("text")):
            return notify.escape(receipt, 200)
        return f"已执行 · {notify.escape(action['summary'])}"
    if status == "cancelled":
        return f"已取消 · {notify.escape(action['summary'])}"
    label = assistant.ACTION_STATUS.get(status, status)
    error = action.get("error")
    return f"{label} · {notify.escape(action['summary'])}" + (f"（{notify.escape(error, 200)}）" if error else "")


def _act(store: Store, config: Config, confirm: bool, number: int | None) -> str:
    """处理最新一轮的待确认操作：和网页上点确认、取消是同一个操作，每个只执行一次。"""
    turns = assistant.read(store)["turns"]
    turn = turns[-1] if turns else None
    items = turn["result"]["actions"] if turn and turn["result"] else []
    chosen = [i for i, action in enumerate(items) if action["status"] == "pending"]
    if number is not None:
        if number - 1 not in chosen:
            return f"最新一轮没有第 {number} 个待确认操作。"
        chosen = [number - 1]
    if not chosen:
        return "最新一轮没有待确认的操作。"
    for index in chosen:
        try:
            assistant.act(store, config, lambda source: adapter_for(source, config), store.via, turn["id"], index, confirm)
        except (ValueError, LookupError):
            pass  # 刚在网页上处理过：下面按最新状态列出。
    done = next(t for t in assistant.read(store)["turns"] if t["id"] == turn["id"])["result"]["actions"]
    lines = [_format_outcome(done[index]) for index in chosen]
    return lines[0] if len(lines) == 1 else "\n".join(f"{index + 1}. {line}" for index, line in zip(chosen, lines))


def _decide_permission(store: Store, allow: bool, number: int | None) -> str:
    """处理 agent 的待授权请求：默认最新一条，也可按编号指定。"""
    pending = store.agent_permissions(status="pending", limit=20)
    target = next((row for row in pending if row["id"] == number), None) if number is not None else (pending[0] if pending else None)
    if not target:
        return f"没有编号 {number} 的待授权请求。" if number is not None else "当前没有待授权的 agent 请求。"
    try:
        agents.decide_permission(store, target["id"], allow)
    except (ValueError, LookupError) as error:
        return str(error)
    task = store.task(target["task"])
    title = f"任务「{notify.escape(task['title'], 60)}」" if task else f"任务 #{target['task']}"
    verb = "已允许" if allow else "已拒绝"
    return f"{verb} · {title}执行 {notify.escape(target['tool'], 40)}：{notify.escape(target['summary'], 120)}"


def chat_once(store: Store, config: Config, now: datetime | None = None) -> int:
    """管家群里你发的每条话只处理一次：先占用再处理，回复失败记日志、不重发。"""
    since = ((now or datetime.now(timezone.utc)) - CHAT_WINDOW).isoformat(timespec="seconds")
    count = 0
    for row in store.butler_chat(since, BOT_NAME):
        if not store.claim_butler_review(row["id"]):
            continue
        count += 1
        body = row["text"].strip()
        command = _COMMAND.fullmatch(body)
        perm = None if command else _PERM_COMMAND.fullmatch(body)
        kind, error = ("confirm" if command else "permission" if perm else "ask"), None
        try:
            if command:
                text = _act(store, config, command[1] == "确认", int(command[2]) if command[2] else None)
            elif perm:
                text = _decide_permission(store, perm[1] == "允许", int(perm[2]) if perm[2] else None)
            else:
                text = _ask(store, config, row)
            notify.reply(text)
        except Exception as failure:  # noqa: BLE001 - 回复可能已送达，不重发；异常原文可能含消息内容，只记可展示的原因或类型。
            error = str(failure) if isinstance(failure, ValueError) else type(failure).__name__
        store.finish_butler_review(row["id"], kind, None, error)
        conversation = store.conversation(row["conversation"])
        store.audit("me", "butler.chat", f"dingtalk:{conversation['remote_id']}", {"message": row["id"], "kind": kind},
                    f"error: {error}" if error else "ok")
    return count


class Butler:
    """后台检查入口；进程启动后的第一轮先把上次中断的判断标为结果未知。"""

    def __init__(self) -> None:
        self._recovered = False

    def __call__(self, store: Store, config: Config) -> int:
        if not self._recovered:
            store.abandon_butler_reviews()
            self._recovered = True
        return run_once(store, config)
