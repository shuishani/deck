"""版本号、配置、操作日志与 AI。"""
from .. import actions, ai, assistant, logview
from ..store import AssistantTurnConflict, digest
from .. import config as config_module
from ..adapters import MARKS_AI, SOURCES
from . import ApiError, bool_arg, int_arg, op, required_int, shapes


@op("version", "GET", r"/api/version", "read",
    "各类数据的版本：内容变了才变；parts.health 是监听状态。用来判断要不要重新拉取")
def version(ctx, args):
    parts = ctx.store.versions()
    return {"version": digest(parts), "parts": {**parts, "health": shapes.health_version(ctx)},
            "audit": ctx.store.audit_head()}


def _editable(config) -> dict:
    return {k: getattr(config, k) for k in config_module.EDITABLE}


@op("config.get", "GET", r"/api/config", "read", "可调整的设置、config.toml 中的默认值、改过哪些，以及 AI 是否可用")
def get_config(ctx, args):
    return {**_editable(ctx.config),
            "defaults": config_module.file_defaults(ctx.config.home),
            "overridden": sorted(ctx.store.setting("runtime_config")),
            "marks_ai": sorted(MARKS_AI), "sources": list(SOURCES), "ai_ready": ai.ready(ctx.store)}


@op("config.update", "POST", r"/api/config", "write", "修改设置；reset 列出要恢复默认的项")
def update_config(ctx, args):
    merged = actions.configure(ctx.store, args)
    ctx.config = config_module.current(ctx.config, merged)
    ctx.wake_watcher()
    return {"config": _editable(ctx.config)}


@op("log.query", "GET", r"/api/log", "read", "操作日志：可按类别、失败、执行者、关键词、时间筛选",
    params={"category": "string 类别 id（返回的 categories 里有）", "failed": "boolean 只看失败的",
            "actor": "string 执行者：me 或 ai", "q": "string 关键词", "since": "string 起始时间（ISO 格式）",
            "before": "integer 日志 id，取比它更早的", "limit": "integer 条数，默认 50",
            "noise": "boolean 包含已读、同步等日常记录，默认 true"})
def query_log(ctx, args):
    rows, more = logview.query(
        ctx.store, category=args.get("category") or None, failed=bool_arg(args, "failed"),
        actor=args.get("actor") or None, search=str(args.get("q", "")), since=args.get("since") or None,
        before=int_arg(args, "before"), limit=int_arg(args, "limit", 50), noise=bool_arg(args, "noise", True))
    describe = logview.Describer(ctx.store)
    return {"entries": [describe(r) for r in rows], "has_more": more,
            "categories": [{"id": k, "label": v[0]} for k, v in logview.CATEGORIES.items()]}


@op("ai.settings", "GET", r"/api/ai/settings", "read", "AI 功能开关、模型与用量")
def ai_settings(ctx, args):
    return {"settings": ai.settings(ctx.store)}


@op("ai.configure", "POST", r"/api/ai/settings", "write", "修改 AI 设置", web_only=True)
def ai_configure(ctx, args):
    return {"settings": ai.configure(ctx.store, args)}


@op("assistant.read", "GET", r"/api/assistant", "read", "查看管家对话（只有一个），不调用模型")
def assistant_read(ctx, args):
    return assistant.read(ctx.store)


@op("assistant.discuss", "POST", r"/api/assistant", "write",
    "向管家提问：管家按需查询消息、需回复和任务；要修改或发送时只生成待确认操作，不直接执行",
    params={"question": "string 本轮问题，最多4000字（附带图片时可留空）", "request_id*": "string 本次请求唯一编号",
            "after": "integer 最后一轮 id，首次为空", "restart": "boolean 明确开始新一轮，不删除旧记录",
            "images": "string[] 可选：最多 4 张图片（data:image/...;base64,...）"})
def assistant_discuss(ctx, args):
    try:
        return assistant.discuss(ctx.store, ctx.config, args.get("question", ""), args.get("request_id", ""),
                                 args.get("after"), restart=bool_arg(args, "restart"), images=args.get("images"))
    except AssistantTurnConflict as error:
        raise ApiError(409, str(error)) from None


@op("assistant.act", "POST", r"/api/assistant/actions", "write",
    "确认或取消管家最新一轮里的一个待确认操作（只能由用户在网页上点）", web_only=True,
    params={"turn*": "integer 轮次 id", "index*": "integer 操作序号，从 0 开始", "confirm*": "boolean true 执行，false 取消"})
def assistant_act(ctx, args):
    return assistant.act(ctx.store, ctx.config, ctx.adapter_for, ctx.owner, args.get("turn"), args.get("index"),
                         args.get("confirm"))


@op("ai.draft", "POST", r"/api/ai/draft", "write", "让 AI 起草对某条消息的回复（只起草，不发送）", web_only=True)
def ai_draft(ctx, args):
    return ai.draft(ctx.store, ctx.config, required_int(args, "message_id"), args.get("instruction") or "")
