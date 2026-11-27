"""需回复：哪些消息在等我回，按会话的回复范围判断，不让 AI 猜。"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from sqlite3 import Row

from . import content, notify, rules
from .config import Config
from .store import Store

# 不是 @我 的（单聊、群里每条都算、命中关键词）只看最近几天，免得旧消息一直挂着；@我 不受限，直到回复或标记处理。
RECENT_DAYS = 3


@dataclass(frozen=True)
class Attention:
    message: Row
    waiting_minutes: int
    wait: int | None  # 此刻的推送等待分钟数；None 表示不推送

    @property
    def overdue(self) -> bool:
        """过了推送等待时间还没处理；不推送或立即推送时不标。"""
        return bool(self.wait) and self.waiting_minutes >= self.wait


@dataclass(frozen=True)
class Thread:
    """一个会话里等我回的消息（从旧到新），一起处理。"""
    items: tuple[Attention, ...]

    @property
    def first(self) -> Attention:
        return self.items[0]

    @property
    def latest(self) -> Attention:
        return self.items[-1]

    @property
    def overdue(self) -> bool:
        return self.first.overdue


def threads(items: list[Attention]) -> list[Thread]:
    """按会话合成一项，按每项最早一条的时间从旧到新。"""
    groups: dict[int, list[Attention]] = {}
    for item in items:
        groups.setdefault(item.message["conversation"], []).append(item)
    return [Thread(tuple(group)) for group in groups.values()]


def attention(
    store: Store, config: Config, project: str | None = None, now: datetime | None = None, *,
    message: int | None = None, conversation: int | None = None,
) -> list[Attention]:
    """别人发的、平台上还没读、没标记处理、也没被我引用回复过的消息里（AI 发的不算），按回复范围算需回复：
    群里 @我或回复我的；单聊和群里选了全部的每条，选了关键词的命中关键词的（我之后在会话里说过话就算回了）。
    按时间从旧到新。"""
    now = now or datetime.now(timezone.utc)
    names = store.my_names()
    mine = store.my_remote_ids()
    since = now - timedelta(days=RECENT_DAYS)
    wait = notify.wait(store, now)
    rows = [r for r in store.candidates(project, message=message, conversation=conversation) if not r["quoted"] and not content.is_retracted(r)]
    result = []
    for row in rows:
        rule = rules.decode(row["rules"])
        if rule["scope"] == "off":
            continue
        sent_at = datetime.fromisoformat(row["sent_at"])
        if rule["scope"] == "keywords":
            text = _searchable(row).casefold()
            if not any(w.casefold() in text for w in rule["keywords"]):
                continue
        group = row["chat"] == "group"
        mention = group and (any(f"@{name}" in row["text"] for name in names) or (row["reply_to"] or "") in mine)
        # 单聊本身就是找我，「仅 @我」也每条都算。
        if not mention and ((group and rule["scope"] == "mentions") or row["answered"] or sent_at < since):
            continue
        result.append(Attention(row, int((now - sent_at).total_seconds() // 60), wait))
    return result


def _searchable(row: Row) -> str:
    text, attachments = content.parse(row["source"], row["raw"], row["text"])
    return " ".join([text, *(a.transcript or "" for a in attachments)])
