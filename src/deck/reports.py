"""项目周报汇总与发版更新说明素材：纯只读聚合，供接口、CLI 和管家工具共用。"""

import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .store import Store


def _since(days: int) -> str:
    days = max(1, min(int(days), 90))
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")


def weekly_summary(store: Store, project_key: str | None = None, *, days: int = 7, ai_only: bool = False) -> dict:
    """汇总最近 days 天的项目进展：已完成/新建/待处理/逾期任务、agent 运行和关联会话。"""
    if project_key and not store.project(project_key):
        raise LookupError(f"项目 {project_key} 不存在")
    cutoff = _since(days)
    today = datetime.now().astimezone().date().isoformat()
    projects = [store.project(project_key)] if project_key else store.projects()
    tasks = store.tasks(project_key or None, ai_only=ai_only)
    runs = store.agent_runs()
    task_project = {row["id"]: row["project"] for row in tasks}
    items = []
    for proj in projects:
        key = proj["key"]
        mine = [t for t in tasks if t["project"] == key]
        done = [{"id": t["id"], "title": t["title"], "resolution": t["resolution"][:200]}
                for t in mine if t["status"] == "done" and t["updated_at"] >= cutoff]
        created = [{"id": t["id"], "title": t["title"], "status": t["status"], "priority": t["priority"]}
                   for t in mine if t["created_at"] >= cutoff]
        open_tasks = [t for t in mine if t["status"] != "done"]
        overdue = [{"id": t["id"], "title": t["title"], "due": t["due"], "status": t["status"]}
                   for t in open_tasks if t["due"] and t["due"] < today]
        review = [{"id": t["id"], "title": t["title"]} for t in open_tasks if t["status"] == "review"]
        proj_runs = [r for r in runs if task_project.get(r["task"]) == key and r["started_at"] >= cutoff]
        items.append({
            "project": key, "name": proj["name"],
            "completed": done, "created": created, "review": review, "overdue": overdue,
            "open_count": len(open_tasks),
            "agent_runs": {"total": len(proj_runs),
                           "done": sum(1 for r in proj_runs if r["status"] == "done"),
                           "failed": sum(1 for r in proj_runs if r["status"] == "failed"),
                           "commits": sum(r["commits"] or 0 for r in proj_runs)},
            "conversations": [{"id": c["id"], "name": c["name"], "source": c["source"]}
                              for c in store.conversations(key)],
        })
    return {"days": max(1, min(int(days), 90)), "since": cutoff, "projects": items}


def release_notes(store: Store, project_key: str, *, since: str = "", days: int = 7, ai_only: bool = False) -> dict:
    """收集项目的发版更新说明素材：本地仓库最近提交 + 已完成任务 + 关联会话。"""
    proj = store.project(project_key)
    if not proj:
        raise LookupError(f"项目 {project_key} 不存在")
    cutoff = since.strip() or _since(days)
    tasks = [
        {"id": t["id"], "title": t["title"], "resolution": t["resolution"][:300]}
        for t in store.tasks(project_key, status="done", ai_only=ai_only)
        if t["updated_at"] >= cutoff
    ]
    commits: list[str] = []
    repo_note: str | None = None
    if proj["repo"]:
        repo = Path(proj["repo"]).expanduser()
        if (repo / ".git").exists():
            done = subprocess.run(
                ["git", "-C", str(repo), "log", f"--since={cutoff}", "--no-merges", "--oneline", "-n", "100"],
                capture_output=True, text=True, timeout=30,
            )
            if done.returncode == 0:
                commits = [line for line in done.stdout.splitlines() if line.strip()]
            else:
                repo_note = f"读取 git 记录失败：{done.stderr.strip()[:120]}"
        else:
            repo_note = "项目仓库路径不是 git 仓库"
    else:
        repo_note = "项目未填写本地仓库路径"
    return {
        "project": proj["key"], "name": proj["name"], "since": cutoff,
        "commits": commits, "completed_tasks": tasks, "repo_note": repo_note,
        "conversations": [{"id": c["id"], "name": c["name"], "source": c["source"]}
                          for c in store.conversations(project_key)],
    }
