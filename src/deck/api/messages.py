"""消息：概览、时间线、待处理、单条消息的处理/编辑/撤回、媒体、搜索、发送、附件。"""
from datetime import datetime
from pathlib import Path

from .. import actions, media, search, sending, uploads
from ..adapters import SOURCES
from ..attention import attention, threads
from . import PROJECT, bool_arg, int_arg, not_found, only, op, required_int, shapes


@op("overview", "GET", r"/api/overview", "read", "全部会话（conversations，有新消息的会话自动加入，projects 为关联的项目）及项目列表（projects）的概况：未读条数（平台上没读、deck 里也没看过；unread_more 表示平台上还有更早的未读没拉到本地，unread_from 为本地第一条未读的消息编号）、未读里是否有需回复的、是否需回复、最新一条、监听状态；threads 是需回复各项，同 messages.attention")
def overview(ctx, args):
    return shapes.overview(ctx)


@op("messages.search", "GET", r"/api/search", "read", "全文搜索消息，按时间倒序分页",
    params={"q*": "string 关键词", "project": PROJECT, "conversation": "integer 会话本地编号",
            "cursor": "string 上一页返回的 next_cursor", "limit": "integer 条数，默认 30"})
def search_messages(ctx, args):
    return search.messages(ctx.store, ctx.config, str(args.get("q", "")), args.get("project") or None,
                           int_arg(args, "conversation"), args.get("cursor"), int_arg(args, "limit", 30))


@op("messages.timeline", "GET", r"/api/timeline", "read",
    "消息时间线：可按项目或会话筛选；before 向前翻页，around 定位到某条消息附近。需回复标记与全局待处理一致",
    params={"project": PROJECT, "conversation": "integer 会话本地编号", "mine": "boolean 只看我发的",
            "limit": "integer 条数，默认 50，最多 200", "before": "integer 消息 id，取比它更早的",
            "around": "integer 消息 id，取它附近的"})
def timeline(ctx, args):
    store = ctx.store
    project = args.get("project") or None
    conversation = int_arg(args, "conversation")
    mine = bool_arg(args, "mine")
    limit = max(1, min(int_arg(args, "limit", 50), 200))
    # 需回复是消息本身的状态：按项目查看时，共享会话的消息也照常带标记；只看一个会话时只算这个会话。
    items = {a.message["id"]: a for a in attention(store, ctx.config, conversation=conversation)}
    if args.get("around"):
        rows = search.around(store, int_arg(args, "around", 0), conversation=conversation, project=project,
                             limit=limit, mine=mine)
        return {"messages": shapes.messages(store, rows, items),
                "has_more": bool(rows and store.timeline(project=project, conversation=conversation,
                                                         before=rows[0]["id"], limit=1))}
    rows = store.timeline(project=project, conversation=conversation, mine=mine, limit=limit + 1,
                          before=int_arg(args, "before"))
    has_more = len(rows) > limit
    rows = rows[1:] if has_more else rows
    return {"messages": shapes.messages(store, rows, items), "has_more": has_more}


@op("messages.attention", "GET", r"/api/attention", "read",
    "需回复，每个会话一项（按会话的回复范围算）：含全部消息（从旧到新）、等待时长（按最早一条）和是否超时；最近有新消息的在前",
    params={"project": PROJECT})
def attention_list(ctx, args):
    return {"threads": shapes.threads(ctx.store, threads(attention(ctx.store, ctx.config, args.get("project") or None)))}


@op("messages.get", "GET", r"/api/messages/(?P<id>\d+)", "read", "单条消息", params={"id*": "integer 消息 id"})
def get_message(ctx, args):
    from .. import ai
    row = ctx.store.message(int(args["id"]))
    if not row:
        raise not_found("原消息已不在本地（可能已过保留期限）")
    items = {a.message["id"]: a for a in attention(ctx.store, ctx.config, message=row["id"])}
    shaped = shapes.messages(ctx.store, [row], items)[0]
    if not shaped["reply_draft"] and ai.readable(row["conversation_mode"]):
        draft = ctx.store.reply_drafts([row["id"]]).get(row["id"])
        if draft:
            shaped["reply_draft"] = {k: draft[k] for k in ("status", "text", "error")}
    return {"message": shaped}


@op("messages.viewed", "POST", r"/api/messages/(?P<id>\d+)/viewed", "write",
    "在 deck 里看到这条为止：本会话到这条的消息不再算未读；不改平台已读，不影响需回复", web_only=True)
