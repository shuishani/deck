"""提醒设置。推送目标（机器人、Webhook）只能在电脑本机改。"""
from http import HTTPStatus

from .. import access, notify
from . import ApiError, op


@op("notify.settings", "GET", r"/api/notify", "read", "推送：开关、等待多久推送（上班 / 下班后）、工作时间、免打扰、钉钉机器人和通用 Webhook 是否已配置")
def get_settings(ctx, args):
    return {"settings": _settings(ctx, notify.settings(ctx.store))}


def _settings(ctx, values: dict) -> dict:
    """附上本机地址：机器人只能在那里改。"""
    return {**values, "local_url": access.local_url(ctx.config)}


@op("notify.configure", "POST", r"/api/notify", "write", "修改推送开关、等待时间 wait {work, off}（分钟，null 不推送）、工作时间和免打扰")
def configure(ctx, args):
    return {"settings": _settings(ctx, notify.configure(ctx.store, args))}


@op("notify.webhook", "POST", r"/api/notify/webhook", "write", "保存钉钉机器人 Webhook 和加签密钥（仅本机）",
    web_only=True)
def set_webhook(ctx, args):
    _local_only(ctx, "机器人地址")
    return {"settings": _settings(ctx, notify.set_webhook(ctx.store, str(args.get("url", "")), str(args.get("secret", ""))))}


@op("notify.hook", "POST", r"/api/notify/hook", "write", "保存通用 Webhook（通知按 JSON POST 发出），url 为空即移除（仅本机）",
    web_only=True)
def set_hook(ctx, args):
    _local_only(ctx, "Webhook")
    return {"settings": _settings(ctx, notify.set_hook(ctx.store, str(args.get("url", ""))))}


def _local_only(ctx, what: str) -> None:
    if not ctx.http.is_local():
        raise ApiError(HTTPStatus.FORBIDDEN, f"{what}只能在运行 deck 的电脑上打开 {access.local_url(ctx.config)} 修改")


@op("notify.test", "POST", r"/api/notify/test", "write", "向所有已配置的推送目标发一条测试消息")
def test(ctx, args):
    notify.test(ctx.store)
    return {"ok": True}
