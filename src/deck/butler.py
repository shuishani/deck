"""管家的后台分诊部分。
AI 可读会话里超过提醒等待时间仍未处理的需回复，由 AI 判断该怎么处理：
闲聊不理会（none）、直接代答（reply）、追问细节（clarify）、挂到已有任务（attach）或新建任务（create）；
「AI 可读」档下代答和追问只存草稿并推送，「AI 回复」档（draft）下直接发送并推送通知；
需要改代码且项目有本地仓库的交给 agent，会话未唯一关联项目时只给建议项目、不自动归类也不派 agent。
钉钉管家群的对话桥接在 butler_chat.py，这里保留 chat_once 导出。"""

import json
import re
from datetime import datetime, timezone

from . import actions, agents, ai, notify
from .adapters import adapter_for as default_adapter_for
from .attention import Thread, attention, threads
from .butler_chat import chat_once  # noqa: F401
from .config import Config
from .labels import PRIORITIES
from .runner import ToolError
from .store import Store

# 每轮最多判断几段，避免积压时集中消耗模型额度。
PER_ROUND = 3
PROMPT = ("你是 deck 管家，替用户判断一段超时未回的会话消息该怎么处理。" + ai.SAFETY_PROMPT +
          "thread 是这段需回复的消息编号；context 里有会话最近的消息、相关的未完成任务和项目背景。"
          "纯闲聊、问候、通知、不需要回复，或同会话后续已有其他同事给出明确结论且对方已确认的选 none；"
          "不需要建任务、且能根据上下文/项目背景/已有任务直接核实答案的普通问题或进度询问才选 reply，并在 reply 里写出回复正文；"
          "拿不准或查不到依据时严禁选 reply 猜测作答，宁可建任务（create）交给人工核查，或缺关键信息时选 clarify；"
          "对方提了故障或需求但缺少关键信息、现在建任务容易猜错时选 clarify，并在 reply 里只问 1 个最短、最容易回答的关键问题；"
          "和某个未完成任务说的是同一件事选 attach；"
          "信息明确的故障、需求或要有人动手处理的事选 create。"
          "若附带了消息图片，请结合图片内容判断；若消息有图片但未能加载，不要追问图里可能已写明的信息。"
          "needs_code 只在明确是代码缺陷或功能改动时为 true；查日志、单据卡住、第三方服务超时、运维排查或配置核对均为 false。"
          "当提供了 candidate_projects 且选 create 时，若能明显看出属于其中某个项目，可在 suggested_project 填该项目的 key（只做建议，不自动归类），不确定填 null。"
          "判断是不是同一件事，按项目、具体事项、提出人和原消息核对；同一人在同一会话提的新问题也要单独建。"
          "description 写清问题、期望结果和关键范围，沿用对方原话，不要改写成你的方案。"
          + ai.REPLY_STYLE +
          "只输出一个 JSON 对象，不要其他文字："
          '{"action": "none" | "reply" | "clarify" | "attach" | "create", '
          '"reply": 给对方的建议回复或追问（reply / clarify 时）, '
          '"task_id": 已有任务编号（attach 时）, '
          '"title": 任务标题（create 时，30 字以内）, "description": 问题描述（create 时，沿用对方原话的要点）, '
          '"priority": "urgent" | "high" | "medium" | "low", "needs_code": true | false, '
          '"suggested_project": 建议归属的项目 key 或 null, "reason": 一句话理由}')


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


def _candidate_projects(store: Store, conversation: int) -> dict[str, dict]:
    """会话未唯一关联项目时，返回可供管家建议的候选项目（多项目用已关联的，未关联用全部项目）。"""
    linked = store.conversation_projects(conversation)
    if len(linked) == 1:
        return {}
    rows = [proj for key in linked if (proj := store.project(key))] if linked else store.projects()
    return {row["key"]: dict(row) for row in rows}


def _can_auto_reply(row) -> bool:
    """仅在「AI 回复」档（draft）且消息晚于切入该档时间时，允许管家直接代答或追问。"""
    return (row["conversation_mode"] == "draft" and bool(row["draft_since"])
            and datetime.fromisoformat(row["sent_at"]) >= datetime.fromisoformat(row["draft_since"]))


