# deck 交接（2026-11-27）

新对话先读这份，再读 `docs/plan.md`。

## 项目

- 位置：`/Users/dip/Desktop/project/deck`。个人的消息和项目中枢：用 `tools/dws/dws` 拉钉钉，用 `drlee` 拉 channel。
- 技术：后端是 Python 标准库 + SQLite（`src/deck`），前端是 React 19 + Vite + Tailwind v4（`web`）。
- 运行：deck 由 launchd 常驻运行。改完用 `scripts/publish.sh --restart` 发布，脚本会自检。
- 截图：`scripts/ui-shots.sh [输出目录] [页面名]` 用演示数据截电脑和手机两种宽度，不碰 `~/.deck`。
- Git：远端 origin 是 `https://github.com/shuishani/deck.git`。2026-11-27 按用户要求清掉旧历史，仓库从唯一提交 `74c4ab5`（标签 `v0.1.0`）重新开始，本文“这次做完的”全部内容都在其中。旧历史备份在 `~/deck-old-history.bundle`。
  - 要提交，需要用户明确同意。
  - 另有对话也在改 deck 前端，提交前要先核对文件范围。

## 规则

- 改完、验证完直接发布，不用问。
- 发消息、改路由、数据保留、git 操作，都要先确认。
- 开发验证优先模拟；真实发送须先确认且仅限项目 `CLAUDE.md` 列出的两个群。名单只是开发约束，产品不区分「测试群／正式群」；标签、字段、选择器及差异化确认逻辑已移除。
- 不读 `channel/要求.txt` 和 secrets 目录，不打印登录码、token 或 Webhook。
- 不扩展聊天功能，已读以平台为准。
- 只跑和改动相关的测试（`uv run pytest -q tests/<相关文件>`；前端用 `pnpm run typecheck`、`lint`、`test`）。
- 数据库结构已合并为 v30 干净基线（`migrations.SCHEMA`）：新库直接建表，v29 的库执行一次 `_from_v29` 清理（去掉 `assistant_turns.scope/inputs`、`ai_calls.project`、旧迁移标记和 `removed_direct` 设置），更早的库拒绝打开、提示先用旧版升级。之后的变化只在 `STEPS` 末尾追加。

## 这次做完的

- **MCP**（`deck mcp`，`src/deck/mcp.py`）：
  - 是 stdio 服务，工具由操作注册表 `deck/api` 生成。
  - 发送、编辑、撤回各拆成 `*_preview` 和 `*_confirm` 两步，确认时要带匹配的群名；不再有 `kind` / `prod` 参数或按群类型增加的确认。新会话关联写操作尚未加入 MCP 写白名单，网页和 `deck call` 可用。
  - 2026-11-27 按现有范围定稿，不开放交给 agent。
- **登录**：修了同一设备反复生成新会话的问题。
  - 原因：`SimpleCookie` 遇到不规范的 cookie 会把后面的都丢掉。
  - 修法：手动解析 Cookie；重新登录时撤销旧会话；cookie 名字按端口区分。
- **钥匙串**（`src/deck/keychain.py`）：
  - 密钥统一放在钥匙串：`deck-ai`、`deck-notify-webhook`、`deck-notify-secret`。
  - 原因：launchd 启动的进程拿不到 shell 的环境变量。
- **AI**（`src/deck/ai.py`）：
  - 模型用 LiteLLM 上的 gpt-5.5。
  - 用量只统计、不设上限，单次输出上限 8192 token（最多 32768）。
  - 设置页重新设计过。AI 没配好时，界面上不显示 AI 入口（看 `config.ai_ready`）。
- **推送**（`src/deck/notify.py`，设置 → 提醒）：
  - 通用底层：`notify.deliver(kind, title, text)` 发到所有已配置的目标（钉钉「deck管家」机器人加签、通用 Webhook 按 JSON POST，地址都在钥匙串，`deck-notify-hook` 为 Webhook），每个目标单独记结果，失败不重试；后台事件用 `notify.announce`（关了自动推送、免打扰或没配目标就不推，结果记日志 `notify.event`）。
  - 不分级别：需回复按一组等待时间推送（`notify.wait`，默认上班 15、下班后 30 分钟）。
  - 工作时间是周一到周五 09:30–18:30。
  - 2026-11-27 起提醒**真实发送**：没配目标时不领取；全部成功 `sent`、有目标失败 `failed`、中途异常 `unknown`，都不重试，记在日志「提醒」分类。
  - 每日汇报已删除（迁移 `_drop_digests` 删掉预演表和汇报设置），提醒记录页也删了，统一在日志里看。
