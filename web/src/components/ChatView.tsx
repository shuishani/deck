import clsx from 'clsx'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronUp, ListPlus, MessagesSquare, Settings2 } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, type Message, type OverviewConversation, errorText } from '../api'
import { sourceName } from '../platforms'
import { dayKey, dayLabel } from '../format'
import { useAiDraft } from '../replies'
import { href, navigate } from '../router'
import { taskProject } from '../projectLinks'
import { taskDraftFrom, useLoad, useActions, useData, useForeground, useUi } from '../state'
import { Composer } from './Composer'
import { ConversationSettingsDialog } from './ConversationSettingsDialog'
import { EmptyState, ErrorBar, MessageSkeleton } from './Feedback'
import { MessageItem } from './MessageItem'
import { SourceBadge, StatusDot, watchLabel, watchShort } from './SourceBadge'
import { ProjectTag } from './Tags'
import { useToast } from './Toast'
import { Button, ConfirmDialog } from './ui'

const GROUP_GAP_MS = 5 * 60 * 1000
const NEAR_BOTTOM_PX = 120

function continues(previous: Message | undefined, message: Message | undefined) {
  return (
    !!previous &&
    !!message &&
    !previous.retracted &&
    !message.retracted &&
    previous.is_me === message.is_me &&
    previous.sender_name === message.sender_name &&
    Date.parse(message.sent_at) - Date.parse(previous.sent_at) < GROUP_GAP_MS
  )
}

interface Props {
  conversation: OverviewConversation
  /** 用户自己打开的，看到的消息不再算未读；电脑上自动选中的不算。 */
  chosen: boolean
  onBack?: () => void
  focus?: number
  anchored?: boolean
  /** 消息列表当前筛选的项目，转任务时作为预填项目。 */
  projectFilter?: string
}

