"""管家群聊桥接：把钉钉管家群里你发的话交给全局管家对话，答复由机器人发回群里；
支持「确认 / 取消」处理待确认操作，以及「允许 / 拒绝」处理 agent 权限请求。"""

import re
from datetime import datetime, timedelta, timezone

from . import agents, ai, assistant, content, notify
from .adapters import adapter_for
from .config import Config
from .labels import BOT_NAME
from .store import Store

# 管家群里只答最近这段时间发的话：deck 停过一阵再启动时，不补答早先的话。
CHAT_WINDOW = timedelta(minutes=10)
_COMMAND = re.compile(r"(确认|取消)\s*(\d+)?")
_PERM_COMMAND = re.compile(r"(允许|拒绝)\s*(\d+)?")
_RESTART = "新一轮"


def _for_dingtalk(text: str) -> str:
    """答复发到钉钉：引用编号换成文字，去掉钉钉显示不了的反引号，@ 换成全角免得真的 @ 人。"""
    text = re.sub(r"\s?\[M\d+\]", "", re.sub(r"\s?\[T(\d+)\]", r"（任务 #\1）", text)).replace("`", "").replace("@", "＠")
    return text if len(text) <= 3000 else text[:3000] + "…（完整答复在 deck 网页的管家里）"


def _ask(store: Store, config: Config, row) -> str:
    clean, _ = content.parse(row["source"], row["raw"], row["text"])
    text = (clean or row["text"]).strip()
    restart = text.startswith(_RESTART)
    question = text.removeprefix(_RESTART).lstrip(" ：:，,") if restart else text
    images = ai.image_parts(store, config, [row])
    turns = store.assistant_turns()
    try:
        view = assistant.discuss(store, config, question, f"dingtalk-{row['id']}", turns[-1]["id"] if turns else None,
                                 restart=restart, images=images)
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