- **「超时」标记**：跟推送等待时间走（`notify.wait`），设成「不推送」时不标。
- **会话状态**：
  - `conversations.mode` 四档，每档包含上一档：`off` 停止监听、`listen` 仅监听（AI 不读）、`ai` AI 可读（AI 可读取，没有自动分级）、`draft` 自动起草。`ai.readable()` 对 `ai`、`draft` 为真。
  - `draft` 档：后台 `replies.Drafter` 为进入该档（`draft_since`）之后的需回复消息各起草一次，存 `reply_drafts`；失败或中断（`unknown`）不重试。界面「使用草稿」只填进输入框，发送仍走预览和确认。
  - `conversations.chat` 区分群聊 `group` 和单聊 `direct`。
  - 会话设置弹窗（`ConversationSettingsDialog`）一次保存档位、需回复范围和关联项目，后端为原子操作 `conversations.update`（CLI `deck call conversations.update`）。入口：聊天界面顶部、项目主页的关联会话列表、设置 → 会话。
- **接入会话（平台）与关联会话（项目）分开**：
  - 来源：钉钉 `+chat-list --types group,p2p`，channel 的 `channel list`（类型为 dm 的是单聊）。
  - 会话由新消息自动加入（`sync.refresh_chats` 按发现水位判断，默认 `listen`，群聊需回复仅 @我），不附项目；不想接收的在设置 → 会话列表多选，用 `conversations.bulk_mode` 批量停止监听。平台连接和全局监控只在设置 → 会话管理。
  - 项目侧从已接入会话搜索、多选关联：`projects.conversations` 原子替换本项目关联，保留其他项目关联；会话侧经 `conversations.update` 的 `projects` 原子替换，可为 0 到多个。CLI 用 `deck call projects.conversations` / `conversations.update`。旧 move / kind / mode / rules / projects 操作不留兼容。
  - 命名统一叫「会话」：操作、路径、命令行、返回字段（`conversations`、`conversation_id`、`conversation_name`、`watch.state`、`source_conversation`）、前端类型（`Conversation`、`OverviewConversation`、`ReplyScope`）都不再用 group。`chat` 的取值 `group`（群聊）/ `direct`（单聊）保留。
  - `overview.conversations` 是全局已接入会话及完整消息概况，每个会话只出现一次；`overview.projects[].conversations` 从同一列表按关联筛选，未关联会话也能展示最近消息、未读和待回复。
- **不做兼容**：改名或改结构时，旧链接、旧接口路径、旧后端兜底一律删掉。前端路由已不认 `#/projects/x/tasks`、`#/settings/log`、`#/inbox` 等旧地址；登录接口 404 不再当作已登录。
- **项目与模块边界（本轮已实现）**：项目是持续工作的上下文，会话是信息来源与回复渠道，任务负责推进；AI 是辅助能力，CLI / 网页 / MCP 共用业务规则。
  - 命令行只保留 `init`、`serve`、`watch`、`mcp`、`call`、`access`、`prune` 和 `ai configure / ask / draft`；其余业务操作（项目、会话、任务、消息、设置、日志）一律 `deck call <操作> '<JSON>'`，与网页、MCP 同一份操作注册表。
  - 项目主页只放项目背景、任务进展计数、消息概况和关联会话入口，删掉重复的消息处理列表与完整任务看板。任务和消息分别到同一模块按项目筛选，任务链接为 `#/tasks?project=`，手机也能切换筛选。
  - 项目设置独立为 `#/projects/<key>/settings`，项目名旁进入；编辑名称、仓库、项目背景，底部删除空项目。`ProjectDialog` 只用于新建。简称不允许修改。
  - 项目背景 `background` 默认空、最多 8000 字；网页 / `projects.update`（CLI 经 `deck call`）共用。起草（手动和后台自动起草，`ai.draft`）带会话关联的全部项目背景，没关联就不带；管家用 `list_projects` 工具自己查背景。用量只做全局统计，不按项目记。`deck ai ask` 就是助理，和网页同一个对话（`--new` 开始新一轮），待确认操作只能在网页确认；原来按项目或会话范围的一次性问答已删掉。
  - 管家对话（原「助理」，`src/deck/assistant.py`；后台管家 `butler.py` 的记录也显示在这里）只有一个对话（`assistant_turns` 的 scope 固定为 `global`；第 29 步删掉了任务助理表和按范围的旧对话，上线时都是 0 行）。模型走 OpenAI 兼容的 tools，`ai.complete` 一次调用一次记账，一轮最多 8 次调用；读工具只返回 AI 可读会话的正文；`propose_*` 只记下待确认操作（每轮最多 5 个），`assistant.act`（web_only）确认后才执行，先把状态占为 running 防重复，任务被改过则失败，发送走 `sending.preview` + `sending.confirm`。历史只回放问答和操作结果，不回放查询结果。
  - 设置 → AI 管理模型、用量统计和 AI 总开关，并汇总「AI 可读 N 个会话」，链接到设置 → 会话；不再逐个修改会话档位。全局 AI 关闭或未配置时，提示会话的 AI 档位暂不生效。
  - 项目主页和项目设置的「关联会话」打开同一选择器；项目主页列出关联会话，可进入消息或打开会话设置。项目设置不放跳转到全局设置的入口。
  - 已接入会话的列表统一用 `ConversationFilterBar`（搜索、项目含「未关联」、平台）：消息页、设置 → 会话、项目关联选择器。界面说明文字从简，一句说清一件事；文字字号不小于 13px（`fs10` 只用于图标内的字）。
  - 项目与会话多对多，`project_conversations` 是唯一关联来源。会话解除关联只删对应关系，不删消息、不停监听、不搬已有任务；「移除会话」仍是停止同步并删除本地消息的独立确认操作，需要时可重新接入。
  - 任务仍明确单项目；转任务的默认项目只有一条规则（`actions.default_project`，前端 `projectLinks.taskProject` 同规则）：明确指定且已关联的优先，否则唯一关联，否则留空供选择。AI 建任务只能选来源会话关联的项目。
  - 按项目看一律关联即算：时间线、搜索、需回复、项目页计数都包含关联了该项目的会话（含同时关联多个项目的）；全局需回复每个会话一项，处理一次各处一起消失。写关联只有 `store.relink` 一个原语，`conversations.update`（按会话加上 / 去掉）和 `projects.conversations`（按项目整组替换）都走它。概况的 `projects` 只给项目自身，项目关联的会话由前端按会话的 `projects` 筛（`useProjectConversations`）。