export function ChatView({ conversation, chosen, onBack, focus, anchored, projectFilter }: Props) {
  const { versions, conversations, config, overview, reloadOverview } = useData()
  const { openReply, clearReply, openTask, bump, setPicking } = useActions()
  const { reply: draft, picking } = useUi()
  const toast = useToast()
  // 从搜索结果进入时先取该消息前后的上下文；点「回到最新」再恢复普通时间线。
  const [around, setAround] = useState<number | undefined>(anchored ? focus : undefined)
  // 打开时记下第一条未读：定位到那里并画分隔线；之后标为看过也不变。首屏多取一些，让它落在页内。
  const [opened] = useState(() => (!focus && conversation.unread_from ? { from: conversation.unread_from, count: conversation.unread_count } : null))
  const { data, error, loading, reload } = useLoad(
    () => api.timeline({ conversation: conversation.id, limit: Math.min(200, Math.max(50, (opened?.count ?? 0) + 10)), around }),
    [conversation.id, versions.messages, versions.tasks, around],
  )
  const [older, setOlder] = useState<Message[]>([])
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderError, setOlderError] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(!opened)
  const keepFromBottom = useRef<number | null>(null)
  const items = useRef(new Map<number, HTMLElement>())
  const placed = useRef(false)

  useEffect(() => {
    setOlder([])
    setOlderHasMore(null)
    setOlderError(null)
    stickToBottom.current = !around && !(opened && !placed.current)
  }, [conversation.id, around, opened])

  useEffect(() => {
    if (anchored && focus) setAround(focus)
  }, [anchored, focus])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (keepFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current
      keepFromBottom.current = null
    } else if (data && opened && !placed.current) {
      placed.current = true
      // 未读多到首屏装不下时停在最早加载的一条，可再往上加载。
      const first = items.current.get(opened.from)
      el.scrollTop = first ? el.scrollTop + first.getBoundingClientRect().top - el.getBoundingClientRect().top - 48 : 0
    } else if (data && stickToBottom.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [data, older, opened])

  // 消息排好后高度还会变（长文测出要折叠、字体加载），停在底部时跟着贴底。
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!el || !inner) return
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current && keepFromBottom.current === null) el.scrollTop = el.scrollHeight
    })
    observer.observe(inner)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const [flash, setFlash] = useState<number | null>(null)
  const jump = (id: number) => {
    const el = items.current.get(id)
    if (!el) return
    stickToBottom.current = false
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFlash(id)
    setTimeout(() => setFlash((current) => (current === id ? null : current)), 1500)
  }
  const focused = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!focus || !data || focused.current === focus) return
    const el = items.current.get(focus)
    if (!el) return
    focused.current = focus
    stickToBottom.current = false
    el.scrollIntoView({ block: 'center' })
    setFlash(focus)
    const timer = setTimeout(() => setFlash(null), 2000)
    return () => clearTimeout(timer)
  }, [focus, data])

  const messages = useMemo(() => {
    const recent = data?.messages ?? []
    const seen = new Set(recent.map((m) => m.id))
    return [...older.filter((m) => !seen.has(m.id)), ...recent]
  }, [older, data])
  const foreground = useForeground()
  const newest = messages.at(-1)?.id
  const unread = conversation.unread_count
  useEffect(() => {
    if (!chosen || !foreground || !newest || !unread) return
    api.setViewed(newest).then(reloadOverview, (err) => toast(errorText(err), 'error'))
  }, [chosen, foreground, newest, unread, reloadOverview, toast])
  const hasMore = olderHasMore ?? data?.has_more ?? false

  // 「以下为新消息」滚出视野时，在它所在的一侧给个按钮跳回去。
  const [unreadSide, setUnreadSide] = useState<'up' | 'down' | null>(null)
  const divider = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = scroller.current
    const target = divider.current
    if (!root || !target) return
    const observer = new IntersectionObserver(([entry]) => {
      setUnreadSide(entry.isIntersecting ? null : entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) ? 'up' : 'down')
    }, { root })
    observer.observe(target)
    return () => observer.disconnect()
  }, [opened, data])
  const unreadButton = (side: 'up' | 'down') =>
    opened && unreadSide === side && (
      <div className={clsx('sticky z-10 flex h-0 justify-end', side === 'up' ? 'top-2' : 'bottom-3 items-end')}>
        <button
          onClick={() => jump(opened.from)}
          className="inline-flex min-h-9 items-center gap-1 rounded-full border border-stone-200 bg-white px-3 text-fs12 font-medium text-accent-700 shadow-sm hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-accent-500"
        >
          {side === 'up' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
          {opened.count} 条新消息
        </button>
      </div>
    )

  const days = useMemo(() => {
    const result: { key: string; label: string; items: Message[] }[] = []
    for (const message of messages) {
      const key = dayKey(message.sent_at)
      const last = result[result.length - 1]
      if (last?.key === key) last.items.push(message)
      else result.push({ key, label: dayLabel(message.sent_at), items: [message] })
    }
    return result
  }, [messages])

  async function loadOlder() {
    const first = messages[0]
    if (!first) return
    setLoadingOlder(true)
    setOlderError(null)
    try {
      const page = await api.timeline({ conversation: conversation.id, limit: 50, before: first.id })
      const el = scroller.current
      if (el) keepFromBottom.current = el.scrollHeight - el.scrollTop
      setOlder((current) => [...page.messages, ...current])
      setOlderHasMore(page.has_more)
    } catch (err) {
      setOlderError(errorText(err))
    } finally {
      setLoadingOlder(false)
    }
  }

  const reply = (message: Message) =>
    openReply({ conversation: conversation.id, replyTo: message, handle: message.awaiting ? message.id : undefined })
  const { drafting, draft: draftReply } = useAiDraft()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [retracting, setRetracting] = useState<Message | null>(null)
  const [retractBusy, setRetractBusy] = useState(false)
  const retract = async () => {
    if (!retracting) return
    setRetractBusy(true)
    try {
      await api.retract(retracting.id)
      toast('已撤回')
      setRetracting(null)
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setRetractBusy(false)
    }
  }
  const startEdit = (message: Message) => openReply({ conversation: conversation.id, replyTo: message, edit: true })
  const setHandled = async (message: Message, handled: boolean) => {
    try {
      await api.setHandled([message.id], handled)
      toast(handled ? '已标记为已处理' : '已撤销')
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    }
  }
  const toTask = (message: Message) => openTask(taskDraftFrom([message], taskProject(conversation, projectFilter)))
  const pick = (message: Message) => {
    if (!picking) return setPicking([message])
    setPicking(picking.some((m) => m.id === message.id) ? picking.filter((m) => m.id !== message.id) : [...picking, message])
  }
  const pickedToTask = () => {
    if (!picking?.length) return
    const first = [...picking].sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.id - b.id)[0]
    openTask(taskDraftFrom(picking, taskProject(conversations.find((g) => g.id === first.conversation_id), projectFilter)))
  }

  return (
    <section data-conversation className="flex min-h-0 min-w-0 flex-1 flex-col bg-white dark:bg-stone-950">
      <header className="flex min-h-14 shrink-0 items-center gap-2.5 border-b border-stone-200 px-3 py-2 md:px-5 dark:border-stone-800">
        {onBack && (
          <button onClick={onBack} className="-ml-1 rounded-md p-1 text-stone-500 md:hidden" aria-label="返回">
            <ChevronLeft className="size-5" />
          </button>
        )}
        <SourceBadge source={conversation.source} className="!size-6 !text-fs12" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold max-md:line-clamp-2 max-md:whitespace-normal max-md:leading-snug max-md:[overflow-wrap:anywhere]" title={conversation.name}>
            {conversation.name}
          </h2>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-fs12 text-stone-500">
            <StatusDot watch={conversation.watch} />
            <span className="truncate" title={watchLabel(conversation.watch)}>
              {sourceName(conversation.source)} · {watchShort(conversation.watch)}
            </span>
            {overview?.filter((p) => conversation.projects.includes(p.key)).map((p) => (
              <a key={p.key} href={href({ name: 'project', key: p.key })}>
                <ProjectTag name={p.name} className="hover:bg-stone-200 dark:hover:bg-stone-700" />
              </a>
            ))}
          </div>
        </div>
        <button
          onClick={() => setSettingsOpen(true)}
          className="-mr-1 flex size-11 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 md:size-9 dark:text-stone-400 dark:hover:bg-stone-800"
          aria-label="会话设置"
          title="会话设置"
        >
          <Settings2 className="size-5 md:size-4" />
        </button>
      </header>
      {settingsOpen && <ConversationSettingsDialog conversations={[conversation]} onClose={() => setSettingsOpen(false)} />}

      <div
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
        }}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto bg-stone-50/60 dark:bg-stone-950"
      >
        <div ref={content} className="mx-auto max-w-3xl px-2 py-3 md:px-4">
          {unreadButton('up')}
          {around && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-1.5 text-fs12 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <span>正在查看定位到的历史消息</span>
              <button
                onClick={() => {
                  focused.current = undefined
                  setAround(undefined)
                  stickToBottom.current = true
                  navigate({ name: 'messages', conversation: conversation.id })
                }}
                className="shrink-0 font-medium underline"
              >
                回到最新
              </button>
            </div>
          )}
          {error && <ErrorBar message={error} onRetry={reload} />}
          {loading && (
            <div className="px-3 py-2">
              <MessageSkeleton />
            </div>
          )}
          {!loading && !error && messages.length === 0 && (
            <EmptyState icon={<MessagesSquare className="size-5" />} title="暂无消息" hint="点击右上角「同步」获取最新消息。" />
          )}
          {hasMore && messages.length > 0 && (
            <div className="flex flex-col items-center gap-2 pb-2">
              <button
                onClick={loadOlder}
                disabled={loadingOlder}
                className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-fs12 font-medium text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800"
              >
                <ChevronUp className="size-3.5" />
                {loadingOlder ? '加载中…' : '加载更早的消息'}
              </button>
              {olderError && <p className="text-fs12 text-red-600">{olderError}</p>}
            </div>
          )}
          {days.map((day) => (
            <section key={day.key}>
              <div className="flex justify-center py-2">
                <span className="rounded-full bg-stone-200/60 px-3 py-0.5 text-fs12 font-medium text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                  {day.label}
                </span>
              </div>
              <div className="space-y-0.5">
                {day.items.map((message, index) => (
                  <Fragment key={message.id}>
                  {message.id === opened?.from && (
                    <div ref={divider} role="separator" className="my-2 flex items-center gap-3 px-3 text-fs12 font-medium text-accent-600 dark:text-accent-500">
                      <span className="h-px flex-1 bg-accent-500/30" />
                      以下为新消息
                      <span className="h-px flex-1 bg-accent-500/30" />
                    </div>
                  )}
                  <MessageItem
                    key={message.id}
                    ref={(el) => {
                      if (el) items.current.set(message.id, el)
                      else items.current.delete(message.id)
                    }}
                    message={message}
                    compact={continues(day.items[index - 1], message)}
                    tail={!continues(message, day.items[index + 1])}
                    highlight={flash === message.id}
                    onReply={reply}
                    onTask={toTask}
                    onHandled={setHandled}
                    onJump={jump}
                    onEdit={startEdit}
                    onRetract={setRetracting}
                    onDraft={config?.ai_ready && !drafting ? draftReply : undefined}
                    onPick={pick}
                    picking={!!picking}
                    picked={!!picking?.some((m) => m.id === message.id)}
                  />
                  </Fragment>
                ))}
              </div>
            </section>
          ))}
          {unreadButton('down')}
        </div>
      </div>

      <ConfirmDialog
        open={!!retracting}
        title="撤回这条消息？"
        confirmLabel="撤回"
        busy={retractBusy}
        onClose={() => setRetracting(null)}
        onConfirm={() => void retract()}
      >
        撤回后，「{conversation.name}」内所有成员都将看不到这条消息。超过平台允许的时间（channel 为 24 小时）会撤回失败。
      </ConfirmDialog>
      {picking ? (
        <PickBar messages={picking} onCancel={() => setPicking(null)} onTask={pickedToTask} />
      ) : (
        <Composer key={conversation.id} conversation={conversation} reply={draft?.conversation === conversation.id ? draft : null} onClearReply={clearReply} />
      )}
    </section>
  )
}

function PickBar({ messages, onCancel, onTask }: { messages: Message[]; onCancel: () => void; onTask: () => void }) {
  const conversationCount = new Set(messages.map((m) => m.conversation_id)).size
  return (
    <div className="shrink-0 border-t border-stone-200 bg-white px-3 py-2.5 md:px-5 dark:border-stone-800 dark:bg-stone-950">
      <div className="mx-auto flex max-w-3xl items-center gap-3 rounded-xl border border-accent-500/50 bg-white px-3 py-2 dark:bg-stone-900">
        <div className="min-w-0 flex-1">
          <p className="text-fs13 font-medium">
            已选 <span className="tabular-nums">{messages.length}</span> 条消息
            {conversationCount > 1 && <span className="font-normal text-stone-500">，来自 {conversationCount} 个会话</span>}
          </p>
          <p className="truncate text-fs12 text-stone-500">点消息选择或取消，可跨会话选</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button variant="primary" size="sm" onClick={onTask} disabled={!messages.length}>
          <ListPlus className="size-3.5" />
          转为任务
        </Button>
      </div>
    </div>
  )
}
