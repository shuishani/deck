"""本地已同步消息的完整文本查询，独立于最近消息时间线。"""

import base64
import binascii
import json

from .store import Store


def messages(store: Store, config, q: str, project: str | None = None, conversation: int | None = None,
             cursor: str | None = None, limit: int = 30) -> dict:
    if not isinstance(q, str) or len(q) > 200:
        raise ValueError("搜索词不能超过 200 字")
    q = q.strip()
    if not q:
        return {"hits": [], "next_cursor": None}
    limit = max(1, min(limit, 100))
    scope = [q, project, conversation]
    before = None
    if cursor:
        try:
            if len(cursor) > 4096:
                raise ValueError()
            data = json.loads(base64.urlsafe_b64decode(cursor.encode()))
            if data["scope"] != scope or not isinstance(data["at"], str) or type(data["id"]) is not int:
                raise ValueError()
        except (ValueError, TypeError, KeyError, UnicodeError, binascii.Error):
            raise ValueError("搜索游标无效或与当前范围不一致，请重新搜索") from None
        before = (data["at"], data["id"])
    rows = store.query_messages(conversation=conversation, project=project or None, text=q, before=before,
                                live=True, limit=limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    next_cursor = None
    if more:
        next_cursor = base64.urlsafe_b64encode(json.dumps({"scope": scope, "at": rows[-1]["sent_at"],
                                                         "id": rows[-1]["id"]}).encode()).decode()
    # 在函数里导入：api 包加载时会导入本模块。
    from .api.shapes import messages

    hits = []
    for message in messages(store, rows):
        text = message["text"]
        at = text.casefold().find(q.casefold())
        start = max(0, at - 30)
        excerpt = ("…" if start else "") + text[start:start + 180]
        hits.append({"message": message, "excerpt": excerpt})
    return {"hits": hits, "next_cursor": next_cursor}


def around(store: Store, id: int, conversation: int | None = None, project: str | None = None,
           limit: int = 50, mine: bool = False) -> list:
    target = store.message(id)
    if not target or (conversation is not None and target["conversation"] != conversation) or (project and project not in store.conversation_projects(target["conversation"])):
        raise LookupError("消息不存在或不属于当前范围，可能已被清理")
    limit = max(1, min(limit, 200))
    before = store.timeline(project=project, conversation=conversation, mine=mine, before=id, limit=limit // 2)
    after = store.query_messages(conversation=conversation, project=project, mine=True if mine else None,
                                 after=(target["sent_at"], target["id"]), limit=max(0, limit - len(before) - 1))
    return [*before, target, *after]