- **概念收敛（2026-11-17，第 19 版）**：
  - 一个会话只有三项设置：接收与 AI（四档）、需回复范围（`rules.scope`：all / mentions / keywords / off，界面「全部 / 仅 @我 / 关键词 / 不计入」）、关联项目。
  - 免打扰从会话规则移到全局推送设置（`notify.quiet_start/quiet_end`，`notify.quiet()`）：只拦提醒推送，结束后仍未处理的照常推送；不影响需回复。
  - 迁移第 19 步 `_conversation_naming`：`reply` → `draft`、`reply_since` → `draft_since`、`upload.conv_group` → `conversation`；去掉会话规则里的安静时段和 `classification_enabled`；任务来源、发送操作、日报、审计、助理历史里的 `group*` 字段改名，审计动作 `group.*` → `conversation.*`。旧版二进制不能直接打开第 19 版库。
  - 时间线（含按项目、around 定位）和 `messages.get` 的需回复标记都按全局待处理给出，共享会话不丢标记。
  - 同一 deck 目录只允许一个监听进程（`~/.deck/watch.lock` 文件锁）：`deck serve` 已在运行时，再开 `deck watch` 或第二个 `deck serve` 会报错退出，避免重复开平台监听、互相把正在起草的回复标为结果未知。调试看板用 `deck serve --no-watch`。
- **平台已读同步**（用户选的方案 A）：在平台上读过的消息移出「需回复」。
  - channel 看 `last_read_message_created_at`；钉钉看 `unreadPoint`，最近 n 条以外的都算已读。
  - 记在 `conversations.seen_at`。
  - 疑似问题已删除（关键词猜测误报多）：需回复只按回复范围判断，群聊「全部」即每条都算；迁移 `_drop_issues` 把旧的群聊「全部」（实际只算 @我和疑似问题）改为「仅 @我」。群聊默认范围在 `store.add_conversation` 里写入。
  - deck 里看过记在 `conversations.viewed_at`（`messages.viewed`），只清未读、不动需回复和平台已读；会话行未读里有需回复的为红色（`unread_awaiting`），左侧「消息」合计红色的未读。新会话第一次补拉不全（拉满一页或丢掉了 3 天前的）时记 `conversations.history_from`，平台读到的位置早于它就显示「N+」（`unread_more`）。
- **机器人消息**：channel 的 agent、拍档代发（`ai_assisted` 且 automatic），以及钉钉的 `messageAiSendFlag`，都记成 `messages.bot = 1`。这类消息不算未读、不进「需回复」。
- **删掉的「不提醒的发送人」（`ignore_senders`）**：
  - 钉钉通知机器人 `management-x-dev` 没有机器人标记，只出现在测试群里。
  - 改成把测试群 `management-x-dev-TEST` 的需回复范围设为「不计入」（`scope = off`）。
  - 以后遇到认不出的通知机器人，也这样处理它所在的群。
