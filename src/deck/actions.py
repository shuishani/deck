import json
import re
from collections.abc import Callable
from datetime import date
from sqlite3 import Row

from .adapters import MARKS_AI, SOURCES, Adapter
from .config import EDITABLE, Config, validate_settings
from . import attention, content, rules, uploads
from .labels import MODES, PRIORITIES, TASK_STATUSES
from .runner import ToolError
from .store import Store
from .sync import sync

AdapterFor = Callable[[str], Adapter]

_TASK_SOURCE = {"conversation_id": int, "conversation_name": str, "message_id": int,
                "sender_name": str, "text": str}


PROJECT_BACKGROUND_LIMIT = 8000
_UNSAFE_CMD = re.compile(r"[;&|<>`$]")


def _agent_commands(raw: str | None) -> str:
    lines = [line.strip() for line in (raw or "").splitlines() if line.strip()]
    if len(lines) > 20:
        raise ValueError("预授权命令不能超过 20 条")
    for line in lines:
        if len(line) > 200 or _UNSAFE_CMD.search(line):
            raise ValueError("每条预授权命令须不超过 200 字，且不能包含管道、重定向或命令连接符")
    return "\n".join(dict.fromkeys(lines))


def add_project(store: Store, key: str, name: str, repo: str | None) -> None:
    if not key.strip() or not name.strip():
        raise ValueError("项目简称和名称不能为空")
    store.add_project(key.strip(), name.strip(), repo or None)
    store.audit("me", "project.add", key, {"name": name, "repo": repo}, "ok")


def update_project(store: Store, key: str, data: dict) -> Row:
    if not store.project(key):
        raise LookupError("项目不存在")
    if set(data) - {"name", "repo", "background", "agent_commands"}:
        raise ValueError("只允许修改项目名称、仓库、背景和预授权命令，项目简称保持不变")
    fields = {}
    for field in data:
        value = data[field]
        if value is not None and not isinstance(value, str):
            raise ValueError("项目名称、仓库、背景和预授权命令须为文本")
        value = value.strip() if value else None
        if field == "name" and (not value or len(value) > 200):
            raise ValueError("项目名称不能为空且不能超过 200 字")
        if field == "background":
            value = value or ""
            if len(value) > PROJECT_BACKGROUND_LIMIT:
                raise ValueError(f"项目背景不能超过 {PROJECT_BACKGROUND_LIMIT} 字")
        if field == "agent_commands":
            value = _agent_commands(value)
        fields[field] = value
    store.update_project(key, fields)
    store.audit("me", "project.update", key,
                {k: f"{len(v)} 字" if k == "background" else v for k, v in fields.items()}, "ok")
    return store.project(key)


def remove_project(store: Store, key: str) -> None:
    """删除项目并自动解除会话与任务关联，保留消息和任务数据。"""
    result = store.remove_project(key)
    if result is None:
        raise LookupError("项目不存在")
    unlinked, detached = result
    store.audit("me", "project.remove", key, {"unlinked_conversations": unlinked, "detached_tasks": detached}, "ok")


def _project_keys(store: Store, value) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(key, str) for key in value):
        raise ValueError("项目须为项目简称列表")
    keys = list(dict.fromkeys(value))
    missing = [key for key in keys if not store.project(key)]
    if missing:
        raise ValueError(f"项目 {'、'.join(missing)} 不存在")
    return keys


def _rows(lookup, value, noun: str) -> list[Row]:
    """编号列表去重后取出对应的行；有一个不存在就整体拒绝。"""
    if not isinstance(value, list) or any(type(id) is not int for id in value):
        raise ValueError(f"{noun}须为本地编号列表")
    ids = list(dict.fromkeys(value))
    rows = [lookup(id) for id in ids]
    if missing := [id for id, row in zip(ids, rows) if not row]:
        raise ValueError(f"{noun} {'、'.join(map(str, missing))} 不存在")
    return rows


def _conversation_ids(store: Store, value) -> list[int]:
    return [row["id"] for row in _rows(store.conversation, value, "会话")]


def set_project_conversations(store: Store, project: str, ids) -> list[Row]:
    """原子替换项目关联的会话，保留这些会话与其他项目的关联；返回本次涉及（新增、移除、保留）的会话。"""
    with store.transaction():
        if not store.project(project):
            raise LookupError("项目不存在")
        before = {row["id"] for row in store.conversations(project)}
        after = set(_conversation_ids(store, ids))
        added, removed = sorted(after - before), sorted(before - after)
        store.relink([(project, id) for id in added], [(project, id) for id in removed])
        if added or removed:
            store.audit("me", "project.conversations", project, {"added": added, "removed": removed}, "ok")
        return [store.conversation(id) for id in sorted(before | set(added))]