def view_messages(ctx, args):
    row = ctx.store.message(int(args["id"]))
    if not row:
        raise not_found("原消息已不在本地（可能已过保留期限）")
    ctx.store.set_viewed(row["conversation"], datetime.fromisoformat(row["sent_at"]))
    return {"ok": True}


@op("messages.handled", "POST", r"/api/messages/handled", "write",
    "一条或一组消息（如 messages.attention 里一项的全部消息）标记已处理或取消，全部成功或全部不改",
    params={"ids*": "integer[] 消息 id", "handled": "boolean 默认 true；false 取消已处理"})
def set_handled(ctx, args):
    only(args, "ids", "handled")
    actions.set_handled(ctx.store, args.get("ids"), bool(args.get("handled", True)))
    return {"ok": True}


@op("messages.edit", "POST", r"/api/messages/(?P<id>\d+)/edit", "send",
    "编辑自己发的消息：不带 confirm 只返回预览，带 confirm 才改到平台上",
    params={"id*": "integer 消息 id（只能是自己发的）", "text*": "string 修改后的全文"})
def edit_message(ctx, args):
    id, text = int(args["id"]), str(args.get("text", "")).strip()
    if not args.get("confirm"):
        return {"preview": actions.plan_edit(ctx.store, id, text)[1]}
    actions.edit_message(ctx.store, ctx.adapter_for, id, text)
    return {"ok": True}


@op("messages.retract", "POST", r"/api/messages/(?P<id>\d+)/retract", "send",
    "撤回自己发的消息：不带 confirm 只返回预览，带 confirm 才撤回", params={"id*": "integer 消息 id（只能是自己发的）"})
def retract_message(ctx, args):
    if not args.get("confirm"):
        return {"preview": actions.plan_retract(ctx.store, int(args["id"]))[1]}
    actions.retract_message(ctx.store, ctx.adapter_for, int(args["id"]))
    return {"ok": True}


@op("messages.media", "GET", r"/api/media/(?P<id>\d+)/(?P<index>\d+)", "read", "消息里的图片、语音、文件",
    web_only=True)
def get_media(ctx, args):
    return media.get(ctx.store, ctx.adapter_for, int(args["id"]), int(args["index"]))


@op("messages.send", "POST", r"/api/send", "send",
    "发消息：先不带 confirm 拿到预览和 operation_id，再带 confirm 与 operation_id 确认发送",
    params={"conversation*": "integer 会话本地编号", "text*": "string 消息正文",
            "reply_to": "string 引用回复：被回复消息的 remote_id", "ai": "boolean 以 AI 身份发送（加前缀），默认 false",
            "handle": "integer 发送后标为已处理的消息 id（须在同一会话）"})
def send(ctx, args):
    if args.get("confirm"):
        id = args.get("operation_id")
        if not isinstance(id, str) or not id:
            raise ValueError("确认发送须提供预览返回的 operation_id")
        return sending.confirm(ctx.store, ctx.config, ctx.adapter_for, ctx.owner, id, args)
    payload = {"conversation": required_int(args, "conversation"), "text": str(args.get("text", "")),
               "reply_to": args.get("reply_to") or None, "ai": bool(args.get("ai")),
               "handle": int_arg(args, "handle"), "attachments": args.get("attachments", [])}
    return {"preview": sending.preview(ctx.store, ctx.config, ctx.owner, payload)}


@op("uploads.capabilities", "GET", r"/api/capabilities", "read", "各平台支持发送的附件类型")
def capabilities(ctx, args):
    return {"sources": {source: uploads.capabilities(source) for source in SOURCES}}


@op("uploads.create", "POST", r"/api/uploads", "write", "上传附件（请求体是文件原始内容）",
    web_only=True, raw_body=True)
def create_upload(ctx, args):
    conversation = int_arg(args, "conversation")
    if conversation is None or not ctx.store.conversation(conversation):
        raise LookupError("会话不存在")
    data = ctx.http.read_upload(uploads.MAX_BYTES)
    return {"attachment": uploads.create(ctx.store, ctx.config, ctx.owner, conversation, str(args.get("name", "")), data)}


@op("uploads.get", "GET", r"/api/uploads/(?P<id>[a-zA-Z0-9-]+)", "read", "预览自己上传的附件", web_only=True)
def get_upload(ctx, args):
    item = uploads.get(ctx.store, ctx.owner, args["id"])
    if not item:
        raise LookupError("附件不存在")
    return media.Media(Path(item["path"]), item["mime"], item["name"], item["kind"] == "image")

