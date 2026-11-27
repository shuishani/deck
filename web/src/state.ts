import { createContext, useCallback, useContext, useEffect, useRef, useState, type DependencyList } from 'react'
import { RECONNECTED_EVENT } from './connection'
import { summarize } from './format'
import { errorText, type AttentionThread, type Config, type Message, type OverviewConversation, type Project, type Task, type TaskSource, type VersionParts } from './api'

export interface ReplyDraft {
  conversation: number
  replyTo: Message
  /** 发出后把这条标为已处理 */
  handle?: number
  /** 修改 replyTo 这条自己发的消息，而不是回复它 */
  edit?: boolean
  /** AI 起草的内容：只填进输入框，仍需用户审核并走预览确认 */
  initialText?: string
  /** 起草内容按「以 AI 身份」发送 */
  ai?: boolean
}

export interface TaskDraft {
  title?: string
  project?: string | null
  source?: TaskSource | null
  /** 已挂着全部这些消息的任务，加入已有任务时标为已包含。 */
  linked?: number[]
  /** 多选时除来源外的其余消息。 */
  extra?: Message[]
}

/** 服务端数据：有新数据时才变。 */
export interface DeckData {
  /** 任一类数据变了就变（不含监听状态）；只关心某一类时用 versions。 */
  version: string
  versions: Record<keyof VersionParts, string>
  /** 只在有新日志（或本地操作）时变，日志页用它刷新，不必跟着每条新消息重载。 */
  auditVersion: string
  config: Config | null
  overview: Project[] | null
  overviewError: string | null
  reloadOverview: () => void
  conversations: OverviewConversation[]
  attention: AttentionThread[] | null
  tasks: Task[] | null
  tasksError: string | null
}

/** 全局操作：引用始终不变，只用操作的组件不会因数据或界面状态变化而重渲染。 */
export interface DeckActions {
  /** 本地改了数据后调用：全部重新拉取。 */
  bump: () => void
  openReply: (draft: ReplyDraft) => void
  clearReply: () => void
  openTask: (draft: TaskDraft) => void
  openTaskDetail: (id: number) => void
  setPicking: (messages: Message[] | null) => void
  openSearch: () => void
  /** 打开管家；text 为预填到输入框的问题 */
  openAskAi: (text?: string) => void
}

/** 跨页面的界面状态。 */
export interface DeckUi {
  reply: ReplyDraft | null
  /** 多选消息：null 表示没在选。可跨群选，切换群时保留。 */
  picking: Message[] | null
}

export const DataContext = createContext<DeckData | null>(null)
export const ActionsContext = createContext<DeckActions | null>(null)
export const UiContext = createContext<DeckUi | null>(null)

function required<T>(value: T | null, name: string): T {
  if (!value) throw new Error(`${name} missing`)
  return value
}

export const useData = () => required(useContext(DataContext), 'DataContext')
export const useActions = () => required(useContext(ActionsContext), 'ActionsContext')
export const useUi = () => required(useContext(UiContext), 'UiContext')

/** 会话关联的项目名，按项目顺序。 */
export function projectNamesOf(conversation: { projects: string[] }, overview: Project[] | null) {
  return (overview ?? []).filter((p) => conversation.projects.includes(p.key)).map((p) => p.name)
}

/** 关联了这个项目的会话。 */
export function useProjectConversations(key: string) {
  return useData().conversations.filter((conversation) => conversation.projects.includes(key))
}

export function taskSource(message: Message): TaskSource {
  return {
    conversation_id: message.conversation_id,
    conversation_name: message.conversation_name,
    message_id: message.id,
    sender_name: message.sender_name,
    text: summarize(message),
  }
}

/** 按时间排，最早的一条作为来源；标题取第一条有文字的。 */
export function taskDraftFrom(messages: Message[], project: string | null): TaskDraft {
  const sorted = [...messages].sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.id - b.id)
  const [first, ...rest] = sorted
  const common = sorted.map((m) => new Set(m.tasks?.map((t) => t.id) ?? []))
  return {
    title: taskTitle(sorted.find((m) => m.text.trim())?.text ?? ''),
    project,
    source: taskSource(first),
    linked: [...common[0]].filter((id) => common.every((set) => set.has(id))),
    extra: rest.length ? rest : undefined,
  }
}

function taskTitle(text: string) {
  const line = text.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  const cleaned = line.replace(/^@\S+\s*/, '')
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned
}

export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const latest = useRef(0)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps)

  const reload = useCallback(async () => {
    const ticket = ++latest.current
    try {
      const value = await run()
      if (ticket !== latest.current) return
      setData(value)
      setError(null)
    } catch (err) {
      if (ticket !== latest.current) return
      setError(errorText(err))
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
  }, [run])

  useEffect(() => {
    void reload()
    const reconnect = () => { void reload() }
    window.addEventListener(RECONNECTED_EVENT, reconnect)
    return () => window.removeEventListener(RECONNECTED_EVENT, reconnect)
  }, [reload])

  return { data, error, loading: loading && data === null, reload, setData }
}

/** 一次写操作：进行中再触发不重复提交；失败把原因留在 error，或交给 onError（如弹出提示）。成功返回 true。 */
export function useSubmit(onError?: (message: string) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  const report = useRef(onError)
  report.current = onError
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (running.current) return false
    running.current = true
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (err) {
      if (report.current) report.current(errorText(err))
      else setError(errorText(err))
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}

/** 设置表单的草稿：只记改动，draft 为已保存值加改动。 */
export function useDraft<T extends object, I = Partial<T>>(saved: T) {
  const [changes, setChanges] = useState<I>({} as I)
  const set = (patch: I) => setChanges((current) => ({ ...current, ...patch }))
  return { changes, draft: { ...saved, ...changes } as T, set, changed: Object.keys(changes as object).length > 0, reset: () => setChanges({} as I) }
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = () => setMatches(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** 页面正被用户看着：标签页可见且窗口有焦点。 */
export function useForeground() {
  const now = () => document.visibilityState === 'visible' && document.hasFocus()
  const [foreground, setForeground] = useState(now)
  useEffect(() => {
    const update = () => setForeground(now())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return foreground
}

export const useDesktop = () => useMediaQuery('(min-width: 768px)')
