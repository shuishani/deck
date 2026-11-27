"""操作日志的展示：中文动作名、分类、结果、对象名称。网页和 CLI 共用。"""

import json
import re
import sqlite3

from .store import Store

LABELS = {
    "message.send": "发送消息",
    "message.edit": "编辑消息",
    "message.retract": "撤回消息",
    "message.handle": "标记已处理",
    "message.unhandle": "撤销已处理",
    "message.prune": "清理过期消息",
    "upload.add": "暂存附件",
    "task.add": "创建任务",
    "task.update": "更新任务",
    "task.remove": "删除任务",
    "task.link": "消息加入任务",
    "task.unlink": "消息移出任务",
    "task.candidate": "生成候选改动（历史记录）",
    "project.add": "登记项目",
    "project.update": "修改项目",
    "project.repository": "批准仓库源码读取（历史记录）",
    "project.remove": "删除项目",
    "conversation.add": "新会话加入",
    "conversation.remove": "移除会话",
    "conversation.kind": "设置测试群 / 正式群（历史记录）",
    "conversation.move": "调整会话所属项目（历史记录）",
    "conversation.projects": "调整会话关联的项目",
    "project.conversations": "调整项目关联的会话",
    "conversation.rules": "修改需回复范围",
    "conversation.mode": "修改会话档位",
    "notify.settings": "修改推送设置",
    "notify.webhook": "保存推送机器人",
    "notify.hook": "保存推送 Webhook",
    "notify.test": "发送推送测试",
    "notify.reminder": "消息提醒",
    "notify.event": "事件推送",
    "notify.digest": "每日汇报（历史记录）",
    "source.pause": "暂停平台监听",
    "source.resume": "恢复平台监听",
    "config.update": "修改消息与提醒设置",
    "ai.ask": "AI 问答（历史记录）",
    "ai.assistant": "管家对话",
    "ai.draft": "AI 起草",
    "ai.butler": "管家调用",
    "butler.review": "管家判断",
    "butler.chat": "管家群对话",
    "agent.start": "交给 agent",
    "agent.finish": "agent 结束",
    "ai.task": "任务助理（历史记录）",
    "ai.classify": "AI 批量分级（历史记录）",
    "ai.classify.model": "AI 分级调用（历史记录）",
    "ai.settings": "修改 AI 设置",
    "access.login": "设备登录",
    "access.pairing": "生成登录码",
    "access.disable": "禁用设备",
    "access.enable": "启用设备",
    "access.revoke": "移除设备",
    "access.password": "设置本机密码",
    "access.password_login": "本机密码登录",
    "access.entry": "固定访问入口",
}

CATEGORIES = {
    "message": ("消息", ("message.send", "message.edit", "message.retract", "message.handle",
                        "message.unhandle", "upload.")),
    "task": ("任务", ("task.",)),
    "conversation": ("会话与项目", ("conversation.", "project.")),
    "ai": ("AI", ("ai.", "butler.", "agent.")),
    "access": ("访问", ("access.",)),
    "reminder": ("提醒", ("notify.reminder", "notify.event")),
    "system": ("监听与设置", ("source.", "config.", "notify.settings", "notify.webhook", "notify.hook", "notify.test", "notify.digest",
                            "message.prune")),
}

# 数量多、价值低，网页默认不显示。
NOISE = ("access.pairing", "source.pause", "source.resume")

_SOURCES = {"dingtalk": "钉钉", "channel": "channel"}
_PATH = re.compile(r"(?:/[^\s/：:]+)+/([^\s/：:]+)")


def query(store: Store, *, category: str | None = None, failed: bool = False, actor: str | None = None,
          search: str = "", since: str | None = None, before: int | None = None, limit: int = 50,
          noise: bool = True) -> tuple[list[sqlite3.Row], bool]:
    if category and category not in CATEGORIES:
        raise ValueError(f"分类须为 {' / '.join(CATEGORIES)} 之一")
    if actor not in (None, "me", "ai"):
        raise ValueError("执行者须为 me 或 ai")
    return store.audit_query(prefixes=CATEGORIES[category][1] if category else (),
                             exclude=() if noise else NOISE, failed=failed, actor=actor,
                             search=search.strip(), since=since, before=before, limit=max(1, min(limit, 200)))


def category_of(action: str) -> str | None:
    return next((key for key, (_, prefixes) in CATEGORIES.items()
                 if any(action.startswith(p) for p in prefixes)), None)


