"""对外返回的数据形状：网页、命令行、MCP 共用，改动即是改契约。"""
import json

from .. import ai, content, rules
from ..attention import Attention, Thread, attention, threads as group
from ..store import Store, digest


def project(row) -> dict:
    return {"key": row["key"], "name": row["name"], "repo": row["repo"], "background": row["background"],
            "agent_commands": row["agent_commands"]}


def conversation(ctx, row, paused: set[str]) -> dict:
    if row["mode"] == "off":
        state, error = "off", None
    elif row["source"] in paused:
        state, error = "paused", None
    else:
        state, listen_error = ctx.watcher.status(row["id"]) if ctx.watcher else ("poll", None)
        error = row["last_error"] or listen_error
    return {
        "id": row["id"], "projects": ctx.store.conversation_projects(row["id"]), "source": row["source"],
        "name": row["name"], "remote_id": row["remote_id"],
        "mode": row["mode"], "chat": row["chat"],
        "added_at": row["added_at"], "rules": rules.decode(row["rules"]),
        "watch": {"state": state, "last_sync_at": row["last_sync_at"], "error": error},
    }


def health_version(ctx) -> str:
    """监听状态：暂停、出错、实时/轮询切换时才变；每次同步的时间不算。"""
    rows = [(r["id"], r["last_error"], ctx.watcher.status(r["id"]) if ctx.watcher else None)
            for r in ctx.store.conversations()]
    return digest((sorted(ctx.store.paused_sources()), rows))


def overview(ctx) -> dict:
    # 需回复只算一次：各项一并返回，会话上也据此标记。
    groups = group(attention(ctx.store, ctx.config))
    # 项目关联的会话看各会话的 projects，不在项目里再给一份。
    return {"conversations": conversations(ctx, groups), "projects": [project(row) for row in ctx.store.projects()],
            "threads": threads(ctx.store, groups)}


def conversations(ctx, groups: list[Thread]) -> list[dict]:
    """全部会话及其未读、需回复和最后一条消息；每个会话只算一次。"""
    store = ctx.store
    last_messages = store.last_messages()
    unread = store.unread_counts()
    paused = store.paused_sources()
    # 会话上记需回复里最新一条的时间。
    awaiting = {t.latest.message["conversation"]: t.latest.message["sent_at"] for t in groups}
    result = []
    for row in store.conversations():
        id = row["id"]
        last = last_messages.get(id)
        count, more, first = unread.get(id, (0, False, None))
        result.append({
            **conversation(ctx, row, paused),
            "awaiting": id in awaiting,
            "unread_count": count,
            "unread_more": more,
            "unread_from": first,
            # 未读里有需回复的：只有这些未读值得提示。
            "unread_awaiting": awaiting.get(id, "") > (row["viewed_at"] or ""),
            "last_message": last and {
                "sender_name": last["sender_name"], "is_me": bool(last["is_me"]),
                "text": content.summary(row["source"], last["raw"], last["text"]),
                "sent_at": last["sent_at"]},
        })
    return result


def quote(store: Store, row) -> dict | None:
    """被回复的那条消息的摘要；本地没存（太早或已清理）时只给出「有回复」。"""
    if not row["reply_to"]:
        return None
    target = store.message_by_remote(row["conversation"], row["reply_to"])
    if not target:
        # 钉钉消息自带被引用消息的内容，本地没存也能显示。
        quoted = (json.loads(row["raw"] or "{}") or {}).get("quotedMessage") or {}
        if quoted.get("text") or quoted.get("sender"):
            return {"found": True, "id": None, "sender_name": quoted.get("sender") or "",
                    "is_me": False, "text": content.summary("dingtalk", quoted, quoted.get("text") or "")}
        return {"found": False}
    return {"found": True, "id": target["id"], "sender_name": target["sender_name"],
            "is_me": bool(target["is_me"]),
            "text": content.summary(target["source"], target["raw"], target["text"])}


def message(row, awaiting: bool, handled: bool = False, quote: dict | None = None) -> dict:
    raw = json.loads(row["raw"] or "{}")
    if content.is_retracted(row):
        return {**_message_head(row), "text": "", "attachments": [], "awaiting": False,
                "handled": handled, "quote": None, "retracted": True, "edited": False, "ai": False}
    text, attachments = content.parse(row["source"], raw, row["text"])
    return {
        **_message_head(row), "text": text, "attachments": [a.public() for a in attachments],
        "awaiting": awaiting, "handled": handled, "quote": quote, "retracted": False,
        "edited": bool(row["edited_at"] or raw.get("edited_at")),
        "ai": bool(row["ai_sent"]),
    }


def messages(store: Store, rows, items: dict[int, Attention] | None = None, *,
             include_handled_drafts: bool = False) -> list[dict]:
    """一组消息：带研判结果、处理状态、引用摘要和挂着的任务。"""
    handled = store.handled_ids([r["id"] for r in rows])
    drafts = store.reply_drafts([r["id"] for r in rows])
    result = []
    for row in rows:
        item = (items or {}).get(row["id"])
        shaped = message(row, item is not None, row["id"] in handled, quote(store, row))
        # 草稿只在会话允许 AI 读取时给出（默认仅限仍需回复的消息；单条查询可带上已有草稿供「回群说明进展」使用）。
        draft = drafts.get(row["id"]) if (item or include_handled_drafts) and ai.readable(row["conversation_mode"]) else None
        shaped["reply_draft"] = {k: draft[k] for k in ("status", "text", "error")} if draft else None
        result.append(shaped)
    return with_tasks(store, result)


def threads(store: Store, groups: list[Thread]) -> list[dict]:
    """需回复，每个会话一项；最近有新消息的在前。"""
    items = {item.message["id"]: item for group in groups for item in group.items}
    shaped = {m["id"]: m for m in messages(store, [item.message for item in items.values()], items)}
    result = [{
        "conversation_id": group.first.message["conversation"], "conversation_name": group.first.message["conversation_name"],
        "source": group.first.message["source"], "waiting_minutes": group.first.waiting_minutes, "overdue": group.overdue,
        "messages": [shaped[item.message["id"]] for item in group.items],
    } for group in groups]
    return sorted(result, key=lambda t: (t["messages"][-1]["sent_at"], t["messages"][-1]["id"]), reverse=True)


def with_tasks(store: Store, items: list[dict]) -> list[dict]:
    links = store.task_links([m["id"] for m in items])
    for item in items:
        item["tasks"] = [{"id": t["id"], "title": t["title"], "status": t["status"]}
                         for t in links.get(item["id"], [])]
    return items


def _message_head(row) -> dict:
    return {
        "id": row["id"], "conversation_id": row["conversation"], "conversation_name": row["conversation_name"],
        "source": row["source"], "sender_name": row["sender_name"], "is_me": bool(row["is_me"]),
        "sent_at": row["sent_at"], "reply_to": row["reply_to"], "remote_id": row["remote_id"],
    }
