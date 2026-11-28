"""项目、会话（群聊和单聊）、平台（暂停/健康状态）与手动同步。"""
from http import HTTPStatus
from urllib.parse import unquote

from .. import actions, reports
from ..adapters import SOURCES
from ..sync import sync
from . import PROJECT, ApiError, only, op, shapes


@op("projects.list", "GET", r"/api/projects", "read", "项目列表")
def list_projects(ctx, args):
    return {"projects": [shapes.project(r) for r in ctx.store.projects()]}


@op("projects.create", "POST", r"/api/projects", "write", "新建项目：key、name，可选 repo")
def create_project(ctx, args):
    key = str(args.get("key", ""))
    actions.add_project(ctx.store, key, str(args.get("name", "")), args.get("repo"))
    return {"key": key}


@op("projects.update", "POST", r"/api/projects/(?P<project_key>[^/]+)", "write", "修改项目名称、仓库、背景或 agent 预授权命令（key 不能改）；background 最多 8000 字，agent_commands 每行一条命令前缀")
def update_project(ctx, args):
    body = {k: v for k, v in args.items() if k != "project_key"}
    return {"project": shapes.project(actions.update_project(ctx.store, unquote(args["project_key"]), body))}


@op("projects.remove", "DELETE", r"/api/projects/(?P<project_key>[^/]+)", "write",
    "删除空项目：项目下还有会话或任务时拒绝，不连带删除任何数据", params={"project_key*": PROJECT})
def remove_project(ctx, args):
    actions.remove_project(ctx.store, unquote(args["project_key"]))
    return {"ok": True}


@op("projects.weekly", "GET", r"/api/projects/weekly", "read",
    "每周项目汇总：最近 days 天已完成/新建/待审阅/逾期任务和 agent 运行统计",
    params={"project": PROJECT, "days": "integer 天数，默认 7"})
def project_weekly(ctx, args):
    return reports.weekly_summary(ctx.store, args.get("project") or None, days=int(args.get("days") or 7))


@op("projects.release_notes", "GET", r"/api/projects/(?P<project_key>[^/]+)/release-notes", "read",
    "发版更新说明素材：项目仓库最近提交、已完成任务与关联会话",
    params={"project_key*": PROJECT, "since": "string 起始时间（ISO 或 YYYY-MM-DD）", "days": "integer 未给 since 时的天数，默认 7"})
def project_release_notes(ctx, args):
    return reports.release_notes(ctx.store, unquote(args["project_key"]), since=str(args.get("since") or ""),
                                 days=int(args.get("days") or 7))


@op("conversations.list", "GET", r"/api/conversations", "read",
    "会话（群聊和单聊；平台上有新消息的会话自动加入，默认仅监听）：关联的项目（0 到多个）、类型、档位、需回复范围、监听状态")
def list_conversations(ctx, args):
    only(args)
    paused = ctx.store.paused_sources()
    return {"conversations": [shapes.conversation(ctx, r, paused) for r in ctx.store.conversations()]}


@op("conversations.update", "POST", r"/api/conversations/settings", "write",
    "一个或多个会话一次保存设置，只改传入的项，全部成功或全部不改。mode 档位（每档包含上一档）：off 停止监听、"
    "listen 仅监听（AI 不读）、ai AI 可读（AI 可读取，用于管家和起草）、draft AI 回复（超时未回时管家可直接代答或追问）；"
    "rules 需回复范围：scope 为 all / mentions / keywords / off，keywords 为关键词列表；"
    "link / unlink 给这些会话加上或去掉关联项目，去掉关联不删消息、不停止监听，已有任务归属不变",
    params={"ids*": "integer[] 会话本地编号", "mode": "string off / listen / ai / draft",
            "rules": "object {scope, keywords}", "link": "string[] 要加上的项目 key", "unlink": "string[] 要去掉的项目 key"})
def update_conversations(ctx, args):
    only(args, "ids", "mode", "rules", "link", "unlink")
    rows = actions.update_conversations(ctx.store, args.get("ids"), {k: v for k, v in args.items() if k != "ids"})
    ctx.wake_watcher()
    paused = ctx.store.paused_sources()
    return {"conversations": [shapes.conversation(ctx, r, paused) for r in rows]}


@op("conversations.remove", "POST", r"/api/conversations/remove", "write",
    "移除一个或多个会话并删除本地消息，全部成功或全部不删；之后平台上再有新消息会重新加入。不想接收请用停止监听",
    params={"ids*": "integer[] 会话本地编号"})
def remove_conversations(ctx, args):
    only(args, "ids")
    rows = actions.remove_conversations(ctx.store, args.get("ids"))
    ctx.wake_watcher()
    return {"removed": [row["id"] for row in rows]}


@op("projects.conversations", "POST", r"/api/projects/(?P<project_key>[^/]+)/conversations", "write",
    "原子替换项目关联的会话（只能选已有的会话），保留这些会话与其他项目的关联；返回本次涉及的会话",
    params={"project_key*": PROJECT, "conversation_ids*": "integer[] 会话本地编号列表，空列表为全部解除"})
def set_project_conversations(ctx, args):
    only(args, "project_key", "conversation_ids")
    rows = actions.set_project_conversations(ctx.store, unquote(args["project_key"]), args.get("conversation_ids"))
    paused = ctx.store.paused_sources()
    return {"conversations": [shapes.conversation(ctx, r, paused) for r in rows]}


@op("sources.list", "GET", r"/api/sources", "read", "各平台：是否暂停、命令行工具版本、账号与登录状态")
def list_sources(ctx, args):
    paused = ctx.store.paused_sources()
    return {"sources": [{"source": s, "paused": s in paused, "health": ctx.health.get(s, ctx.config)}
                        for s in SOURCES]}


@op("sources.pause", "POST", r"/api/sources/(?P<source>\w+)/paused", "write", "暂停或恢复某个平台的监听")
def pause_source(ctx, args):
    actions.set_source_paused(ctx.store, args["source"], bool(args.get("paused")))
    ctx.wake_watcher()
    return {"ok": True}


@op("sync", "POST", r"/api/sync", "write", "立即拉取新消息：可按项目或平台限定（同一会话关联多个项目时只拉取一次）",
    params={"project": PROJECT, "source": "string 平台：dingtalk 或 channel"})
def sync_now(ctx, args):
    source = args.get("source") or None
    if source and source in ctx.store.paused_sources():
        raise ApiError(HTTPStatus.CONFLICT, "该平台已暂停监听，恢复后再同步")
    results = sync(ctx.store, ctx.adapter_for, args.get("project") or None, source=source)
    return {"results": [{"id": r.conversation["id"], "name": r.conversation["name"],
                         "added": r.added, "error": r.error} for r in results]}