def outcome(result: str) -> tuple[str, str]:
    """(ok | error, 给人看的结果)；失败原因去掉本机路径。"""
    if result == "ok":
        return "ok", "成功"
    if result.startswith("error"):
        reason = _PATH.sub(r"\1", result.removeprefix("error").lstrip(": ").strip())
        # 「drlee --json channel 失败：原因」只留工具名和原因。
        if match := re.match(r"(\S+)(?: \S+)* 失败：(.+)", reason, re.S):
            reason = f"{match[1]}：{match[2]}"
        return "error", f"失败：{reason}" if reason else "失败"
    if match := re.fullmatch(r"removed (\d+)", result):
        return "ok", f"已移除 {match[1]} 项"
    return "ok", {"set": "已设置", "cleared": "已清除"}.get(result, result)


class Describer:
    """把日志对象（会话的平台 id、任务编号、项目简称……）换成名字；一次请求内缓存。"""

    def __init__(self, store: Store):
        self.store = store
        conversations = store.conversations()
        self.by_remote = {f"{r['source']}:{r['remote_id']}": r for r in conversations}
        self.by_id = {str(r["id"]): r for r in conversations}
        self.projects = {r["key"]: r["name"] for r in store.projects()}

    def __call__(self, row: sqlite3.Row) -> dict:
        try:
            detail = json.loads(row["detail"])
        except ValueError:
            detail = {"内容": row["detail"]}
        status, text = outcome(row["result"])
        action = row["action"]
        # 以前「以 AI 身份发送」记成执行者 ai；deck 的 AI 没有发送权限，这些都是我发的。
        as_ai = bool(detail.get("ai")) or (row["actor"] == "ai" and action.startswith("message."))
        return {
            "id": row["id"], "at": row["at"], "action": action, "label": LABELS.get(action, action),
            "category": category_of(action), "actor": "me" if as_ai else row["actor"], "as_ai": as_ai,
            "via": row["via"],
            "status": status, "outcome": text, "result": row["result"],
            "target": row["target"], "object": self._object(action, row["target"], detail), "detail": detail,
        }

    def _object(self, action: str, target: str, detail: dict) -> dict:
        linked = action.startswith(("conversation.", "message.")) or action == "notify.reminder"
        conversation = self.by_remote.get(target) if linked else None
        if conversation:
            return {"kind": "conversation", "id": conversation["id"], "label": conversation["name"]}
        # 消息类的对象可能是消息本身，只记了会话名；会话类的找不到说明会话已被移除。
        if action.startswith("message.") and detail.get("conversation"):
            return {"kind": "none", "id": None, "label": detail["conversation"]}
        if action.startswith("conversation.") and detail.get("name"):
            return {"kind": "none", "id": None, "label": f"{detail['name']}（已移除）"}
        if action.startswith("task."):
            id = int(target.removeprefix("task:")) if target.removeprefix("task:").isdigit() else None
            task = self.store.task(id) if id else None
            if task:
                return {"kind": "task", "id": id, "label": task["title"]}
            return {"kind": "task", "id": None, "label": f"{detail.get('title', target)}（已删除）"}
        if action.startswith("project."):
            return {"kind": "project", "id": target, "label": self.projects.get(target, target)}
        if action.startswith("source."):
            return {"kind": "source", "id": target, "label": _SOURCES.get(target, target)}
        if action == "message.prune":
            return {"kind": "none", "id": None, "label": "全部会话"}
        if action.startswith("message."):
            return {"kind": "none", "id": None, "label": "消息"}
        if action == "upload.add":
            return {"kind": "none", "id": None, "label": detail.get("name") or "附件"}
        if action == "ai.classify":
            conversation = self.by_id.get(target)
            return {"kind": "conversation" if conversation else "none", "id": int(target) if conversation else None,
                    "label": conversation["name"] if conversation else "已移除会话"}
        if action in ("ai.ask", "ai.assistant", "ai.draft", "ai.classify.model"):
            return {"kind": "project" if target in self.projects else "none", "id": target,
                    "label": self.projects.get(target, "不带数据")}
        if action.startswith("access."):
            label = {"cli": "命令行", "local": "本机", "all": "全部设备"}.get(target)
            if not label:
                label = f"设备 #{target}" if target.isdigit() else target
            return {"kind": "device", "id": None, "label": label}
        if action in ("config.update", "ai.settings") or action.startswith("notify."):
            return {"kind": "none", "id": None, "label": "设置"}
        return {"kind": "none", "id": None, "label": target}
