"""取值和显示名称：键即合法取值，校验、命令行和助理的说明都用这一处。"""

# 会话四档，每档包含上一档：停止监听 < 仅监听 < AI 分析 < 自动起草（AI 起草，用户确认后才发送）。
MODES = {"off": "停止监听", "listen": "仅监听", "ai": "AI 分析", "draft": "自动起草"}
# 需回复范围：all 别人发的每条、mentions 仅 @我或回复我、keywords 命中关键词、off 不计入。
REPLY_SCOPES = {"all": "全部", "mentions": "仅 @我", "keywords": "关键词", "off": "不计入"}
TASK_STATUSES = {"todo": "待处理", "doing": "进行中", "review": "待审阅", "done": "已完成"}
# 任务优先级，从高到低。
PRIORITIES = {"urgent": "紧急", "high": "高", "medium": "中", "low": "低"}
TASK_FIELDS = {"title": "标题", "project": "项目", "status": "状态", "priority": "优先级", "due": "截止"}
