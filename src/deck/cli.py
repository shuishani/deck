import argparse
import fcntl
import json
import os
import shutil
import signal
import sqlite3
import stat
import sys
import uuid
from datetime import datetime

from . import access, ai, assistant
from . import config as config_module
from .runner import ToolError
from .store import Store


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return args.run(args) or 0
    except (FileNotFoundError, ToolError, ValueError, LookupError, RuntimeError) as error:
        _emit(args, {"ok": False, "error": str(error)}, f"错误：{error}")
        return 1
    except sqlite3.IntegrityError:
        _emit(args, {"ok": False, "error": "记录已存在"}, "错误：记录已存在，不能重复添加")
        return 1


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="deck", description="个人项目与消息中枢")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出，供脚本和 agent 使用")
    sub = parser.add_subparsers(required=True, metavar="命令")

    p = sub.add_parser("init", help="初始化 ~/.deck 目录和配置文件")
    p.add_argument("--dws", help="dws 可执行文件路径")
    p.add_argument("--drlee", help="drlee 可执行文件路径")
    p.set_defaults(run=_init)

    ai_commands = sub.add_parser("ai", help="模型设置、管家和待审核草稿，不自动发送").add_subparsers(required=True)
    p = ai_commands.add_parser("configure", help="用 JSON 修改模型配置，密钥存在 macOS 钥匙串，这里只填条目名")
    p.add_argument("values")
    p.add_argument("--approve-endpoint", action="store_true", help="在本机批准当前接口地址；本机以外的地址都须批准后才能调用")
    p.set_defaults(run=_ai_configure)
    p = ai_commands.add_parser("ask", help="向管家提问（和网页上的管家是同一个对话）；修改和发送只列出，须在网页确认")
    p.add_argument("question")
    p.add_argument("--new", action="store_true", help="开始新一轮，不沿用之前的对话")
    p.set_defaults(run=_ai_ask)
    p = ai_commands.add_parser("draft", help="针对消息生成草稿，不发送或标记处理")
    p.add_argument("id", type=int)
    p.add_argument("--instruction", default="")
    p.set_defaults(run=_ai_draft)

    p = sub.add_parser("prune", help="删除超过保留期限的消息")
    p.set_defaults(run=_prune)

    p = sub.add_parser("watch", help="常驻监听（不启动看板）")
    p.set_defaults(run=_watch)

    p = sub.add_parser("serve", help="启动看板（默认同时常驻监听）")
    p.add_argument("--host", help="监听地址；局域网访问请用 0.0.0.0（默认读取配置，通常为 127.0.0.1）")
    p.add_argument("--port", type=int, help="端口（默认读取配置，通常为 8765）")
    p.add_argument("--no-watch", action="store_true", help="仅启动看板，不监听")
    p.set_defaults(run=_serve)

    access_cmd = sub.add_parser("access", help="看板访问设备管理").add_subparsers(
        required=True, metavar="操作")
    p = access_cmd.add_parser("setup", help="预览固定入口和单主机路由方案；不会发布路由")
    p.add_argument("url", help="统一使用的本机局域网 URL")
    p.add_argument("--yes", action="store_true", help="只保存固定入口；网络路由仍须单独确认执行")
    p.set_defaults(run=_access_setup)
    p = access_cmd.add_parser("link", help="生成一次性登录链接（10 分钟内有效）")
    p.add_argument("--url", help="仅为指定地址生成，例如中继地址")
    p.set_defaults(run=_access_link)
    access_cmd.add_parser("list", help="已登录的设备").set_defaults(run=_access_list)
    p = access_cmd.add_parser("revoke", help="移除设备（需重新配对才能使用）")
    p.add_argument("id", nargs="?", type=int)
    p.add_argument("--all", action="store_true", help="所有设备")
    p.set_defaults(run=_access_revoke)
    for name, disable in (("disable", True), ("enable", False)):
        p = access_cmd.add_parser(name, help="禁用设备（保留登录，可重新启用）" if disable else "重新启用设备")
        p.add_argument("id", type=int)
        p.set_defaults(run=_access_toggle, disable=disable)
    p = access_cmd.add_parser("password", help="设置本机密码（仅在本机用 127.0.0.1 打开时可用）")
    p.add_argument("--clear", action="store_true", help="清除本机密码")
    p.set_defaults(run=_access_password)

    p = sub.add_parser("call", help="按名称调用操作（与看板接口同一套），输出 JSON；不带名称时列出全部操作")
    p.add_argument("name", nargs="?", help="操作名，如 tasks.create")
    p.add_argument("params", nargs="?", default="{}", help="JSON 对象形式的参数")
    p.set_defaults(run=_call)

    p = sub.add_parser("mcp", help="以 MCP 服务运行（stdio），给 Claude Code、BaoCode 等 agent 调用")
    p.set_defaults(run=_mcp)
    return parser