def decide(store: Store, thread: Thread, tasks: dict[int, dict],
           candidates: dict[str, dict] | None = None, *,
           config: Config | None = None, adapter_for=None) -> dict:
    target = thread.latest.message
    refs = ai.conversation_context(store, target)
    known = {ref["id"] for ref in refs if ref["kind"] == "task"}
    refs.extend({"kind": "task", "id": row["id"], "title": row["title"], "text": row["description"][:500],
                 "status": row["status"], "project": row["project"]} for id, row in tasks.items() if id not in known)
    body: dict = {"thread": [item.message["id"] for item in thread.items], "context": refs}
    if candidates:
        body["candidate_projects"] = [
            {"key": key, "name": proj["name"], "background": (proj.get("background") or "")[:300]}
            for key, proj in candidates.items()
        ]
    payload = json.dumps(body, ensure_ascii=False)
    if len(payload) > 48000:
        raise ValueError("会话上下文过大，管家暂不判断；未静默截断")
    user = ai.user_content(store, config, payload, [item.message for item in thread.items], adapter_for=adapter_for)
    reply = ai.complete(store, [{"role": "system", "content": PROMPT + ai.butler_preference(store)},
                                {"role": "user", "content": user}],
                        action="ai.butler")
    return _parse(reply["text"], tasks, candidates)


def _parse(text: str, tasks: dict[int, dict], candidates: dict[str, dict] | None = None) -> dict:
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
    suggested = data.get("suggested_project")
    if not (isinstance(suggested, str) and candidates and suggested in candidates):
        suggested = None
    return {"action": data["action"], "reply": reply_text, "task_id": data.get("task_id"),
            "title": str(data.get("title") or "").strip()[:100], "description": str(data.get("description") or "")[:8000],
            "priority": data.get("priority") if data.get("priority") in PRIORITIES else "medium",
            "needs_code": data.get("needs_code") is True, "suggested_project": suggested,
            "reason": str(data.get("reason") or "")[:200]}


