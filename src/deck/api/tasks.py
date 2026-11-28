"""任务：列表、详情、增删改，挂到任务上的消息，以及交给 agent。"""

from .. import actions, agents, assistant
from . import PROJECT, not_found, op, shapes

_STATUS = "string 状态：todo / doing / review / done"
_FIELDS = {"project": PROJECT, "status": _STATUS, "priority": "string 优先级：low / medium / high / urgent",
           "due": "string 截止日期 YYYY-MM-DD", "description": "string 说明",
           "resolution": "string 人工确认的处理记录，最多 8000 字；不会自动完成或重新打开任务",
           "source_message_id": "integer 主来源消息 id（messages_get / messages_search 中的本地 id），用于回到会话说明进展"}


@op("tasks.list", "GET", r"/api/tasks", "read", "任务列表：可按项目、状态、提出人筛选",
    params={"project": PROJECT, "status": _STATUS, "requester": "string 提出人姓名或平台 sender_id"})
def list_tasks(ctx, args):
    rows = ctx.store.tasks(args.get("project") or None, args.get("status") or None)
    requester = str(args.get("requester") or "").strip()
    if requester:
        rows = [r for r in rows if actions.matches_requester(ctx.store, r, requester)]
    return {"tasks": [actions.task_dict(r) for r in rows]}


@op("tasks.create", "POST", r"/api/tasks", "write",
    "新建任务：title，可选 project、priority、due、description、source_message_id（主来源）、message_ids（关联消息）；未指定项目时沿用主来源的项目",
    params={"title*": "string 标题", **_FIELDS, "message_ids": "integer[] 一起挂上的消息 id"})
def create_task(ctx, args):
    return {"task": actions.add_task(ctx.store, args)}


@op("tasks.get", "GET", r"/api/tasks/(?P<id>\d+)", "read", "任务详情、挂着的消息（已清理的列在 missing）和交给 agent 的运行记录",
    params={"id*": "integer 任务 id"})
def get_task(ctx, args):
    store = ctx.store
    row = store.task(int(args["id"]))
    if not row:
        raise not_found("任务不存在")
    ids = store.task_message_ids(row["id"])
    rows = [r for r in (store.message(i) for i in ids) if r]
    present = {r["id"] for r in rows}
    return {"task": actions.task_dict(row), "messages": shapes.messages(store, rows),
            "missing": [i for i in ids if i not in present], "agent_runs": _runs(store, row["id"])}


def _runs(store, task: int) -> list[dict]:
    keys = ("id", "status", "branch", "worktree", "commits", "summary", "error", "created_by", "started_at", "finished_at")
    return [{k: run[k] for k in keys} for run in store.agent_runs(task)]


@op("tasks.agent", "POST", r"/api/tasks/(?P<id>\d+)/agent", "write",
    "把任务交给 Claude Code：在项目本地仓库的新分支和独立 worktree 里改代码并提交，不推送、不合并；跑完任务进待审阅",
    params={"id*": "integer 任务 id", "feedback": "string 可选：负责人审阅后的修改意见，带意见重跑时传"})
def start_agent(ctx, args):
    id = int(args["id"])
    if not ctx.store.task(id):
        raise not_found("任务不存在")
    agents.start(ctx.store, ctx.config, id, feedback=str(args.get("feedback") or ""))
    return {"task": actions.task_dict(ctx.store.task(id)), "agent_runs": _runs(ctx.store, id)}


@op("tasks.agent_diff", "GET", r"/api/tasks/(?P<id>\d+)/agent/diff", "read",
    "查看任务交给 agent 后的代码改动（提交列表、文件统计、敏感文件提示和 diff）",
    params={"id*": "integer 任务 id"})
def agent_diff(ctx, args):
    return agents.diff(ctx.store, int(args["id"]))


@op("tasks.agent_progress", "GET", r"/api/tasks/(?P<id>\d+)/agent/progress", "read",
    "查看任务最近一次 agent 运行的实时或历史执行步骤",
    params={"id*": "integer 任务 id"})
def agent_progress(ctx, args):
    return agents.progress(ctx.store, ctx.config, int(args["id"]))


@op("agents.overview", "GET", r"/api/agents/overview", "read",
    "查看所有任务的 agent 运行状态与 worktree 占用情况")
def agents_overview(ctx, _args):
    return agents.overview(ctx.store, ctx.config)


@op("tasks.agent_stop", "POST", r"/api/tasks/(?P<id>\d+)/agent/stop", "write",
    "手动停止任务当前正在运行的 agent", web_only=True,
    params={"id*": "integer 任务 id"})
def agent_stop(ctx, args):
    id = int(args["id"])
    agents.stop(ctx.store, id)
    return {"task": actions.task_dict(ctx.store.task(id)), "agent_runs": _runs(ctx.store, id)}


@op("tasks.agent_merge", "POST", r"/api/tasks/(?P<id>\d+)/agent/merge", "write",
    "把任务的 agent 分支合并到本地仓库当前分支（不推送远端），清理 worktree 并标记任务完成", web_only=True,
    params={"id*": "integer 任务 id"})
def agent_merge(ctx, args):
    return agents.merge(ctx.store, ctx.config, int(args["id"]))


@op("tasks.agent_cleanup", "POST", r"/api/tasks/(?P<id>\d+)/agent/cleanup", "write",
    "清理任务的 agent worktree（保留 git 分支和提交记录）", web_only=True,
    params={"id*": "integer 任务 id"})
def agent_cleanup(ctx, args):
    return agents.cleanup_worktree(ctx.store, ctx.config, int(args["id"]))


@op("agents.decide_permission", "POST", r"/api/agents/permissions/(?P<id>\d+)", "write",
    "允许或拒绝 Claude Code 运行中途的一次权限请求", web_only=True,
    params={"id*": "integer 权限请求 id", "allow*": "boolean true 仅允许这一次，false 拒绝"})
def decide_agent_permission(ctx, args):
    agents.decide_permission(ctx.store, int(args["id"]), args.get("allow"))
    return assistant.read(ctx.store)


@op("tasks.link", "POST", r"/api/tasks/(?P<id>\d+)/messages", "write", "把消息挂到任务上：message_ids 或 message_id",
    params={"id*": "integer 任务 id", "message_ids": "integer[] 消息 id", "message_id": "integer 单条消息 id"})
def link_messages(ctx, args):
    ids = args["message_ids"] if "message_ids" in args else [args.get("message_id")]
    return {"task": actions.link_task_message(ctx.store, int(args["id"]), ids)}


@op("tasks.unlink", "DELETE", r"/api/tasks/(?P<id>\d+)/messages/(?P<message>\d+)", "write",
    "从任务上取下一条消息（来源消息不能取下）", params={"id*": "integer 任务 id", "message*": "integer 消息 id"})
def unlink_message(ctx, args):
    return {"task": actions.unlink_task_message(ctx.store, int(args["id"]), int(args["message"]))}


@op("tasks.update", "POST", r"/api/tasks/(?P<id>\d+)", "write", "修改任务的标题、状态、优先级、截止日期等",
    params={"id*": "integer 任务 id", "title": "string 标题", **_FIELDS})
def update_task(ctx, args):
    body = {k: v for k, v in args.items() if k != "id"}
    return {"task": actions.update_task(ctx.store, int(args["id"]), body)}


@op("tasks.remove", "DELETE", r"/api/tasks/(?P<id>\d+)", "write", "删除任务", params={"id*": "integer 任务 id"})
def remove_task(ctx, args):
    actions.remove_task(ctx.store, int(args["id"]))
    return {"ok": True}