# --- 命令 ---


def _init(args) -> None:
    base = config_module.home()
    path = config_module.init(base, args.dws, args.drlee)
    Store(config_module.load(base).db_path).close()
    _emit(args, {"ok": True, "home": str(base), "config": str(path)}, f"初始化完成：{path}")


def _json_values(text: str) -> dict:
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("设置须为 JSON 对象")
    return data


def _ai_configure(args) -> None:
    with _store() as (store, _):
        result = ai.configure(store, _json_values(args.values), approve_endpoint=args.approve_endpoint)
    _emit(args, {"settings": result}, "AI 设置已保存，未调用模型")


def _ai_ask(args) -> None:
    with _store() as (store, config):
        turns = store.assistant_turns()
        turn = assistant.discuss(store, config, args.question, uuid.uuid4().hex, turns[-1]["id"] if turns else None,
                                 restart=args.new)["turns"][-1]
    if turn["status"] != "done":
        raise ValueError(turn["error"] or "管家结果未知，请稍后用 deck call assistant.read 查看")
    pending = [a["summary"] for a in turn["result"]["actions"] if a["status"] == "pending"]
    _emit(args, turn, "\n".join([turn["result"]["answer"], *(f"待确认（请在网页上的管家里确认）：{s}" for s in pending)]))


def _ai_draft(args) -> None:
    with _store() as (store, config):
        result = ai.draft(store, config, args.id, args.instruction)
    _emit(args, result, "待审核草稿（尚未发送）：\n" + result["draft"])


def _prune(args) -> None:
    with _store() as (store, config):
        removed = store.prune(config.retention_days)
        store.audit("me", "message.prune", "*", {"days": config.retention_days}, f"removed {removed}")
    _emit(args, {"ok": True, "removed": removed},
          f"已删除 {removed} 条超过 {config.retention_days} 天的消息")


def _watch(args) -> None:
    from .watcher import Watcher

    _trim_logs()
    _interrupt_on_term()
    Watcher(config_module.load()).run_forever(lambda: print("deck 正在监听，按 Ctrl+C 退出", flush=True))


