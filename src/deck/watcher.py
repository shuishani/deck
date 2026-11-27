import fcntl
import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable

from .adapters import SOURCES
from .adapters import adapter_for as default_adapter_for
from .config import Config, current
from .background import Worker
from . import agents, butler, reminders, replies
from .store import Store
from .sync import refresh_chats, sync

# 推送断开时多久轮询一次；钉钉的已读位置只能从会话列表读，也按这个间隔。
POLL_SECONDS = 30
# 实时推送和会话列表都可能漏；这个间隔强制同步一遍兜底。
BACKSTOP_POLL_SECONDS = 300
_BACKOFF_START, _BACKOFF_MAX = 30, 600


class Watcher:
    """常驻：每个平台按账号订阅全部会话的推送（钉钉群聊、单聊各一个 dws，channel 一个 drlee），
    来消息就同步那个会话，没见过的会话自动加入；推送断开时按间隔轮询。"""

    def __init__(
        self,
        config: Config,
        sync_one: Callable[[int], None] | None = None,
        popen: Callable[..., subprocess.Popen] = subprocess.Popen,
        refresh_chats: Callable[[list[str]], list[int]] | None = None,
    ):
        self.config = config
        self._sync_one = sync_one or self._default_sync
        self._refresh_chats = refresh_chats or self._default_refresh_chats
        self._popen = popen
        self._stop = threading.Event()
        # 停止或设置变化（如暂停平台）时叫醒主循环，不必等到下一轮轮询。
        self._wake = threading.Event()
        # 推送补不回漏掉的消息时（首次连上、超出回放窗口）置位，主循环下一轮全量同步。
        self._catch_up = threading.Event()
        self._streams: dict[str, _Listener] = {}
        # (平台, 会话原始 id) → 本地编号；停止监听的为 None，推送来了也不同步、不重新加入。
        self._known: dict[tuple[str, str], int | None] = {}
        self._stream_of: dict[int, str] = {}
        # 读会话列表会自动加入新会话：主循环和各推送线程同时读会重复加入，一次只读一个。
        self._refreshing = threading.Lock()
        self._locks: dict[int, threading.Lock] = {}
        self._guard = threading.Lock()
        self._thread: threading.Thread | None = None
        self._lock: int | None = None
        self._reminders = Worker(config, reminders.run_once, "reminder")
        self._workers = [self._reminders, Worker(config, replies.Drafter(), "draft"),
                         Worker(config, butler.Butler(), "butler"), Worker(config, agents.Checker(), "agent"),
                         # 管家群里你发的话要尽快回，单独一个短间隔的检查。
                         Worker(config, butler.chat_once, "butler-chat", interval=5)]

    def start(self) -> None:
        # 同一个 deck 目录只允许一个监听：否则平台监听会重复开，起草器启动时还会把另一进程正在起草的结果标为未知。
        lock = os.open(self.config.home / "watch.lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(lock)
            raise RuntimeError("已有 deck 在监听（deck serve 或 deck watch），同一时间只能运行一个") from None
        self._lock = lock
        self._thread = threading.Thread(target=self._loop, name="deck-watch", daemon=True)
        self._thread.start()
        for worker in self._workers:
            worker.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        for worker in self._workers:
            worker.stop()
        for stream in self._streams.values():
            stream.stop()
        if self._thread:
            self._thread.join(timeout=15)
        if self._lock is not None:
            os.close(self._lock)
            self._lock = None

    def wake(self) -> None:
        self._wake.set()

    def run_forever(self, on_started: Callable[[], None]) -> None:
        self.start()
        on_started()
        try:
            while self._thread and self._thread.is_alive():
                self._thread.join(timeout=1)
        except KeyboardInterrupt:
            pass
        finally:
            self.stop()

    def status(self, id: int) -> tuple[str, str | None]:
        """(模式, 监听的错误)：模式是 realtime 或 poll。"""
        stream = self._streams.get(self._stream_of.get(id, ""))
        if stream and stream.connected:
            return "realtime", None
        return "poll", stream.error if stream else None

    def sync_conversation(self, id: int) -> None:
        with self._guard:
            lock = self._locks.setdefault(id, threading.Lock())
        with lock:
            self._sync_one(id)

    def on_message(self, source: str, remote_id: str | None) -> None:
        if not remote_id:
            return
        if (source, remote_id) not in self._known:
            # 没见过的会话：重读会话列表，有新消息的就自动加入并补拉；连发的几条只重读一次。
            due = self._refresh([source], unless=(source, remote_id))
            for id in due:
                self.sync_conversation(id)
        if id := self._known.get((source, remote_id)):
            self.sync_conversation(id)

    def refresh(self, source: str) -> None:
        """重读一个平台的会话列表：已读位置、自动加入新会话，再同步有新消息的单聊。"""
        for id in self._refresh([source]):
            self.sync_conversation(id)

    def catch_up(self) -> None:
        self._catch_up.set()
        self._wake.set()

    def _refresh(self, sources: list[str], unless: tuple[str, str] | None = None) -> list[int]:
        with self._refreshing:
            if unless in self._known:
                return []
            due = self._refresh_chats(sources)
            store = Store(self.config.db_path, via="watcher")
            try:
                self._remember(store.conversations())
            finally:
                store.close()
        return due

    def _remember(self, rows) -> None:
        self._known = {(row["source"], row["remote_id"]): None if row["mode"] == "off" else row["id"]
                       for row in rows}
        self._stream_of = {row["id"]: _stream_key(row["source"], row["chat"]) for row in rows}

    def _default_refresh_chats(self, sources: list[str]) -> list[int]:
        store = Store(self.config.db_path, via="watcher")
        due = []
        try:
            for source in sources:
                try:
                    due += refresh_chats(store, default_adapter_for(source, self.config))
                except Exception as error:  # noqa: BLE001 - 一个平台查不到单聊，不影响群的监听
                    print(f"deck: 读取{source}会话列表失败：{error}", file=sys.stderr)
        finally:
            store.close()
        return due

    def _default_sync(self, id: int) -> None:
        store = Store(self.config.db_path, via="watcher")
        try:
            sync(store, lambda source: default_adapter_for(source, self.config), conversation=id)
        finally:
            store.close()

    def _loop(self) -> None:
        last_backstop = float("-inf")
        while not self._stop.is_set():
            store = Store(self.config.db_path, via="watcher")
            try:
                try:
                    self.config = current(self.config, store.setting("runtime_config"))
                except (ValueError, TypeError, KeyError) as error:
                    # 设置损坏时沿用上一份配置继续监听，不让线程退出。
                    print(f"deck: 运行设置无效，沿用当前配置：{error}", file=sys.stderr)
                paused = store.paused_sources()
                rows = store.conversations()
            finally:
                store.close()
            active = [row for row in rows if row["source"] not in paused and row["mode"] != "off"]
            self._remember(rows)
            self._reconcile(paused)
            now = time.monotonic()
            backstop_due = now - last_backstop >= BACKSTOP_POLL_SECONDS or self._catch_up.is_set()
            self._catch_up.clear()
            for row in active:
                if self._stop.is_set():
                    break
                if row["chat"] == "group" and (backstop_due or self.status(row["id"])[0] != "realtime"):
                    self.sync_conversation(row["id"])
            # 会话列表带回新会话、单聊的新消息和平台上的已读位置；channel 推送在线时这些都由事件带来，
            # 钉钉推送不含自己在别处读到哪里，每轮都要读。
            channel = self._streams.get("channel")
            pushed = {"channel"} if channel and channel.connected else set()
            sources = [s for s in SOURCES if s not in paused and (backstop_due or s not in pushed)]
            due = self._refresh(sources) if sources else []
            if backstop_due:
                due += [row["id"] for row in active if row["chat"] == "direct"]
            for id in dict.fromkeys(due):
                if self._stop.is_set():
                    break
                self.sync_conversation(id)
            if backstop_due:
                last_backstop = now
            self._wake.wait(POLL_SECONDS)
            self._wake.clear()

    def _reconcile(self, paused: set[str]) -> None:
        """未暂停的平台一直开着推送，不论有没有会话：新会话也要靠它发现。"""
        wanted = {key: make for key, make in _STREAMS.items() if key.split(":")[0] not in paused}
        for key in set(self._streams) - set(wanted):
            self._streams.pop(key).stop()
        for key, make in wanted.items():
            if key not in self._streams:
                self._streams[key] = make(self)
                self._streams[key].start()


class _Listener:
    """一个常驻的平台监听进程：断开后退避重启，断开原因取自出错输出。"""

    name = ""

    def __init__(self, watcher: Watcher):
        self._watcher = watcher
        self._stop = threading.Event()
        self._proc: subprocess.Popen | None = None
        self.connected = False
        self.error: str | None = None

    def argv(self) -> list[str]:
        raise NotImplementedError

    def on_stdout(self, line: str) -> None:
        raise NotImplementedError

    def on_stderr(self, line: str) -> None:
        pass

    def start(self) -> None:
        threading.Thread(target=self._run, name=f"deck-listen-{self.name}", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        proc = self._proc
        if proc and proc.poll() is None:
            # 让监听正常退出、取消订阅，不用 kill -9：先关 stdin（dws 视为退出信号），再发 SIGTERM。
            if getattr(proc, "stdin", None):
                try:
                    proc.stdin.close()
                except OSError:
                    pass
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()

    def _run(self) -> None:
        backoff = _BACKOFF_START
        while not self._stop.is_set():
            started = time.monotonic()
            self._listen_once()
            if self._stop.is_set():
                break
            if time.monotonic() - started > 120:
                backoff = _BACKOFF_START
            self._stop.wait(backoff)
            backoff = min(backoff * 2, _BACKOFF_MAX)

    def _listen_once(self) -> None:
        tail: deque[str] = deque(maxlen=5)
        try:
            # stdin 一直开着：dws 读到 stdin 结束就会退出，后台运行（nohup、launchd）时 stdin 是空的。
            proc = self._watcher._popen(
                self.argv(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, bufsize=1,
            )
        except OSError as error:
            self.error = f"启动 {self.name} 监听失败：{error}"
            return
        self._proc = proc

        def read_stderr() -> None:
            for line in proc.stderr:
                if line := line.strip():
                    tail.append(line)
                    self.on_stderr(line)

        reader = threading.Thread(target=read_stderr, daemon=True)
        reader.start()
        for line in proc.stdout:
            if line := line.strip():
                self.on_stdout(line)
        proc.wait()
        reader.join(timeout=2)
        self.connected = False
        if not self._stop.is_set():
            self.error = f"监听断开（退出码 {proc.returncode}）：{self.failure() or ' / '.join(tail) or '无输出'}"

    def failure(self) -> str | None:
        return None


class _DingTalkEvents(_Listener):
    """dws 按账号订阅全部群聊或全部单聊（两种不能合在一个进程里）；事件带会话 id，来了就同步那个会话。"""

    def __init__(self, watcher: Watcher, chat: str):
        super().__init__(watcher)
        self.name = f"dingtalk-{chat}"
        self._kind = "all-group" if chat == "group" else "all-direct"

    def argv(self) -> list[str]:
        return [self._watcher.config.tools["dws"], "event", "+listen-im", "--kind", self._kind,
                "--events", "message"]

    def on_stderr(self, line: str) -> None:
        if "[event] ready" in line:
            self.connected, self.error = True, None

    def on_stdout(self, line: str) -> None:
        try:
            item = json.loads(line)
        except ValueError:
            return
        if isinstance(item, dict):
            self.connected = True
            self._watcher.on_message("dingtalk", item.get("conversation_id"))


class _ChannelEvents(_Listener):
    """drlee 一个事件流覆盖账号下所有频道和私信；事件只当作「这个会话有变化」的信号，内容仍按同步读取。"""

    name = "channel"

    def __init__(self, watcher: Watcher):
        super().__init__(watcher)
        self._cursor: str | None = None
        # 出错时 drlee 在 stdout 打一份多行 JSON 再退出；事件行带消息正文，不进错误提示。
        self._report: list[str] = []

    def argv(self) -> list[str]:
        self._report = []
        argv = [self._watcher.config.tools["drlee"], "--json", "events", "watch",
                "--type", "message.*", "--type", "channel.read_updated"]
        # 进程重启时从上次的位置接着收，服务端回放期间漏掉的事件。
        return argv + ["--after", self._cursor] if self._cursor else argv

    def failure(self) -> str | None:
        try:
            return json.loads("".join(self._report))["error"]["message"]
        except (ValueError, TypeError, KeyError):
            return None

    def on_stdout(self, line: str) -> None:
        try:
            item = json.loads(line)
        except ValueError:
            item = None
        if not isinstance(item, dict):
            self._report.append(line)
            return
        self._cursor = item.get("cursor") or self._cursor
        if item.get("type") == "event":
            self.connected, self.error = True, None
            if item.get("event_type") == "channel.read_updated":
                # 事件不带读到的位置，从会话列表重读。
                self._watcher.refresh("channel")
            else:
                self._watcher.on_message("channel", (item.get("refs") or {}).get("channel_id"))
            return
        event = item.get("event")
        if event in ("session.started", "session.resumed"):
            # 没有续接位置的新连接接不上之前的消息，补一轮全量同步。
            if event == "session.started" and not self._cursor:
                self._watcher.catch_up()
            self.connected, self.error = True, None
        elif event == "session.reconnecting":
            self.connected = False
        elif event == "session.reset":
            self._watcher.catch_up()


_STREAMS: dict[str, Callable[[Watcher], _Listener]] = {
    "dingtalk:group": lambda watcher: _DingTalkEvents(watcher, "group"),
    "dingtalk:direct": lambda watcher: _DingTalkEvents(watcher, "direct"),
    "channel": _ChannelEvents,
}


def _stream_key(source: str, chat: str) -> str:
    return f"dingtalk:{chat}" if source == "dingtalk" else source