def _selected(store: Store, ids) -> list[int]:
    ids = _conversation_ids(store, ids)
    if not ids:
        raise ValueError("请至少选择一个会话")
    return ids


def remove_conversations(store: Store, ids) -> list[Row]:
    """移除会话并删除本地消息，全部成功或全部不删；之后平台上再有新消息会重新加入。"""
    rows = [store.conversation(id) for id in _selected(store, ids)]
    with store.transaction():
        for row in rows:
            store.remove_conversation(row["id"])
            store.audit("me", "conversation.remove", f"{row['source']}:{row['remote_id']}", {"name": row["name"]}, "ok")
    store.clean_media()
    return rows


def conversation_changes(store: Store, data) -> dict:
    """校验会话设置的修改，只含给出的项：mode 档位、rules 需回复范围、link / unlink 加上或去掉的关联项目。"""
    if not isinstance(data, dict) or set(data) - {"mode", "rules", "link", "unlink"}:
        raise ValueError("只能修改会话的 mode、rules、link 和 unlink")
    if not data:
        raise ValueError("请至少修改一项")
    changes = {}
    if "mode" in data:
        if data["mode"] not in MODES:
            raise ValueError("会话档位须为 off（停止监听）、listen（仅监听）、ai（AI 可读）或 draft（AI 回复）")
        changes["mode"] = data["mode"]
    if "rules" in data:
        changes["rules"] = rules.validate(data["rules"])
    for key in ("link", "unlink"):
        if key in data:
            changes[key] = _project_keys(store, data[key])
    if set(changes.get("link", ())) & set(changes.get("unlink", ())):
        raise ValueError("同一个项目不能既加上又去掉")
    return changes


def update_conversations(store: Store, ids, data: dict) -> list[Row]:
    """一个或多个会话一次保存，只改传入的项，全部成功或全部不改。去掉关联不删消息、不停止监听，已有任务归属不变。"""
    changes = conversation_changes(store, data)
    rule = changes.get("rules")
    link, unlink = set(changes.get("link", ())), set(changes.get("unlink", ()))
    ids = _selected(store, ids)
    with store.transaction():
        for id in ids:
            row = store.conversation(id)
            target = f"{row['source']}:{row['remote_id']}"
            if "mode" in changes and changes["mode"] != row["mode"]:
                store.set_mode(id, changes["mode"])
                store.audit("me", "conversation.mode", target, {"name": row["name"], "mode": changes["mode"]}, "ok")
            if rule is not None and rule != rules.decode(row["rules"]):
                store.set_rules(id, rule)
                store.audit("me", "conversation.rules", target, {"name": row["name"], **rule}, "ok")
            if link or unlink:
                linked = set(store.conversation_projects(id))
                added, removed = sorted(link - linked), sorted(unlink & linked)
                store.relink([(key, id) for key in added], [(key, id) for key in removed])
                if added or removed:
                    store.audit("me", "conversation.projects", target,
                                {"name": row["name"], "added": added, "removed": removed}, "ok")
    return [store.conversation(id) for id in ids]


def configure(store: Store, data: dict) -> dict:
    """reset 里的字段去掉覆盖值，回到 config.toml 的默认值。"""
    data = dict(data)
    reset = data.pop("reset", None) or []
    if not isinstance(reset, list) or set(reset) - set(EDITABLE):
        raise ValueError(f"只能恢复这些设置的默认值：{', '.join(EDITABLE)}")
    values = validate_settings(data)
    merged = store.update_settings(values, reset)
    store.audit("me", "config.update", "settings",
                {"fields": sorted(values), **({"reset": sorted(reset)} if reset else {})}, "ok")
    return merged


def set_source_paused(store: Store, source: str, paused: bool) -> None:
    if source not in SOURCES:
        raise ValueError(f"未知的平台：{source}")
    store.set_source_paused(source, paused)
    store.audit("me", "source.pause" if paused else "source.resume", source, {}, "ok")


# --- 任务 ---


def matches_requester(store: Store, task_row, requester: str) -> bool:
    """按提出人过滤任务：先精确匹配平台 sender_id，再按姓名包含匹配（覆盖主来源和关联消息）。"""
    needle = requester.strip()
    if not needle:
        return True
    lowered = needle.casefold()
    source = json.loads(task_row["source"]) if task_row["source"] else None
    if source:
        if source.get("sender_id") == needle or lowered in str(source.get("sender_name") or "").casefold():
            return True
    for message_id in store.task_message_ids(task_row["id"]):
        row = store.message(message_id)
        if row and (row["sender_id"] == needle or lowered in (row["sender_name"] or "").casefold()):
            return True
    return False


