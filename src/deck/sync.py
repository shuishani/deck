import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from sqlite3 import Row

from .adapters import Adapter
from .adapters.base import PAGE, ChatState, parse_time
from .store import Store

AdapterFor = Callable[[str], Adapter]

# 语音转写一般几秒完成；超过这个时间还没好就不再等。
_TRANSCRIBE_WINDOW = timedelta(hours=2)
# 会话第一次同步只补最近的：最新一页（各平台 50 条）里这几天内的。
BACKFILL_DAYS = 3
# 新出现的会话：先只收不给 AI 读。
NEW_MODE = "listen"


@dataclass
class SyncResult:
    conversation: Row
    added: int = 0
    error: str | None = None


def sync(
    store: Store,
    adapter_for: AdapterFor,
    project: str | None = None,
    conversation: int | None = None,
    source: str | None = None,
) -> list[SyncResult]:
    """把监测的群从上次读到的地方往后读一遍，新消息入库。一个群失败不影响其他群。"""
    rows = store.conversations(project)
    if conversation is not None:
        rows = [row for row in rows if row["id"] == conversation]
    else:
        paused = store.paused_sources()
        rows = [row for row in rows if row["source"] not in paused and row["mode"] != "off"
                and source in (None, row["source"])]
    results = []
    for row in rows:
        result = SyncResult(row)
        try:
            adapter = adapter_for(row["source"])
            mine = store.self_ids(row["source"])
            if mine is None or row["cursor"] is None:
                mine = store.add_self_ids(row["source"], adapter.self_ids(row["remote_id"]))
            messages, cursor = adapter.fetch(row["remote_id"], row["cursor"])
            if row["cursor"] is None:
                since = datetime.now(timezone.utc) - timedelta(days=BACKFILL_DAYS)
                # 拉满一页或丢掉了几天前的：本地从这里起才完整，更早的未读数不清。
                if len(messages) >= PAGE or any(m.sent_at < since for m in messages):
                    store.set_history_from(row["id"], max(since, min(m.sent_at for m in messages)))
                messages = [m for m in messages if m.sent_at >= since]
            result.added = store.add_messages(row["id"], messages, mine)
            store.apply_ai_sent(row["id"], f"{row['source']}:{row['remote_id']}")
            store.set_cursor(row["id"], cursor)
            recent = getattr(adapter, "recent", None)
            if recent:
                store.refresh(row["id"], recent(row["remote_id"]))
            _refresh_transcripts(store, adapter, row)
        except Exception as error:  # noqa: BLE001 - 每个群单独报错，继续下一个
            result.error = str(error)
        store.set_sync_status(row["id"], result.error)
        results.append(result)
    return results


def refresh_chats(store: Store, adapter: Adapter) -> list[int]:
    """按平台的会话列表更新会话：在平台上读到哪里、单聊改名；有新消息的陌生会话自动加入并补拉最近消息。
    返回有新消息、需要同步的已有单聊。"""
    source = adapter.source
    known = {row["remote_id"]: row for row in store.conversations() if row["source"] == source}
    states = adapter.chats(store.self_ids(source) or set())
    # 发现水位：平台会话列表里见过的最新消息时间。比它新的陌生会话才加入，
    # 所以第一次运行不会把平台上所有会话一次灌进来，移除的会话也要等到再有新消息。
    marks = store.setting("discover")
    mark = parse_time(marks.get(source))
    latest = max((s.last_at for s in states if s.last_at), default=None)
    if latest and (mark is None or latest > mark):
        store.set_setting("discover", {**marks, source: latest.isoformat()})
    due = []
    for state in states:
        row = known.get(state.conversation.remote_id)
        if row is None:
            if mark and state.last_at and state.last_at > mark:
                _discover(store, adapter, state)
            continue
        mark_seen(store, row["id"], state)
        if not state.direct:
            continue
        if state.conversation.name and state.conversation.name != row["name"]:
            store.rename_conversation(row["id"], state.conversation.name)
        if row["mode"] != "off" and _newer(state.last_at, store.last_message_at(row["id"])):
            due.append(row["id"])
    return due


def _discover(store: Store, adapter: Adapter, state: ChatState) -> None:
    chat = "direct" if state.direct else "group"
    with store.transaction():
        id = store.add_conversation(state.conversation, chat=chat, mode=NEW_MODE)
        store.audit("me", "conversation.add", f"{adapter.source}:{state.conversation.remote_id}",
                    {"name": state.conversation.name, "chat": chat}, "ok")
    sync(store, lambda _: adapter, conversation=id)
    # 先有消息再定已读位置：钉钉只给未读条数，要按本地消息倒推。
    mark_seen(store, id, state)


def mark_seen(store: Store, id: int, state: ChatState) -> None:
    seen = state.read_until or (store.read_before_unread(id, state.unread) if state.unread else None)
    if seen:
        store.set_seen(id, seen)


def _newer(at: datetime | None, than: str | None) -> bool:
    """平台最后一条比本地最后一条晚（截到秒，和本地精度一致）；任一个不知道时当作有新内容。"""
    if at is None or than is None:
        return True
    return at.replace(microsecond=0) > datetime.fromisoformat(than)


def _refresh_transcripts(store: Store, adapter: Adapter, conversation: Row) -> None:
    refetch = getattr(adapter, "refetch", None)
    if not refetch:
        return
    since = datetime.now(timezone.utc) - _TRANSCRIBE_WINDOW
    for message in store.transcribing(conversation["id"], since):
        fresh = refetch(conversation["remote_id"], json.loads(message["raw"]))
        if fresh:
            store.update_message(message["id"], fresh.text, fresh.raw)
