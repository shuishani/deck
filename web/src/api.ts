export type Source = 'dingtalk' | 'channel'
export type TaskStatus = 'todo' | 'doing' | 'review' | 'done'
/** 任务优先级 */
export type Level = 'urgent' | 'high' | 'medium' | 'low'

export interface TaskSource {
  conversation_id: number
  conversation_name: string
  message_id: number
  sender_name: string
  text: string
}

export interface Task {
  id: number
  title: string
  description: string
  /** 人工保存的处理记录；保存不改变任务状态 */
  resolution: string
  project: string | null
  status: TaskStatus
  priority: Level
  due: string | null
  source: TaskSource | null
  created_by: 'me' | 'ai'
  created_at: string
  updated_at: string
  message_count: number
}

/** 任务交给 agent（Claude Code）的一次运行：在项目仓库的新分支和独立 worktree 里改代码并提交 */
export interface AgentRun {
  id: number
  status: 'starting' | 'running' | 'done' | 'failed' | 'unknown'
  branch: string | null
  worktree: string | null
  commits: number | null
  /** agent 最后的说明 */
  summary: string | null
  error: string | null
  created_by: 'me' | 'ai'
  started_at: string
  finished_at: string | null
}

export interface AgentRisk {
  level: 'L0' | 'L1' | 'L2' | 'L3'
  label: string
  reasons: string[]
  files: number
  added: number
  deleted: number
  sensitive_files: string[]
}

export interface AgentDiff {
  branch: string | null
  worktree_exists: boolean
  commits: string[]
  sensitive_files: string[]
  risk: AgentRisk | null
  stat: string
  patch: string
  truncated: boolean
}

export type TaskInput = Partial<Pick<Task, 'title' | 'description' | 'resolution' | 'project' | 'status' | 'priority' | 'due'>> & {
  source_message_id?: number
}

export interface WatchState {
  /** off：会话已停止监听 */
  state: 'realtime' | 'poll' | 'paused' | 'off'
  last_sync_at: string | null
  error: string | null
}

interface LastMessage {
  sender_name: string
  is_me: boolean
  text: string
  sent_at: string
}

/** 全局会话（平台上有新消息时自动加入）：完整设置加消息概况；projects 为关联的项目，可为空或多个。 */
export interface OverviewConversation extends Conversation {
  /** 有需回复（每个会话最多一项） */
  awaiting: boolean
  /** 平台上没读、deck 里也没看过的条数 */
  unread_count: number
  /** 平台上还有更早的未读没拉到本地，显示为「N+」 */
  unread_more: boolean
  /** 本地第一条未读的消息编号；打开会话时定位到这里 */
  unread_from: number | null
  /** 未读里有需回复的 */
  unread_awaiting: boolean
  last_message: LastMessage | null
}

export interface Message {
  id: number
  conversation_id: number
  conversation_name: string
  source: Source
  sender_name: string
  is_me: boolean
  text: string
  sent_at: string
  reply_to: string | null
  remote_id: string
  attachments: Attachment[]
  /** 在等我回（需回复） */
  awaiting: boolean
  handled: boolean
  quote: Quote | null
  retracted: boolean
  edited: boolean
  /** 以 AI 身份发出（deck 本地记录） */
  ai: boolean
  /** 由这条消息转成的任务；附件、搜索等接口可能不带 */
  tasks?: { id: number; title: string; status: TaskStatus }[]
  /** 管家或 agent 生成的回复草稿：默认仅需回复且会话 AI 可读时给出；unknown 为起草中断、结果未知 */
  reply_draft?: { status: 'running' | 'done' | 'failed' | 'unknown'; text: string | null; error: string | null } | null
}

export type Quote =
  | { found: true; id: number | null; sender_name: string; is_me: boolean; text: string }
  | { found: false }

export interface Attachment {
  kind: 'image' | 'voice' | 'video' | 'file'
  name: string
  mime: string
  size: number | null
  width: number | null
  height: number | null
  duration_ms: number | null
  transcript: string | null
  transcribing: boolean
}