def task_dict(row: Row) -> dict:
    return {**dict(row), "source": json.loads(row["source"]) if row["source"] else None}


def task_fields(store: Store, data: dict) -> dict:
    """只取认识的字段，逐个检查；没给的字段不出现在结果里。"""
    fields = {}
    if "title" in data:
        title = str(data["title"] or "").strip()
        if not title:
            raise ValueError("任务标题不能为空")
        if len(title) > 200:
            raise ValueError("任务标题不能超过 200 字")
        fields["title"] = title
    if "description" in data:
        fields["description"] = str(data["description"] or "").strip()
    if "resolution" in data:
        if not isinstance(data["resolution"], str) or len(data["resolution"]) > 8000:
            raise ValueError("处理记录须为不超过 8000 字的文本")
        fields["resolution"] = data["resolution"].strip()
    if "project" in data:
        project = str(data["project"] or "").strip() or None
        if project and not store.project(project):
            raise ValueError(f"项目 {project} 不存在")
        fields["project"] = project
    if "status" in data:
        if data["status"] not in TASK_STATUSES:
            raise ValueError(f"状态须为 {' / '.join(TASK_STATUSES)} 之一")
        fields["status"] = data["status"]
    if "priority" in data:
        if data["priority"] not in PRIORITIES:
            raise ValueError(f"优先级须为 {' / '.join(PRIORITIES)} 之一")
        fields["priority"] = data["priority"]
    if "due" in data:
        due = str(data["due"] or "").strip() or None
        if due:
            try:
                due = date.fromisoformat(due).isoformat()
            except ValueError as error:
                raise ValueError("截止日期格式应为 YYYY-MM-DD") from error
        fields["due"] = due
    if "source" in data:
        source = data["source"]
        if source is not None:
            if not isinstance(source, dict):
                raise ValueError("任务来源格式无效")
            try:
                source = {k: kind(source[k]) for k, kind in _TASK_SOURCE.items()}
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError("任务来源缺少字段或格式无效") from error
        fields["source"] = json.dumps(source, ensure_ascii=False) if source else None
    if "source_message_id" in data:
        if data.get("source") is not None:
            raise ValueError("source 和 source_message_id 不能同时设置")
        id = data["source_message_id"]
        if type(id) is not int or id <= 0:
            raise ValueError("来源消息编号须为正整数")
        message = store.message(id)
        if not message:
            raise ValueError(f"来源消息 {id} 不在本地")
        fields["source"] = json.dumps({
            "conversation_id": message["conversation"], "conversation_name": message["conversation_name"],
            "message_id": id, "sender_name": message["sender_name"], "text": message["text"],
        }, ensure_ascii=False)
    return fields


def default_project(store: Store, conversation: int, preferred: str | None = None) -> str | None:
    """会话里转任务时的项目：明确给出且已关联的优先，否则唯一关联，否则留空由用户选；不猜。"""
    linked = store.conversation_projects(conversation)
    if preferred in linked:
        return preferred
    return linked[0] if len(linked) == 1 else None


def add_task(store: Store, data: dict, actor: str = "me") -> dict:
    fields = {"description": "", "project": None, "status": "todo", "priority": "medium",
              "due": None, "source": None, **task_fields(store, data)}
    if "title" not in fields:
        raise ValueError("任务标题不能为空")
    extra = _message_ids(store, data.get("message_ids") or [])
    if "project" not in data and "source_message_id" in data:
        fields["project"] = default_project(store, store.message(data["source_message_id"])["conversation"])
    id = store.add_task({**fields, "created_by": actor}, message_ids=extra)
    store.audit(actor, "task.add", f"task:{id}",
                {"title": fields["title"], "project": fields["project"],
                 **({"messages": len(extra)} if extra else {})}, "ok")
    return task_dict(store.task(id))


def _message_ids(store: Store, values) -> list[int]:
    if not isinstance(values, list) or len(values) > 100:
        raise ValueError("消息列表格式无效（最多 100 条）")
    try:
        ids = list(dict.fromkeys(int(v) for v in values))
    except (TypeError, ValueError) as error:
        raise ValueError("消息编号无效") from error
    missing = [i for i in ids if not store.message(i)]
    if missing:
        raise ValueError(f"消息 {', '.join(map(str, missing))} 不在本地")
    return ids