def apply(store: Store, config: Config, thread: Thread, decision: dict, *,
          adapter_for=None) -> tuple[int | None, str]:
    """执行判断，返回 (相关任务编号, 实际执行的动作)。"""
    ids = [item.message["id"] for item in thread.items]
    row = thread.latest.message
    where = notify.origin(row)
    if decision["action"] == "none":
        return None, "none"
    if decision["action"] in ("reply", "clarify"):
        store.save_reply_draft(row["id"], decision["reply"])
        if _can_auto_reply(row):
            try:
                actions.send(store, config, adapter_for or (lambda source: default_adapter_for(source, config)),
                             row["conversation"], decision["reply"], row["remote_id"], True,
                             handle=row["id"], actor="ai")
            except Exception as error:  # noqa: BLE001 - 发送失败降级为草稿并通知，绝不重试。
                detail = str(error) if isinstance(error, (ValueError, ToolError)) else type(error).__name__
                title = "建议代答" if decision["action"] == "reply" else "建议追问"
                notify.announce(store, "task", f"deck · 管家{title}",
                                f"#### {title}（自动发送失败）\n\n{where}\n\n> {notify.escape(decision['reply'], 400)}\n\n"
                                f"自动发送失败（{notify.escape(detail, 120)}），已存为草稿；请在 deck 核对后发送。")
                return None, decision["action"]
            title = "已自动代答" if decision["action"] == "reply" else "已自动追问"
            notify.announce(store, "task", f"deck · 管家{title}",
                            f"#### {title}\n\n{where}\n\n> {notify.escape(decision['reply'], 400)}\n\n已按「AI 回复」档直接发送。")
            return None, f"auto_{decision['action']}"
        title = "建议代答" if decision["action"] == "reply" else "建议追问"
        hint = ("未自动发送；在 deck 点「使用草稿」，或在这里让我发出去即可确认发送。"
                if decision["action"] == "reply"
                else "需求信息还不完整，未建任务也未自动发送；确认后可发给对方。")
        notify.announce(store, "task", f"deck · 管家{title}",
                        f"#### {title}\n\n{where}\n\n> {notify.escape(decision['reply'], 400)}\n\n{hint}")
        return None, decision["action"]
    auto_agent = ai.settings(store)["butler_auto_agent"]
    if decision["action"] == "attach":
        existing = set(store.task_message_ids(decision["task_id"]))
        added = [id for id in ids if id not in existing]
        task = actions.link_task_message(store, decision["task_id"], ids, actor="ai")
        resumed = ""
        if added and store.agent_runs(task["id"]):
            if store.agent_runs(task["id"], ("starting", "running")):
                resumed = "\n\nagent 正在处理这个任务，本轮结束后可再重跑。"
            elif not auto_agent:
                resumed = "\n\n当前已关闭自动派发 agent，未自动唤醒原 agent。"
            else:
                try:
                    run = agents.start(store, config, task["id"], actor="ai", follow_up=added)
                    resumed = f"\n\n已唤醒原 agent 继续跟进，分支 `{run['branch']}`。"
                except ValueError as error:
                    resumed = f"\n\n没能唤醒原 agent：{notify.escape(str(error), 200)}"
        notify.announce(store, "task", "deck · 管家跟进",
                        f"#### 跟进已有任务\n\n{where}\n\n新消息已挂到任务「{notify.escape(task['title'], 80)}」。{resumed}")
        return task["id"], "attach"
    task = actions.add_task(store, {"title": decision["title"], "description": decision["description"],
                                    "priority": decision["priority"], "source_message_id": ids[0],
                                    "message_ids": ids[1:]}, actor="ai")
    dispatched = ""
    if task["project"] is None:
        proj = store.project(decision["suggested_project"]) if decision.get("suggested_project") else None
        if proj and decision["needs_code"]:
            name = notify.escape(proj["name"], 40)
            dispatched = (f"\n\n疑似属于项目「{name}」，需要改代码但未自动归类也未派 agent；"
                          f"确认后可在管家群回复「把任务 #{task['id']} 归到 {name} 并交给 agent」或到任务详情设置项目。")
        elif proj:
            dispatched = f"\n\n疑似属于项目「{notify.escape(proj['name'], 40)}」（未自动归类，可按需在任务详情调整）。"
        elif decision["needs_code"]:
            dispatched = "\n\n需要改代码，但该会话未唯一关联项目，暂未交给 agent；请先为任务指定项目。"
    elif decision["needs_code"] and not auto_agent:
        dispatched = "\n\n需要改代码，当前已关闭自动派发 agent；需要时可在任务详情手动交给 agent。"
    elif decision["needs_code"]:
        try:
            run = agents.start(store, config, task["id"], actor="ai")
            dispatched = f"\n\n已交给 agent，分支 `{run['branch']}`。"
            phase = "已收到，正在排查原因，有进展第一时间同步。"
            if _can_auto_reply(row):
                try:
                    actions.send(store, config, adapter_for or (lambda source: default_adapter_for(source, config)),
                                 row["conversation"], phase, row["remote_id"], True, handle=row["id"], actor="ai")
                    dispatched += "已向对方同步正在排查。"
                except Exception:  # noqa: BLE001 - 阶段反馈失败不影响任务和 agent。
                    store.save_reply_draft(row["id"], phase)
            else:
                store.save_reply_draft(row["id"], phase)
        except ValueError as error:
            dispatched = f"\n\n需要改代码，但没能交给 agent：{notify.escape(str(error), 200)}"
    notify.announce(store, "task", "deck · 管家建了任务",
                    f"#### 新任务\n\n{where}\n\n「{notify.escape(task['title'], 80)}」"
                    f"（{PRIORITIES[task['priority']]}）{dispatched}")
    return task["id"], "create"


def run_once(store: Store, config: Config, *, adapter_for=None) -> int:
    if not ai.ready(store) or not ai.settings(store)["butler_auto_triage"]:
        return 0
    count = 0
    for thread in pending(store, config)[:PER_ROUND]:
        row = thread.latest.message
        if not store.claim_butler_review(row["id"]):
            continue
        count += 1
        target = f"{row['source']}:{row['conversation_remote_id']}"
        try:
            candidates = _candidate_projects(store, row["conversation"])
            decision = decide(store, thread, _open_tasks(store, row["conversation"]), candidates,
                              config=config, adapter_for=adapter_for)
            task, action = apply(store, config, thread, decision, adapter_for=adapter_for)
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
        store.finish_butler_review(row["id"], action, task, reason=decision["reason"] or None)
        store.audit("ai", "butler.review", target, {"message": row["id"], "action": action,
                                                    "task": task, "reason": decision["reason"]}, "ok")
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
