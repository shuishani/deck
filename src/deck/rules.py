"""需回复范围：只决定消息是否计入需回复，不改变消息采集和保存，也不管推送。
all 别人发的每条、mentions 仅 @我或回复我、keywords 命中关键词、off 不计入。"""

import json

from .labels import REPLY_SCOPES
DEFAULT = {"scope": "all", "keywords": []}
GROUP_DEFAULT = {"scope": "mentions", "keywords": []}


def decode(raw: str | None) -> dict:
    return {**DEFAULT, **(json.loads(raw) if raw else {})}


def validate(data: dict) -> dict:
    if set(data) - set(DEFAULT):
        raise ValueError("未知的需回复范围字段")
    result = {**DEFAULT, **data}
    if result["scope"] not in REPLY_SCOPES:
        raise ValueError("需回复范围须为 all / mentions / keywords / off")
    words = result["keywords"]
    if not isinstance(words, list) or len(words) > 100 or any(
        not isinstance(w, str) or not w.strip() or len(w) > 100 for w in words
    ):
        raise ValueError("关键词须为非空文本列表")
    result["keywords"] = list(dict.fromkeys(w.strip() for w in words))
    if result["scope"] == "keywords" and not result["keywords"]:
        raise ValueError("按关键词计入时，至少填写一个关键词")
    return result
