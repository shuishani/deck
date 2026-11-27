"""推送：设置、推送目标（钉钉机器人、通用 Webhook，地址存在钥匙串里）和发送。什么时候推由后台按这里的规则决定。"""
import base64
import hashlib
import hmac
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

from . import keychain
from .store import Store

WEBHOOK_ITEM = "deck-notify-webhook"
SECRET_ITEM = "deck-notify-secret"
# 通用 Webhook：同一份通知按 JSON POST 出去，Bot 或其他服务都能接。
HOOK_ITEM = "deck-notify-hook"
_WEBHOOK = re.compile(r"https://oapi\.dingtalk\.com/robot/send\?access_token=[A-Za-z0-9]+")
_HOOK = re.compile(r"https?://[^\s/]+(/\S*)?")
# 需处理的消息在上班时间、下班后多少分钟没读也没回就推送；None 表示不推送。
DEFAULTS = {
    "enabled": True,
    "wait": {"work": 15, "off": 30},
    "work_days": [1, 2, 3, 4, 5], "work_start": "09:30", "work_end": "18:30",
    # 免打扰：这段时间不推送提醒，结束后仍未处理的照常推送；不影响需回复。
    "quiet_start": None, "quiet_end": None,
}
_CLOCK = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")


def policy(store: Store) -> dict:
    """提醒规则，不访问钥匙串或外部服务。"""
    stored = store.setting("notify")
    values = {k: stored.get(k, v) for k, v in DEFAULTS.items()}
    values["wait"] = {**DEFAULTS["wait"], **values["wait"]}
    return values


def settings(store: Store) -> dict:
    """推送设置，加上钥匙串里配了哪些推送目标（不返回地址和密钥本身）。"""
    return {**policy(store), "webhook": bool(keychain.read(WEBHOOK_ITEM)), "signed": bool(keychain.read(SECRET_ITEM)),
            "hook": bool(keychain.read(HOOK_ITEM))}


def wait(store: Store, now: datetime) -> int | None:
    """此刻（按上班时间 / 下班后）没处理多少分钟就推送；None 表示不推送。"""
    values = policy(store)
    local = now.astimezone()
    work = (local.isoweekday() in values["work_days"]
            and values["work_start"] <= local.strftime("%H:%M") < values["work_end"])
    return values["wait"]["work" if work else "off"]


def quiet(store: Store, now: datetime) -> bool:
    values = policy(store)
    start, end = values["quiet_start"], values["quiet_end"]
    if start is None:
        return False
    clock = now.astimezone().strftime("%H:%M")
    return start <= clock < end if start < end else clock >= start or clock < end


def configure(store: Store, data: dict) -> dict:
    if set(data) - set(DEFAULTS):
        raise ValueError("未知的推送设置")
    values = policy(store)
    if "wait" in data:
        rule = data["wait"]
        if not isinstance(rule, dict) or set(rule) - {"work", "off"}:
            raise ValueError("等待时间只能设置 work 和 off")
        for value in rule.values():
            if value is not None and (type(value) is not int or not 0 <= value <= 1440):
                raise ValueError("推送等待时间须为 0～1440 分钟，不推送填 null")
        values["wait"] = {**values["wait"], **rule}
    if "enabled" in data:
        if type(data["enabled"]) is not bool:
            raise ValueError("enabled 须为布尔值")
        values["enabled"] = data["enabled"]
    for key in ("work_start", "work_end"):
        if key in data:
            if not isinstance(data[key], str) or not _CLOCK.fullmatch(data[key]):
                raise ValueError("时间须为 HH:MM")
            values[key] = data[key]
    for key in ("quiet_start", "quiet_end"):
        if key in data:
            if data[key] is not None and (not isinstance(data[key], str) or not _CLOCK.fullmatch(data[key])):
                raise ValueError("免打扰时间须为 HH:MM，不设置填 null")
            values[key] = data[key]
    if (values["quiet_start"] is None) != (values["quiet_end"] is None):
        raise ValueError("免打扰的开始和结束时间须同时填写")
    if "work_days" in data:
        days = data["work_days"]
        if not isinstance(days, list) or any(type(d) is not int or not 1 <= d <= 7 for d in days):
            raise ValueError("工作日须为 1～7（周一到周日）的列表")
        values["work_days"] = sorted(set(days))
    if values["work_start"] >= values["work_end"]:
        raise ValueError("下班时间须晚于上班时间")
    store.set_setting("notify", values)
    store.audit("me", "notify.settings", "notify", {"fields": sorted(data)}, "ok")
    return settings(store)


def set_webhook(store: Store, url: str, secret: str) -> dict:
    url, secret = url.strip(), secret.strip()
    if not _WEBHOOK.fullmatch(url):
        raise ValueError("Webhook 须为钉钉自定义机器人地址：https://oapi.dingtalk.com/robot/send?access_token=…")
    if secret and not re.fullmatch(r"SEC[0-9a-f]{20,}", secret):
        raise ValueError("加签密钥须以 SEC 开头")
    keychain.write(WEBHOOK_ITEM, url)
    if secret:
        keychain.write(SECRET_ITEM, secret)
    store.audit("me", "notify.webhook", "notify", {"signed": bool(secret)}, "ok")
    return settings(store)


