"""自动起草：会话在自动起草档时，为进入该档之后的需回复起草；对方连发几条只按最新一条起草一次。只起草，发送仍由用户确认。"""

from datetime import datetime

from . import ai
from .attention import attention, threads
from .config import Config
from .store import Store

# 每轮最多起草几条，避免一次积压的消息集中消耗模型额度。
PER_ROUND = 3


def pending(store: Store, config: Config) -> list[int]:
    """自动起草档会话里、进入该档后收到、还没起草过的需回复（每个会话取最新一条），从旧到新。"""
    paused = store.paused_sources()
    rows = [row for row in (thread.latest.message for thread in threads(attention(store, config)))
            if row["conversation_mode"] == "draft" and row["source"] not in paused and row["draft_since"]
            and datetime.fromisoformat(row["sent_at"]) >= datetime.fromisoformat(row["draft_since"])]
    drafted = store.reply_drafts([row["id"] for row in rows])
    return [row["id"] for row in rows if row["id"] not in drafted]


def run_once(store: Store, config: Config) -> int:
    if not ai.ready(store):
        return 0
    count = 0
    for id in pending(store, config)[:PER_ROUND]:
        if not store.claim_reply_draft(id):
            continue
        count += 1
        try:
            store.finish_reply_draft(id, ai.draft(store, config, id)["draft"])
        except (ValueError, LookupError) as error:  # ModelError、RequestError 也是 ValueError；原因可展示给用户。
            store.finish_reply_draft(id, None, str(error))
            if isinstance(error, ai.RequestError):
                break  # AI 关闭或配置不全：本轮不再领取，避免把后面的消息都标成失败。
        except Exception as error:  # noqa: BLE001 - 失败可见、不重试，异常原文可能含消息内容，只记类型。
            store.finish_reply_draft(id, None, type(error).__name__)
    return count


class Drafter:
    """后台检查入口；进程启动后的第一轮先把上次中断的起草标为结果未知。"""

    def __init__(self) -> None:
        self._recovered = False

    def __call__(self, store: Store, config: Config) -> int:
        if not self._recovered:
            store.abandon_reply_drafts()
            self._recovered = True
        return run_once(store, config)
