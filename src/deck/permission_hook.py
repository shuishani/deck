"""Claude Code 原生 PermissionRequest hook：把运行中途的权限请求写进 SQLite 并推送给负责人，
等待负责人在钉钉管家群或 deck 网页上逐次允许或拒绝，再把原生决定写回 stdout。"""

import json
import shlex
import sys
import time
from pathlib import Path

from . import notify
from .store import Store

TIMEOUT_SECONDS = 590.0
POLL_INTERVAL = 0.5


def summarize(tool: str, tool_input) -> tuple[str, str]:
    """把工具参数压成一行易读摘要和 JSON 详情。"""
    detail = json.dumps(tool_input, ensure_ascii=False)[:4000] if tool_input is not None else ""
    if isinstance(tool_input, dict):
        for key in ("command", "file_path", "path", "pattern", "url"):
            value = tool_input.get(key)
            if isinstance(value, str) and value.strip():
                return " ".join(value.split())[:300], detail
    return detail[:300] or tool, detail


def settings_payload(db_path: Path, run_id: int) -> dict:
    """单次运行的 Claude Code --settings 内容，不改动用户全局 ~/.claude/settings.json。"""
    command = " ".join(shlex.quote(part) for part in (sys.executable, "-m", "deck.permission_hook", str(db_path), str(run_id)))
    return {"hooks": {"PermissionRequest": [{"matcher": "*", "hooks": [{"type": "command", "command": command, "timeout": 600}]}]}}


def _decision(behavior: str, message: str | None = None) -> dict:
    body = {"behavior": behavior}
    if message:
        body["message"] = message
    return {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": body}}


def handle_request(store: Store, run_id: int, payload: dict, *,
                   poll_interval: float = POLL_INTERVAL, timeout: float = TIMEOUT_SECONDS) -> dict:
    if payload.get("hook_event_name") != "PermissionRequest":
        return {}
    run = store.agent_run(run_id)
    if not run or run["status"] not in ("starting", "running"):
        return {}
    task = store.task(run["task"])
    if not task:
        return {}
    tool = str(payload.get("tool_name") or "Tool")[:128]
    summary, detail = summarize(tool, payload.get("tool_input"))
    perm_id = store.add_agent_permission(run_id, task["id"], tool, summary, detail)
    store.audit("ai", "agent.permission_request", f"task:{task['id']}",
                {"run": run_id, "permission": perm_id, "tool": tool, "summary": summary}, "ok")
    title = notify.escape(task["title"], 80)
    notify.announce(
        store, "agent", "deck · agent 请求授权",
        f"#### agent 请求授权\n\n任务「{title}」（#{task['id']}）\n\n"
        f"工具：{notify.escape(tool, 80)}\n\n> {notify.escape(summary, 300)}\n\n"
        f"回复「允许」或「拒绝」（编号 {perm_id}，10 分钟内有效），也可以在 deck 网页的管家里处理。",
    )
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = store.agent_permission(perm_id)
        if not current or current["status"] != "pending":
            status = current["status"] if current else "expired"
            if status == "allowed":
                return _decision("allow")
            if status == "denied":
                return _decision("deny", "负责人在 deck 中拒绝了这次操作。")
            return _decision("deny", "授权请求已失效。")
        time.sleep(poll_interval)
    store.decide_agent_permission(perm_id, "expired")
    return _decision("deny", "等待负责人授权超时（10 分钟），已自动拒绝。")


def main() -> None:
    if len(sys.argv) != 3:
        print("{}")
        return
    try:
        db_path, run_id = Path(sys.argv[1]), int(sys.argv[2])
        raw = sys.stdin.read(262144)
        payload = json.loads(raw) if raw.strip() else {}
    except (ValueError, OSError):
        print("{}")
        return
    store = Store(db_path, via="agent-hook")
    try:
        result = handle_request(store, run_id, payload)
    except Exception:  # noqa: BLE001 - hook 失败不能挂死 Claude Code。
        result = {}
    finally:
        store.close()
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