/** 一个会话的需回复，一起处理；messages 从旧到新。 */
export interface AttentionThread {
  conversation_id: number
  conversation_name: string
  source: Source
  /** 按最早一条算 */
  waiting_minutes: number
  overdue: boolean
  messages: Message[]
}

export interface Project {
  key: string
  name: string
  repo: string | null
  background: string
  agent_commands: string
}

export interface Conversation {
  id: number
  /** 关联的项目 key；可以为空，也可以多个。关联不影响监听和消息。 */
  projects: string[]
  source: Source
  name: string
  remote_id: string
  added_at: string
  rules: ReplyScope
  watch: WatchState
  mode: ConversationMode
  chat: 'group' | 'direct'
}

/** 四档，每档包含上一档：off 停止监听、listen 仅监听、ai AI 可读、draft AI 回复（超时未回可直接代答或追问） */
export type ConversationMode = 'off' | 'listen' | 'ai' | 'draft'
/** 会话设置一次保存，只改传入的项。 */
/** 一个或多个会话一次保存，只改传入的项；link / unlink 加上或去掉关联项目。 */
export type ConversationInput = Partial<{ mode: ConversationMode; rules: ReplyScope; link: string[]; unlink: string[] }>
/** 消息多少分钟没读也没回就推送；null 不推送。work 上班时间，off 下班后。 */
export type NotifyRule = { work: number | null; off: number | null }

export interface NotifySettings {
  enabled: boolean
  /** 需处理的消息等多久推送 */
  wait: NotifyRule
  /** 1 周一 … 7 周日 */
  work_days: number[]
  work_start: string
  work_end: string
  /** 免打扰：这段时间不推送提醒，结束后仍未处理的照常推送；不影响需回复 */
  quiet_start: string | null
  quiet_end: string | null
  /** 运行 deck 的电脑上的本机地址：推送目标只能在那里改 */
  local_url: string
  /** 钥匙串里有没有钉钉机器人 Webhook / 加签密钥 */
  webhook: boolean
  signed: boolean
  /** 钥匙串里有没有通用 Webhook */
  hook: boolean
}
export type NotifyInput = Omit<NotifySettings, 'webhook' | 'signed' | 'hook' | 'local_url'>

interface SyncResult {
  id: number
  name: string
  added: number
  error: string | null
}

export interface LogEntry {
  id: number
  at: string
  actor: 'me' | 'ai'
  /** 我以 AI 身份发送（不是 AI 自动执行）。 */
  as_ai: boolean
  /** 从哪个入口发起：web、cli、mcp、watcher；旧记录为 null。 */
  via: string | null
  action: string
  label: string
  category: string | null
  status: 'ok' | 'error'
  outcome: string
  result: string
  target: string
  object: { kind: 'conversation' | 'task' | 'project' | 'source' | 'device' | 'none'; id: number | string | null; label: string }
  detail: Record<string, unknown>
}

export interface LogQuery {
  category?: string
  failed?: boolean
  actor?: 'me' | 'ai'
  q?: string
  since?: string
  before?: number
  noise?: boolean
}

export interface Config {
  ai_prefix: string
  marks_ai: string[]
  retention_days: number
  sources: Source[]
  /** config.toml 里的默认值；overridden 是网页或 CLI 改过的字段。 */
  defaults: Partial<SettingsInput>
  overridden: (keyof SettingsInput)[]
  /** AI 已开启且配置完整；否则不显示 AI 入口 */
  ai_ready: boolean
}

type SettingsInput = Pick<Config, 'ai_prefix' | 'retention_days'>

/** 需回复范围：只决定消息是否计入需回复，不影响消息同步和推送 */
export interface ReplyScope {
  scope: 'all' | 'mentions' | 'keywords' | 'off'
  keywords: string[]
}

/** 各类数据的版本：内容变了才变。health 是监听状态（暂停、出错、实时/轮询）。 */
export interface VersionParts {
  messages: string
  conversations: string
  tasks: string
  config: string
  assistant: string
  health: string
}

export interface SourceHealth {
  available: boolean
  version: string | null
  account: string | null
  expires_at: string | null
  auth_state: 'configured' | 'missing' | 'needs_login' | 'unknown'
  error: string | null
  checked_at: string
}

