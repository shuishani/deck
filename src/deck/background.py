"""提醒、自动起草、管家和 agent 收尾共用的轻量后台循环；各自使用独立线程和数据库连接。"""

import sys
import threading
from collections.abc import Callable
from contextlib import closing

from .config import Config, current
from .store import Store


class Worker:
    def __init__(self, config: Config, check: Callable[[Store, Config], object], name: str, interval: float = 30):
        self.config, self.check, self.name, self.interval = config, check, name, interval
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name=f"deck-{self.name}", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=20)
            if self._thread.is_alive():
                print(f"deck: {self.name}仍在结束当前检查，不再开始下一轮", file=sys.stderr)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                with closing(Store(self.config.db_path, via=self.name)) as store:
                    config = current(self.config, store.setting("runtime_config"))
                    self.check(store, config)
            except Exception as error:  # noqa: BLE001 - 单轮失败不退出，只记录类型，不泄露消息或凭据。
                print(f"deck: {self.name}检查失败（{type(error).__name__}），下一轮重新检查", file=sys.stderr)
            self._stop.wait(self.interval)