def _serve(args) -> None:
    from dataclasses import replace

    from .access import addresses
    from .server import make_server
    from .watcher import Watcher

    config = config_module.load()
    settings = replace(config.server, host=args.host or config.server.host,
                       port=args.port or config.server.port)
    config = replace(config, server=settings)
    _trim_logs()
    _interrupt_on_term()
    watcher = None if args.no_watch else Watcher(config)
    # 先占好端口再开监听：端口被占时直接报错退出，不留下 dws 监听进程。
    server = make_server(config, watcher)
    if watcher:
        try:
            watcher.start()
        except RuntimeError:
            server.server_close()
            raise
    code = None
    # 后台运行（launchd、nohup）时输出会写进日志文件，登录码不落盘。
    if sys.stdout.isatty():
        with _store() as (store, _):
            code, _ = access.create_pairing(store)
    print(_serve_banner(addresses(config), code, watching=bool(watcher)), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if watcher:
            watcher.stop()


def _serve_banner(known: list[dict], code: str | None, watching: bool) -> str:
    local = next(a["url"] for a in known if a["kind"] == "local")
    lines = ["deck 看板已启动" + ("" if watching else "（未启用监听）"),
             f"本机登录（10 分钟内有效，仅可使用一次）：{local}#/login?code={code}" if code
             else f"本机地址：{local}（后台运行不生成登录码；需要登录时运行 deck access link）"]
    others = [a for a in known if a["kind"] != "local"]
    if others:
        lines.append("其他设备可使用以下任一可访问的地址；登录码可在「设置 → 访问 → 添加设备」中获取，或运行 deck access link：")
        lines += [f"  {a['label']}{'' if a['secure'] else '（明文）'}：{a['url']}" for a in others]
    if any(not a["secure"] for a in others):
        lines.append("标记为「明文」的地址不加密，同一网络中的他人可能截获登录信息，建议优先使用 Tailscale 或 HTTPS 中继。")
    return "\n".join(lines)


_LOG_LIMIT = 1 << 20


def _trim_logs() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            _trim_log(stream, _LOG_LIMIT)
        except OSError as error:
            print(f"deck: 日志轮转失败，继续写入原文件：{error}", file=sys.stderr)


def _trim_log(stream, limit: int) -> None:
    """launchd 把输出接到日志文件且不轮转；启动时超过上限就把旧内容移到 .1（只保留一份）再清空。"""
    try:
        fd = stream.fileno()
    except (AttributeError, ValueError, OSError):
        return
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_size <= limit:
        return
    path = _fd_path(fd)
    if not path:
        return
    stream.flush()
    backup = os.open(path + ".1", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(backup, 0o600)
    with open(path, "rb") as source, os.fdopen(backup, "wb") as target:
        shutil.copyfileobj(source, target)
    os.ftruncate(fd, 0)
    os.lseek(fd, 0, os.SEEK_SET)


def _fd_path(fd: int) -> str | None:
    if hasattr(fcntl, "F_GETPATH"):
        return os.fsdecode(fcntl.fcntl(fd, fcntl.F_GETPATH, bytes(1024)).rstrip(b"\0"))
    link = f"/proc/self/fd/{fd}"
    return os.readlink(link) if os.path.exists(link) else None


def _access_setup(args) -> None:
    with _store() as (store, config):
        plan = access.pin_entry(store, config, args.url) if args.yes else access.entry_plan(config, args.url)
    _emit(args, {"saved": args.yes, **plan},
          f"{'已固定' if args.yes else '将固定'}入口：{plan['url']}\n"
          + "网络路由尚未修改；确认影响后才可执行：\n" + (plan["command"] or "现有路由未知，禁止执行")
          + "\n恢复原路由：\n" + (plan["rollback_command"] or "现有路由未知，无法生成恢复命令")
          + "\n" + "\n".join(plan["warnings"]))


def _access_link(args) -> None:
    from .access import addresses

    with _store() as (store, config):
        code, expires = access.create_pairing(store)
        store.audit("me", "access.pairing", "cli", {}, "ok")
    urls = [args.url if args.url.endswith("/") else args.url + "/"] if args.url else [
        a["url"] for a in addresses(config)]
    links = [f"{url}#/login?code={code}" for url in urls]
    _emit(args, {"code": code, "expires_at": expires.isoformat(timespec="seconds"), "links": links},
          f"登录码 {code}（{_local(expires.isoformat())} 前有效，仅可使用一次）\n" + "\n".join(links))


def _access_list(args) -> None:
    with _store() as (store, _):
        rows = access.sessions(store)
    _emit(args, _rows(rows), "\n".join(
        f"[{r['id']}] {'（已禁用）' if r['disabled_at'] else ''}{r['ip']}\t"
        f"最近 {_local(r['last_seen_at'])}\t{r['user_agent'][:60]}"
        for r in rows) or "暂无已登录设备")


def _access_toggle(args) -> None:
    with _store() as (store, _):
        if not access.set_disabled(store, args.id, args.disable):
            raise ValueError(f"设备 {args.id} 不存在")
    _emit(args, {"ok": True}, f"已{'禁用' if args.disable else '启用'}设备：[{args.id}]")


def _access_password(args) -> None:
    if args.clear:
        with _store() as (store, _):
            access.set_local_password(store, None)
        return _emit(args, {"ok": True}, "已清除本机密码")
    import getpass

    password = getpass.getpass(f"本机密码（至少 {access.PASSWORD_MIN} 位）：")
    if len(password) < access.PASSWORD_MIN:
        raise ValueError(f"密码至少 {access.PASSWORD_MIN} 位")
    if getpass.getpass("再输入一次：") != password:
        raise ValueError("两次输入不一致")
    with _store() as (store, _):
        access.set_local_password(store, password)
    _emit(args, {"ok": True}, "已设置本机密码；在本机用 http://127.0.0.1 打开 deck 时可用它登录")


def _access_revoke(args) -> None:
    if args.id is None and not args.all:
        raise ValueError("请指定设备编号，或使用 --all 移除全部设备")
    with _store() as (store, _):
        removed = access.revoke(store, None if args.all else args.id)
    if not removed:
        raise ValueError(f"设备 {args.id} 不存在")
    _emit(args, {"ok": True, "removed": removed}, f"已移除 {removed} 台设备")


def _interrupt_on_term() -> None:
    """被 kill / launchd 停掉时也走 Ctrl+C 的清理，让 dws 监听正常退订。"""

    def handler(*_):
        # 只响应第一次：uv 会把信号再转发一次，第二次会打断正在进行的清理。
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        raise KeyboardInterrupt

    # 后台启动的进程默认忽略 SIGINT，两个都显式接上。
    signal.signal(signal.SIGTERM, handler)
    signal.signal(signal.SIGINT, handler)


# --- 辅助 ---


class _store:
    def __enter__(self):
        self.config = config_module.load()
        self.store = Store(self.config.db_path)
        return self.store, self.config

    def __exit__(self, *_):
        self.store.close()


def _call(args) -> None:
    from . import api
    from .health import SourceHealth

    if not args.name:
        ops = [o for o in api.REGISTRY if not o.web_only]
        _emit(args, [{"name": o.name, "level": o.level, "summary": o.summary} for o in ops],
              "\n".join(f"{o.name:<20} {o.level:<5} {o.summary}" for o in ops))
        return
    item = api.find(args.name)
    if not item or item.web_only:
        raise LookupError(f"没有这个操作：{args.name}；运行 deck call 查看全部")
    try:
        params = json.loads(args.params)
    except json.JSONDecodeError:
        raise ValueError("参数须为 JSON 对象") from None
    if not isinstance(params, dict):
        raise ValueError("参数须为 JSON 对象")
    with _store() as (store, config):
        ctx = api.Context(store=store, config=config_module.current(config, store.setting("runtime_config")),
                          health=SourceHealth())
        try:
            result = item.handler(ctx, params)
        except api.ApiError as error:
            raise ValueError(str(error)) from None
    json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


def _mcp(args) -> None:
    from . import mcp

    mcp.serve()


def _emit(args, data, text: str) -> None:
    if getattr(args, "json", False):
        json.dump(data, sys.stdout, ensure_ascii=False, indent=2)
        sys.stdout.write("\n")
    else:
        print(text)


def _rows(rows) -> list[dict]:
    return [dict(r) for r in rows]


def _local(iso: str) -> str:
    return datetime.fromisoformat(iso).astimezone().strftime("%m-%d %H:%M")


if __name__ == "__main__":
    sys.exit(main())