interface SendResult {
  operation_id: string
  status: 'sending' | 'sent' | 'failed' | 'unknown'
  sent: boolean
  message_id: number | null
  sync_error: string | null
  error?: string
}

export interface Preview {
  operation_id?: string
  expires_at?: string
  conversation: string
  source: Source
  notice: string | null
  text: string
  attachments?: PublicAttachment[]
}

/** 上传后暂存在本地的附件；发送前不会离开 deck。 */
export interface PublicAttachment {
  id: string
  name: string
  size: number
  mime: string
  kind: 'image' | 'file'
}

export interface SourceCapability {
  send_text: boolean
  send_images: boolean
  send_files: boolean
  reply: boolean
  reply_attachments?: boolean
  edit: boolean
  retract: boolean
  max_attachment_bytes: number
  max_files: number
}

type Capabilities = Record<Source, SourceCapability>

interface AiUsage {
  input_tokens: number
  output_tokens: number
}

export interface AiSettings {
  enabled: boolean
  provider: 'openai-compatible'
  base_url: string
  model: string
  /** macOS 钥匙串条目名；密钥本身不经过浏览器 */
  api_key_keychain: string
  max_output_tokens: number
  butler_auto_triage: boolean
  butler_auto_agent: boolean
  butler_prompt: string
  configured: boolean
  /** 本机地址自动批准；其他地址须在电脑上用 CLI 批准 */
  endpoint_approved: boolean
  /** 本月用量，只做统计 */
  usage: AiUsage & { total_tokens: number; requests: number }
}

export type AiSettingsInput = Pick<
  AiSettings,
  'enabled' | 'base_url' | 'model' | 'api_key_keychain' | 'max_output_tokens' | 'butler_auto_triage' | 'butler_auto_agent' | 'butler_prompt'
>

export interface AgentProgress {
  run_id: number | null
  status: AgentRun['status'] | null
  steps: { kind: 'tool' | 'note' | 'done'; text: string }[]
  stderr: string
}

export interface AgentOverviewItem {
  task_id: number
  title: string
  project: string | null
  task_status: Task['status']
  run_id: number
  status: AgentRun['status']
  branch: string | null
  commits: number | null
  started_at: string
  finished_at: string | null
  error: string | null
  worktree: string
  worktree_exists: boolean
}

export interface AgentOverview {
  running: number
  worktrees: number
  items: AgentOverviewItem[]
}

export interface AiReference {
  kind: 'message' | 'task'
  id: number
  conversation_id?: number
  title: string
  text: string
}

/** 管家提出的修改：用户确认后才执行；expired 为之后又提问了，不能再确认。 */
export interface AssistantAction {
  type: 'create_task' | 'update_task' | 'update_conversations' | 'mark_handled' | 'send_message'
  summary: string
  status: 'pending' | 'running' | 'done' | 'failed' | 'unknown' | 'cancelled' | 'expired'
  error?: string
  receipt?: { text: string; task_id?: number; conversation_id?: number }
}

export interface AiAnswer {
  answer: string
  references: AiReference[]
  usage: AiUsage
  context: { messages: number; tasks: number; limited: boolean }
  actions: AssistantAction[]
}

export interface AssistantTurn {
  id: number
  request_id: string
  question: string
  /** unknown：调用未完成或结果未知，不会自动重试 */
  status: 'done' | 'failed' | 'unknown'
  result: AiAnswer | null
  error: string | null
  created_at: string
  /** 本轮起不再沿用之前的上下文 */
  new_round: boolean
}

/** 管家在后台做的事：建或挂任务、交给 agent 的运行；at 为发生（或跑完）的时间。 */
export type AssistantActivity =
  | { at: string; kind: 'butler'; action: 'create' | 'attach'; task_id: number; title: string; conversation: string; reason: string | null }
  | { at: string; kind: 'butler'; action: 'reply' | 'clarify' | 'auto_reply' | 'auto_clarify'; message_id: number; conversation_id: number; conversation: string; draft: string | null; reason: string | null }
  | { at: string; kind: 'agent'; task_id: number; title: string; status: AgentRun['status']; branch: string | null; commits: number | null; by: 'me' | 'ai'; headline: string | null; error: string | null }
  | { at: string; kind: 'permission'; id: number; task_id: number; title: string; tool: string; summary: string; status: 'pending' | 'allowed' | 'denied' | 'expired' }