def update_task(store: Store, id: int, data: dict, actor: str = "me") -> dict:
    before = store.task(id)
    if not before:
        raise ValueError(f"任务 {id} 不存在")
    fields = task_fields(store, data)
    changed = {k: v for k, v in fields.items() if before[k] != v}
    if changed:
        store.update_task(id, changed, actor=actor)
        detail = {"title": before["title"],
                  **{k: v for k, v in changed.items() if k not in ("description", "source", "resolution")}}
        store.audit(actor, "task.update", f"task:{id}", detail, "ok")
    return task_dict(store.task(id))


def link_task_message(store: Store, id: int, message: int | list[int], actor: str = "me") -> dict:
    task = store.task(id)
    if not task:
        raise ValueError(f"任务 {id} 不存在")
    ids = _message_ids(store, message if isinstance(message, list) else [message])
    added = [i for i in ids if store.link_task_message(id, i, actor)]
    if added:
        store.audit(actor, "task.link", f"task:{id}", {"title": task["title"], "messages": added}, "ok")
    return task_dict(store.task(id))


def unlink_task_message(store: Store, id: int, message: int, actor: str = "me") -> dict:
    task = store.task(id)
    if not task:
        raise ValueError(f"任务 {id} 不存在")
    source = json.loads(task["source"]) if task["source"] else None
    if source and source["message_id"] == message:
        raise ValueError("这是任务的来源消息，不能移出")
    if not store.unlink_task_message(id, message):
        raise ValueError(f"消息 {message} 不在任务 {id} 中")
    store.audit(actor, "task.unlink", f"task:{id}", {"title": task["title"], "message": message}, "ok")
    return task_dict(store.task(id))


def remove_task(store: Store, id: int, actor: str = "me") -> dict:
    row = store.task(id)
    if not row or not store.remove_task(id):
        raise ValueError(f"任务 {id} 不存在")
    store.audit(actor, "task.remove", f"task:{id}", {"title": row["title"]}, "ok")
    return task_dict(row)


# --- 发消息 ---


def plan_send(store: Store, config: Config, conversation: int, text: str,
              reply_to: str | None, ai: bool, attachments: list[dict] | None = None) -> tuple[Row, dict]:
    row = store.conversation(conversation)
    if not row:
        raise LookupError("会话不存在")
    if not text.strip() and not attachments:
        raise ValueError("消息内容不能为空")
    final = f"{config.ai_prefix}{text}" if text and ai and row["source"] not in MARKS_AI else text
    notice = None
    if attachments:
        caps = uploads.capabilities(row["source"])
        if reply_to and not caps["reply_attachments"]:
            raise ValueError("该平台不支持带附件的引用回复，请取消引用后发送")
        if row["source"] == "dingtalk" and text and attachments[0]["kind"] == "file":
            notice = "钉钉将先发送文字、再发送文件，共两条消息；部分失败时请核实，不会自动重发。"
    if reply_to and row["source"] == "channel":
        # channel 的回复挂在话题根消息下；回复话题里的某条，就回到它所在的话题。
        target = store.message_by_remote(row["id"], reply_to)
        if target and target["reply_to"]:
            reply_to = target["reply_to"]
    plan = {"conversation": row["name"], "source": row["source"], "text": final, "reply_to": reply_to, "notice": notice}
    if attachments:
        plan["attachments"] = uploads.public(attachments)
    return row, plan


def send(store: Store, config: Config, adapter_for: AdapterFor, conversation: int, text: str,
         reply_to: str | None, ai: bool, handle: int | None = None,
         attachments: list[dict] | None = None, *, actor: str = "me") -> dict:
    """真的发出去：记审计，把回复的那条（连同同一项需回复里更早的）标为已处理，再回读一次让它进时间线。"""
    row, plan = plan_send(store, config, conversation, text, reply_to, ai, attachments)
    target = f"{row['source']}:{row['remote_id']}"
    plan = {**plan, "ai": True} if ai else plan
    # 必须在发送前取：钉钉实时监听可能在发送命令返回前就把这条同步进库了。
    latest = store.latest_message_id(row["id"])
    try:
        adapter = adapter_for(row["source"])
        if attachments:
            uploads.send(adapter, row["remote_id"], plan["text"], plan["reply_to"], ai, attachments)
        else:
            adapter.send(row["remote_id"], plan["text"], plan["reply_to"], ai=ai)
    except Exception as error:
        detail = str(error) if isinstance(error, (ToolError, ValueError)) else type(error).__name__
        store.audit(actor, "message.send", target, plan, f"error: {detail}")
        raise
    store.audit(actor, "message.send", target, plan, "ok")
    if handle is not None:
        for id in _replied(store, config, handle):
            store.set_handled(id, True)
    results = sync(store, adapter_for, conversation=row["id"])
    # 带附件时平台可能拆成多条（钉钉文字和文件分开发），文字也可能被改写成 Markdown，不能只按文字匹配。
    match = None if attachments else plan["text"]
    readback = store.sent_message(row["id"], after=latest, text=match)
    sync_error = next((r.error for r in results if r.error), None)
    if not readback and not sync_error:
        sync_error = "平台已接受消息，尚未回读到本地，请勿重复发送"
    return {"status": "sent", "sent": True, "message_id": readback["id"] if readback else None,
            "sync_error": sync_error}


