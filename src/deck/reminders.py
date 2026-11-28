"""提醒：一个会话的需回复，最早一条超过等待时间仍未处理就推送到所有已配置的目标，按这一条持久化去重。"""

from collections.abc import Callable
from datetime import datetime, timezone

from . import attention, content, notify
from .config import Config
from .store import Store


def due(store: Store, config: Config, now: datetime, conversation: int | None = None) -> list[attention.Thread]:
    """此刻设了等待时间、且最早一条已等够的待处理项；免打扰时段或平台暂停时不推送；平台上读过的已不在待处理里。"""
    if not notify.policy(store)["enabled"] or notify.quiet(store, now):
        return []
    paused = store.paused_sources()
    return [thread for thread in attention.threads(attention.attention(store, config, now=now, conversation=conversation))
            if thread.first.wait is not None and thread.first.waiting_minutes >= thread.first.wait
            and thread.first.message["source"] not in paused]


def _payload(thread: attention.Thread) -> tuple[str, str]:
    row = thread.latest.message
    text = notify.escape(content.summary(row["source"], row["raw"], row["text"]))
    title = "需回复"
    more = f"共 {len(thread.items)} 条，" if len(thread.items) > 1 else ""
    return f"deck · {title}", (f"#### {title}\n\n{notify.origin(row)}\n\n"
                               f"> {text or '（无文本内容）'}\n\n{more}已等待 {notify.waited(thread.first.waiting_minutes)}。")


def run_once(store: Store, config: Config, *, now: datetime | None = None,
             send: Callable[[str, str, str], dict] | None = None) -> dict[str, int]:
    """推送到所有已配置的目标；还没配置目标时不领取，配好后照常推送。send 仅供隔离测试注入。"""
    counts = {"sent": 0, "failed": 0, "unknown": 0, "cancelled": 0}
    if send is None:
        if not notify.targets():
            return counts
        send = notify.deliver
    for planned in due(store, config, now or datetime.now(timezone.utc)):
        row = planned.first.message
        if store.reminded_after(row["conversation"], row["source"], row["conversation_remote_id"], planned.latest.message["sent_at"]):
            continue
        at = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="seconds")
        id = store.claim_reminder(row, "delivery", at)
        if id is None:
            continue
        # 领取后再检查，不能把排队期间已读、已回复、已处理或已静音的消息送出去。
        latest = next((t for t in due(store, config, now or datetime.now(timezone.utc), row["conversation"])
                       if t.first.message["id"] == row["id"]), None)
        status, error = "cancelled", None
        if latest:
            try:
                error = notify.failures(send("reminder", *_payload(latest)))
                status = "failed" if error else "sent"
            except Exception as failure:  # noqa: BLE001 - 结果可能已生效，记录异常，绝不自动重发。
                status, error = "unknown", type(failure).__name__
        store.finish_reminder(id, status, (now or datetime.now(timezone.utc)).isoformat(timespec="seconds"), error)
        counts[status] += 1
        result = {"sent": "ok", "cancelled": "状态已变化，取消提醒",
                  "failed": f"error: 推送失败，不会自动重试（{error}）",
                  "unknown": f"error: 发送结果未知，不会自动重试（{error}）"}[status]
        store.audit("me", "notify.reminder", f"{row['source']}:{row['conversation_remote_id']}",
                    {"delivery": id, "message": row["id"]}, result)
    return counts