export interface AssistantView {
  turns: AssistantTurn[]
  activity: AssistantActivity[]
}

interface AssistantInput {
  question: string
  request_id: string
  /** 界面上最后一轮的 id；首次为 null */
  after: number | null
  restart?: boolean
  images?: string[]
}

/** 针对一条消息的待审核草稿，只填进输入框，不发送。 */
interface AiDraft {
  draft: string
  conversation_id: number
  reply_to: string
  ai: true
}

export interface DeviceSession {
  id: string
  created_at: string
  last_seen_at: string | null
  user_agent: string
  ip: string
  origin: string | null
  current: boolean
  disabled_at: string | null
}

export interface AccessAddress {
  kind: 'tailscale' | 'lan' | 'relay' | 'other' | 'local'
  label: string
  url: string
  secure: boolean
  usable: boolean
  recommended: boolean
  pinned?: boolean
  status: string
  remote?: 'active' | 'pending' | 'none'
  route?: string
}

export interface EntryPlan {
  url: string
  route: string
  remote: 'active' | 'pending' | 'none'
  running: boolean
  routes_known: boolean
  previous_routes: string[] | null
  advertise_routes: string[] | null
  command: string | null
  rollback_command: string | null
  warnings: string[]
}

interface AccessInfo {
  entry_plan: EntryPlan | null
  sessions: DeviceSession[]
  addresses: AccessAddress[]
  tls: boolean
}

/** getRandomValues 可用于局域网 HTTP；不依赖仅安全上下文提供的 randomUUID。 */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message)
  }
}

/** 给用户看的报错文字。 */
export function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

export function mediaUrl(message: number, index: number) {
  return `api/media/${message}/${index}`
}

