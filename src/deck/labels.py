"""取值和显示名称：键即合法取值，校验、命令行和管家的说明都用这一处。"""

# 会话四档，每档包含上一档：停止监听 < 仅监听 < AI 可读 < AI 回复（超时未回时管家可直接代答或追问）。
MODES = {"off": "停止监听", "listen": "仅监听", "ai": "AI 可读", "draft": "AI 回复"}
# 需回复范围：all 别人发的每条、mentions 仅 @我或回复我、keywords 命中关键词、off 不计入。
REPLY_SCOPES = {"all": "全部", "mentions": "仅 @我", "keywords": "关键词", "off": "不计入"}
TASK_STATUSES = {"todo": "待处理", "doing": "进行中", "review": "待审阅", "done": "已完成"}
# 任务优先级，从高到低。
PRIORITIES = {"urgent": "紧急", "high": "高", "medium": "中", "low": "低"}
TASK_FIELDS = {"title": "标题", "project": "项目", "status": "状态", "priority": "优先级", "due": "截止"}

# 钉钉个人群里的机器人名称：用于认出管家群，以及把机器人自己的消息标为 bot（不算未读和需回复）。
BOT_NAME = "deck管家"