def set_hook(store: Store, url: str) -> dict:
    """保存通用 Webhook；传空地址即移除。"""
    url = url.strip()
    if url and not _HOOK.fullmatch(url):
        raise ValueError("Webhook 须为 http:// 或 https:// 开头的地址")
    if url:
        keychain.write(HOOK_ITEM, url)
    else:
        keychain.delete(HOOK_ITEM)
    store.audit("me", "notify.hook", "notify", {"removed": not url}, "ok")
    return settings(store)


def _post(url: str, body: dict, check) -> None:
    request = urllib.request.Request(url, data=json.dumps(body, ensure_ascii=False).encode(),
                                     headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            check(response.read())
    except urllib.error.HTTPError as error:
        raise ValueError(f"对方返回 HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ValueError("连接失败，请检查网络") from None


def _dingtalk(url: str, title: str, text: str) -> None:
    secret = keychain.read(SECRET_ITEM)
    if secret:
        stamp = str(round(time.time() * 1000))
        digest = hmac.new(secret.encode(), f"{stamp}\n{secret}".encode(), hashlib.sha256).digest()
        url += f"&timestamp={stamp}&sign={urllib.parse.quote_plus(base64.b64encode(digest))}"

    def check(raw: bytes) -> None:
        try:
            result = json.loads(raw)
        except json.JSONDecodeError:
            raise ValueError("钉钉返回格式无效") from None
        if result.get("errcode") != 0:
            raise ValueError(f"钉钉拒绝了这条消息：{result.get('errmsg', '未知原因')}")
    _post(url, {"msgtype": "markdown", "markdown": {"title": title, "text": text}}, check)


def targets() -> dict[str, str]:
    """已配置的推送目标：名称 → 地址。"""
    found = {"钉钉": keychain.read(WEBHOOK_ITEM), "Webhook": keychain.read(HOOK_ITEM)}
    return {name: url for name, url in found.items() if url}


def deliver(kind: str, title: str, text: str) -> dict[str, str | None]:
    """把一条通知发到所有已配置的目标，返回 目标 → 失败原因（成功为 None）；不重试。text 为 Markdown。"""
    found = targets()
    if not found:
        raise ValueError("还没有配置推送目标")
    results: dict[str, str | None] = {}
    for name, url in found.items():
        try:
            if name == "钉钉":
                _dingtalk(url, title, text)
            else:
                _post(url, {"kind": kind, "title": title, "text": text}, lambda _raw: None)
            results[name] = None
        except ValueError as error:
            results[name] = str(error)
    return results


def failures(results: dict[str, str | None]) -> str | None:
    """各目标的失败原因合成一句；全部成功为 None。"""
    failed = [f"{name}：{error}" for name, error in results.items() if error]
    return "；".join(failed) or None


def announce(store: Store, kind: str, title: str, text: str) -> None:
    """后台事件（管家建任务、agent 跑完）的通知：关了自动推送、免打扰时段或没配目标时不推；失败记日志，不重试。"""
    if not policy(store)["enabled"] or quiet(store, datetime.now().astimezone()) or not targets():
        return
    urgent(store, kind, title, text)


def urgent(store: Store, kind: str, title: str, text: str) -> None:
    """阻塞中的实时通知（如 agent 请求授权）：不受自动推送开关和免打扰拦截，避免运行静默卡死。"""
    if not targets():
        return
    try:
        error = failures(deliver(kind, title, text))
    except Exception as failure:  # noqa: BLE001 - 结果可能已生效，只记类型，不重发。
        error = f"发送结果未知（{type(failure).__name__}）"
    store.audit("me", "notify.event", kind, {"title": title}, f"error: {error}" if error else "ok")


def reply(text: str) -> None:
    """管家在钉钉群里回你的话：只发钉钉机器人；是你刚问的，不受自动推送开关和免打扰限制。text 为 Markdown。"""
    url = keychain.read(WEBHOOK_ITEM)
    if not url:
        raise ValueError("还没有配置钉钉机器人")
    _dingtalk(url, "deck 管家", text)


def origin(row) -> str:
    """推送里写消息从哪来：群聊「群名 · 发送人」；单聊的会话名就是对方，只写一次。"""
    conversation, sender = escape(row["conversation_name"], 80), escape(row["sender_name"], 80)
    return conversation if row["chat"] == "direct" or conversation == sender else f"{conversation} · {sender}"


def waited(minutes: int) -> str:
    """等了多久：超过一小时写小时，超过一天写天。"""
    if minutes < 60:
        return f"{minutes} 分钟"
    hours, rest = divmod(minutes, 60)
    if hours < 24:
        return f"{hours} 小时" + (f" {rest} 分钟" if rest else "")
    days, hours = divmod(hours, 24)
    return f"{days} 天" + (f" {hours} 小时" if hours else "")


def escape(text: str, limit: int = 500) -> str:
    """消息原文放进 Markdown 推送：压成一行、截断，转义标记符号，@ 换成全角免得真的 @ 人。"""
    text = " ".join(text.split())
    text = text[:limit] + ("…" if len(text) > limit else "")
    return re.sub(r"([\\`*_{}\[\]()<>#+.!|])", r"\\\1", text).replace("@", "＠")


def test(store: Store) -> None:
    try:
        error = failures(deliver("test", "deck 测试", "通知渠道测试：收到这条，说明提醒能发到这里。"))
        if error:
            raise ValueError(error)
    except ValueError as error:
        store.audit("me", "notify.test", "notify", {}, f"error: {error}")
        raise
    store.audit("me", "notify.test", "notify", {}, "ok")