- **设置页**：改成 会话 / 提醒 / AI / 访问 四页。
  - 会话：全局平台卡片（channel 卡片上直接填拉取间隔，单位分钟）、已接入会话的单一列表（群聊和单聊不分两套流程，支持未关联筛选）、消息保留。
  - 提醒：推送等待时间和工作时间、推送到钉钉。
  - 访问：访问地址、已登录设备。
- **配置文件**：`~/.deck/config.toml` 里已不用的 `reply_reminder_hours` 和 `ignore_senders` 删掉了。

## 本轮验证与发布

- 本轮主代理复跑相关后端 12 个测试文件，196 项通过；前端相关 21 项测试通过，typecheck、lint 和分包构建通过。子代理另跑过后端全量 295 项，全部通过；后续仍只跑相关测试。模型使用假响应，未调用真实付费模型，未发送真实消息。
- 使用 `scripts/ui-shots.sh` 的隔离演示库核对电脑、390px 手机与 320px 窄屏，覆盖会话多项目关联、取消不删消息、不重复同步、未关联会话概况与筛选、统一发送预览、项目背景与 AI 权限，以及原有项目和会话设置流程。演示中的王芳同时关联 mx / ops，trial 是空测试项目。
- 真实库已做一致性备份，隔离副本从 17 升级 18 后，原有 20 张表记录数均不变、原归属完整转为关联，完整性与外键检查通过。已运行 `scripts/publish.sh --restart`，本机与固定入口返回 200、服务稳定、钉钉监听进程 1 个，自检通过。发布后另以只读连接核对：真实库第 18 版、旧列已移除、原会话/消息/任务编号全部保留、原关联完整、外键检查通过。
- **数据库回滚边界**：第 19 版改了列名，旧二进制不能直接用新库；仅回滚安装包不足以恢复。第 19 版发布前的快照在 `~/.deck/releases/before-conversation-naming-diTcMP/deck.db`（目录 0700、文件 0600），更早的快照已按用户确认删除。如需恢复旧库，先保留升级后库的备份，并确认数据恢复范围，避免丢失升级后的新记录。
- **发布与 MCP**：各会话拉起的 `deck mcp` 不归 launchd 管。`scripts/publish.sh --restart` 自检通过后会结束安装前就在运行的 `deck mcp`，打开着的会话需在 `/mcp` 中重连 deck。

## 接下来要做的

1. **项目模块收敛已完成**，以“这次做完的”中的项目边界为准。旧的多块占位、项目内重复看板和项目独立 AI 总开关方案不再沿用。
2. **管家、交给 agent 与审阅闭环已上线（2026-11-27～28，数据库 v33）**：
   - 后台管家（`butler.py`）：超时需回复支持 `none / reply / clarify / attach / create` 五类分诊，代答与追问只存草稿并推送、不自动发；挂到已有任务时自动续传空闲的 agent（运行中则在本轮收尾后自动续跑）；钉钉管家群按机器人名 `deck管家` 自动认出，支持对话、确认/取消操作以及「允许 / 拒绝」agent 权限。
   - 交给 agent（`agents.py`、`permission_hook.py`）：每次运行用独立 `--settings` 挂上 `PermissionRequest` hook（不改 `~/.claude/settings.json`），阻塞权限请求经 `notify.urgent` 直发（不受免打扰拦截）；支持随时手动停止、按客观 git diff 分级 L0–L3 与敏感路径提示、任务详情与管家群里看 diff / 带意见打回重跑 / 二次确认本地合并 / 清理 worktree，跑完自动起草回群进展。
   - 汇总与查询（`reports.py`、`actions.py`）：支持每周项目汇总（`projects.weekly`）、发版更新说明素材（`projects.release_notes`）以及按提出人（`sender_id` / 姓名）筛选任务。
   - 后续：真实跑稳 1～2 周后，再评估放开「自动起草」档直接发送与 L0 自动部署。
3. **MCP 已定稿（2026-11-27）**，开放范围见项目 `CLAUDE.md`。工具名已改为 `conversations_*`，外部客户端按旧名配置的需同步。

## 本机问题（只告诉了用户，没处理）

- `com.dip.local-gateway`（127.0.0.1:15722）起不来，原因是缺 `~/.local-gateway/server.mjs`。
- `com.dip.env-litellm-key.plist` 里有明文的云端密钥。