export const UNAUTHORIZED_EVENT = 'deck:unauthorized'

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {}
  if (method !== 'GET') headers['X-Deck'] = '1'
  const raw = body instanceof Blob
  if (raw) headers['Content-Type'] = body.type || 'application/octet-stream'
  else if (body !== undefined) headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timeout = method === 'GET' ? setTimeout(abort, path === '/version' || path === '/auth' ? 8000 : 30000) : undefined
  let response: Response
  let text: string
  try {
    // 始终留在同一 origin；网络路径变化不切换 IP，不重放任何写请求。
    response = await fetch(`api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      signal: controller.signal,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
    text = await response.text()
  } catch {
    throw new ApiError('连接暂时中断，正在等待网络恢复；无需重新登录')
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      throw new ApiError(`服务返回内容无法解析（${response.status}）`, response.status)
    }
  }
  if (!response.ok) {
    const payload = data as { error?: string; auth?: boolean } | null
    if (response.status === 401 && payload?.auth) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT))
    throw new ApiError(payload?.error || `请求失败（${response.status}）`, response.status)
  }
  return data as T
}

function query(params: Record<string, string | number | boolean | undefined | null>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue
    search.set(key, value === true ? '1' : String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

// 全量搜索：独立于时间线，游标分页，结果可定位到具体消息。
interface MessageSearchQuery {
  q: string
  project?: string
  conversation?: number
  cursor?: string
  limit?: number
}

export interface MessageSearchResult {
  hits: { message: Message; excerpt: string }[]
  next_cursor: string | null
}

interface TimelineFilter {
  project?: string
  conversation?: number
  mine?: boolean
  /** 取这条消息前后的上下文，用于从搜索结果定位 */
  around?: number
}

export const api = {
  version: (signal?: AbortSignal) =>
    request<{ version: string; parts: VersionParts; audit: number }>('GET', '/version', undefined, signal),
  config: () => request<Config>('GET', '/config'),
  updateConfig: (body: Partial<SettingsInput> & { reset?: (keyof SettingsInput)[] }) =>
    request<{ config: SettingsInput }>('POST', '/config', body),
  sources: () => request<{ sources: { source: Source; paused: boolean; health: SourceHealth }[] }>('GET', '/sources'),
  setSourcePaused: (source: Source, paused: boolean) => request<unknown>('POST', `/sources/${source}/paused`, { paused }),
  overview: () => request<{ projects: Project[]; conversations: OverviewConversation[]; threads: AttentionThread[] }>('GET', '/overview'),
  timeline: (filter: TimelineFilter & { limit?: number; before?: number }) =>
    request<{ messages: Message[]; has_more: boolean }>(
      'GET',
      `/timeline${query({ ...filter, limit: filter.limit ?? 50 })}`,
    ),
  /** 在 deck 里看到这条为止，不再算未读；不改平台已读。 */
  setViewed: (id: number) => request<unknown>('POST', `/messages/${id}/viewed`),
  /** 一条或一项的全部消息标记已处理（或撤销）。 */
  setHandled: (ids: number[], handled: boolean) => request<unknown>('POST', '/messages/handled', { ids, handled }),
  previewEdit: (id: number, text: string) =>
    request<{ preview: Preview }>('POST', `/messages/${id}/edit`, { text }),
  editMessage: (id: number, text: string) => request<unknown>('POST', `/messages/${id}/edit`, { text, confirm: true }),
  retract: (id: number) => request<unknown>('POST', `/messages/${id}/retract`, { confirm: true }),
  message: (id: number) => request<{ message: Message }>('GET', `/messages/${id}`),
  addProject: (body: { key: string; name: string; repo?: string }) =>
    request<unknown>('POST', '/projects', body),
  updateProject: (key: string, body: Partial<Pick<Project, 'name' | 'repo' | 'background'>>) =>
    request<{ project: Project }>('POST', `/projects/${encodeURIComponent(key)}`, body),
  removeProject: (key: string) => request<unknown>('DELETE', `/projects/${encodeURIComponent(key)}`),
  /** 原子替换项目的会话关联；其他项目的关联不变。 */
  setProjectConversations: (key: string, conversation_ids: number[]) =>
    request<{ conversations: Conversation[] }>('POST', `/projects/${encodeURIComponent(key)}/conversations`, { conversation_ids }),
  /** 一个或多个会话一次保存设置，全部成功或全部不改。 */
  updateConversations: (ids: number[], body: ConversationInput) =>
    request<{ conversations: Conversation[] }>('POST', '/conversations/settings', { ids, ...body }),
  /** 移除会话并删除本地消息；之后有新消息会重新加入。 */
  removeConversations: (ids: number[]) => request<{ removed: number[] }>('POST', '/conversations/remove', { ids }),
  notify: () => request<{ settings: NotifySettings }>('GET', '/notify'),
  updateNotify: (body: Partial<NotifyInput>) => request<{ settings: NotifySettings }>('POST', '/notify', body),
  setWebhook: (url: string, secret: string) => request<{ settings: NotifySettings }>('POST', '/notify/webhook', { url, secret }),
  setHook: (url: string) => request<{ settings: NotifySettings }>('POST', '/notify/hook', { url }),
  testNotify: () => request<unknown>('POST', '/notify/test'),
  tasks: () => request<{ tasks: Task[] }>('GET', '/tasks'),
  addTask: (body: TaskInput & { message_ids?: number[] }) => request<{ task: Task }>('POST', '/tasks', body),
  updateTask: (id: number, body: TaskInput) => request<{ task: Task }>('POST', `/tasks/${id}`, body),
  removeTask: (id: number) => request<unknown>('DELETE', `/tasks/${id}`),
  task: (id: number) => request<{ task: Task; messages: Message[]; missing: number[]; agent_runs: AgentRun[] }>('GET', `/tasks/${id}`),
  startAgent: (id: number, feedback?: string) =>
    request<{ task: Task; agent_runs: AgentRun[] }>('POST', `/tasks/${id}/agent`, feedback ? { feedback } : undefined),
  stopAgent: (id: number) => request<{ task: Task; agent_runs: AgentRun[] }>('POST', `/tasks/${id}/agent/stop`),
  agentDiff: (id: number) => request<AgentDiff>('GET', `/tasks/${id}/agent/diff`),
  agentProgress: (id: number) => request<AgentProgress>('GET', `/tasks/${id}/agent/progress`),
  agentOverview: () => request<AgentOverview>('GET', '/agents/overview'),
  mergeAgentBranch: (id: number) => request<{ merged: boolean; branch: string; target: string }>('POST', `/tasks/${id}/agent/merge`),
  cleanupAgentWorktree: (id: number) => request<{ removed: boolean }>('POST', `/tasks/${id}/agent/cleanup`),
  linkTaskMessages: (id: number, messages: number[]) =>
    request<{ task: Task }>('POST', `/tasks/${id}/messages`, { message_ids: messages }),
  unlinkTaskMessage: (id: number, message: number) => request<{ task: Task }>('DELETE', `/tasks/${id}/messages/${message}`),
  sync: (project?: string, source?: Source) =>
    request<{ results: SyncResult[] }>('POST', '/sync', { ...(project ? { project } : {}), ...(source ? { source } : {}) }),
  preview: (body: { conversation: number; text: string; reply_to?: string | null; ai: boolean; handle?: number; attachments?: string[] }) =>
    request<{ preview: Preview }>('POST', '/send', { ...body, confirm: false }),
  send: (operation_id: string) => request<SendResult>('POST', '/send', { operation_id, confirm: true }),
  capabilities: () => request<{ sources: Capabilities }>('GET', '/capabilities'),
  upload: (conversation: number, file: File, signal?: AbortSignal) =>
    request<{ attachment: PublicAttachment }>('POST', `/uploads${query({ conversation, name: file.name || 'image.png' })}`, file, signal),
  uploadUrl: (id: string) => `api/uploads/${encodeURIComponent(id)}`,
  search: (params: MessageSearchQuery, signal?: AbortSignal) =>
    request<MessageSearchResult>('GET', `/search${query({ ...params, limit: params.limit ?? 30 })}`, undefined, signal),
  aiSettings: () => request<{ settings: AiSettings }>('GET', '/ai/settings'),
  updateAiSettings: (body: Partial<AiSettingsInput>) => request<{ settings: AiSettings }>('POST', '/ai/settings', body),
  assistant: () => request<AssistantView>('GET', '/assistant'),
  discussAssistant: (body: AssistantInput) => request<AssistantView>('POST', '/assistant', body),
  /** 确认或取消最新一轮里的一个待确认操作。 */
  actAssistant: (turn: number, index: number, confirm: boolean) =>
    request<AssistantView>('POST', '/assistant/actions', { turn, index, confirm }),
  /** 允许或拒绝 agent 运行中途的一次权限请求。 */
  decideAgentPermission: (id: number, allow: boolean) =>
    request<AssistantView>('POST', `/agents/permissions/${id}`, { allow }),
  draftAi: (body: { message_id: number; instruction?: string }, signal?: AbortSignal) =>
    request<AiDraft>('POST', '/ai/draft', body, signal),
  log: ({ failed, noise, ...rest }: LogQuery = {}) =>
    request<{ entries: LogEntry[]; has_more: boolean; categories: { id: string; label: string }[] }>(
      'GET',
      `/log${query({ ...rest, failed: failed ? 1 : undefined, noise: noise === false ? 0 : undefined, limit: 50 })}`,
    ),
  auth: (signal?: AbortSignal) => request<{ authenticated: boolean; password?: boolean }>('GET', '/auth', undefined, signal),
  login: (code: string) => request<{ ok: boolean }>('POST', '/session', { code }),
  loginWithPassword: (password: string) => request<{ ok: boolean }>('POST', '/session', { password }),
  logout: () => request<unknown>('DELETE', '/session'),
  access: () => request<AccessInfo>('GET', '/access'),
  pinEntry: (url: string) => request<EntryPlan>('POST', '/access/entry', { url }),
  removeSession: (id: string) => request<unknown>('DELETE', `/sessions/${encodeURIComponent(id)}`),
  setSessionDisabled: (id: string, disabled: boolean) =>
    request<unknown>('POST', `/sessions/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`),
  pair: () => request<{ code: string; expires_at: string }>('POST', '/pairings'),
}