def _own_message(store: Store, id: int) -> Row:
    row = store.message(id)
    if not row:
        raise ValueError(f"消息 {id} 不存在")
    if not row["is_me"]:
        raise ValueError("只能编辑或撤回自己发的消息")
    if content.is_retracted(row):
        raise ValueError("这条消息已撤回")
    return row


def _replied(store: Store, config: Config, handle: int) -> list[int]:
    """回复了一项需回复里的一条：同一会话里在它之前、还等着我回的也算处理了（对方连发几条只回一次）。"""
    target = store.message(handle)
    earlier = [item.message["id"] for item in attention.attention(store, config, conversation=target["conversation"])
               if (item.message["sent_at"], item.message["id"]) <= (target["sent_at"], target["id"])]
    return list(dict.fromkeys([*earlier, handle]))


def _own_plan(row: Row, text: str, notice: str) -> dict:
    return {"conversation": row["conversation_name"], "source": row["source"], "text": text,
            "reply_to": None, "notice": notice}


def plan_edit(store: Store, id: int, text: str) -> tuple[Row, dict]:
    row = _own_message(store, id)
    if not text.strip():
        raise ValueError("消息内容不能为空")
    return row, _own_plan(row, text, "将修改已发送的消息，群内成员会看到「已编辑」")


def edit_message(store: Store, adapter_for: AdapterFor, id: int, text: str) -> None:
    row, plan = plan_edit(store, id, text)
    target = f"{row['source']}:{row['remote_id']}"
    adapter = adapter_for(row["source"])
    conversation = store.conversation(row["conversation"])["remote_id"]
    raw = json.loads(row["raw"] or "{}")
    try:
        adapter.edit(conversation, raw, text)
    except ToolError as error:
        store.audit("me", "message.edit", target, {"conversation": row["conversation_name"], "text": text}, f"error: {error}")
        raise
    store.audit("me", "message.edit", target, {"conversation": row["conversation_name"], "before": row["text"], "text": text}, "ok")
    store.mark_edited(id)
    fresh = adapter.refetch(conversation, raw)
    store.update_message(id, fresh.text if fresh else text, fresh.raw if fresh else raw)


def plan_retract(store: Store, id: int) -> tuple[Row, dict]:
    row = _own_message(store, id)
    return row, _own_plan(row, row["text"], "撤回后群内所有人都将看不到这条消息")


def retract_message(store: Store, adapter_for: AdapterFor, id: int) -> None:
    row, _ = plan_retract(store, id)
    target = f"{row['source']}:{row['remote_id']}"
    conversation = store.conversation(row["conversation"])["remote_id"]
    try:
        adapter_for(row["source"]).retract(conversation, json.loads(row["raw"] or "{}"))
    except ToolError as error:
        store.audit("me", "message.retract", target, {"conversation": row["conversation_name"], "text": row["text"]}, f"error: {error}")
        raise
    store.audit("me", "message.retract", target, {"conversation": row["conversation_name"], "text": row["text"]}, "ok")
    store.mark_retracted(id)


def set_handled(store: Store, ids, handled: bool) -> None:
    """一条或一组消息（如一个会话的全部需回复）标记已处理或撤销，全部成功或全部不改。"""
    rows = _rows(store.message, ids, "消息")
    if not rows:
        raise ValueError("请给出要处理的消息编号")
    with store.transaction():
        for row in rows:
            store.set_handled(row["id"], handled)
            store.audit("me", "message.handle" if handled else "message.unhandle",
                        f"{row['source']}:{row['remote_id']}",
                        {"conversation": row["conversation_name"], "sender": row["sender_name"]}, "ok")
