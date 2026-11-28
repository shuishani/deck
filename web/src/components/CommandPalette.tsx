import clsx from 'clsx'
import { ArrowRight, FolderKanban, ListTodo, MessageSquare, MessagesSquare, ScrollText, Search, Settings, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type MessageSearchResult, errorText } from '../api'
import { shortTime } from '../format'
import { href, type Route } from '../router'
import { projectNamesOf, useActions, useData } from '../state'
import { statusLabel } from '../tasks'
import { SourceBadge } from './SourceBadge'
import { useBackToClose } from './ui'

interface Item {
  id: string
  section: string
  label: ReactNode
  hint?: ReactNode
  icon: ReactNode
  to?: Route
  onSelect?: () => void
  text: string
}

const pages: { label: string; icon: ReactNode; to: Route }[] = [
  { label: '消息', icon: <MessagesSquare className="size-4" />, to: { name: 'messages' } },
  { label: '任务', icon: <ListTodo className="size-4" />, to: { name: 'tasks' } },
  { label: '项目', icon: <FolderKanban className="size-4" />, to: { name: 'projects' } },
  { label: '日志', icon: <ScrollText className="size-4" />, to: { name: 'log' } },
  { label: '设置 · 会话', icon: <Settings className="size-4" />, to: { name: 'settings', tab: 'connections' } },
  { label: '设置 · 提醒', icon: <Settings className="size-4" />, to: { name: 'settings', tab: 'reminders' } },
  { label: '设置 · AI', icon: <Settings className="size-4" />, to: { name: 'settings', tab: 'ai' } },
  { label: '设置 · 访问', icon: <Settings className="size-4" />, to: { name: 'settings', tab: 'access' } },
]

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { overview, conversations, tasks } = useData()
  const { openTaskDetail } = useActions()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<MessageSearchResult['hits']>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const ticket = useRef(0)
  const pending = useRef<AbortController | null>(null)
  const needle = query.trim()

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    setTimeout(() => input.current?.focus(), 0)
  }, [open])

  // 防抖后查询本地已同步的全部消息；新输入会取消旧请求，过期结果不会覆盖新结果。
  useEffect(() => {
    pending.current?.abort()
    const mine = ++ticket.current
    setHits([])
    setCursor(null)
    setSearchError(null)
    if (!open || !needle) {
      setSearching(false)
      return
    }
    setSearching(true)
    const controller = new AbortController()
    pending.current = controller
    const timer = setTimeout(() => {
      api
        .search({ q: needle }, controller.signal)
        .then((page) => {
          if (mine !== ticket.current) return
          setHits(page.hits)
          setCursor(page.next_cursor)
        })
        .catch((err) => {
          if (mine === ticket.current && !controller.signal.aborted) setSearchError(errorText(err))
        })
        .finally(() => {
          if (mine === ticket.current) setSearching(false)
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [needle, open])

  async function loadMore() {
    if (!cursor || searching) return
    const mine = ticket.current
    setSearching(true)
    try {
      const page = await api.search({ q: needle, cursor }, pending.current?.signal)
      if (mine !== ticket.current) return
      setHits((all) => [...all, ...page.hits.filter((hit) => !all.some((old) => old.message.id === hit.message.id))])
      setCursor(page.next_cursor)
    } catch (err) {
      if (mine === ticket.current) setSearchError(errorText(err))
    } finally {
      if (mine === ticket.current) setSearching(false)
    }
  }

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase()
    const match = (text: string) => !q || text.toLowerCase().includes(q)
    const result: Item[] = []
    for (const page of pages) {
      if (match(page.label)) result.push({ id: `page:${page.label}`, section: '页面', label: page.label, icon: page.icon, to: page.to, text: page.label })
    }
    for (const project of overview ?? []) {
      const text = `${project.name} ${project.key}`
      if (match(text))
        result.push({
          id: `project:${project.key}`,
          section: '项目',
          label: project.name,
          hint: project.key,
          icon: <FolderKanban className="size-4" />,
          to: { name: 'project', key: project.key },
          text,
        })
    }
    for (const conversation of conversations) {
      if (match(conversation.name))
        result.push({
          id: `conversation:${conversation.id}`,
          section: '会话',
          label: conversation.name,
          hint: projectNamesOf(conversation, overview).join('、') || undefined,
          icon: <SourceBadge source={conversation.source} />,
          to: { name: 'messages', conversation: conversation.id },
          text: conversation.name,
        })
    }
    if (q) {
      for (const task of tasks ?? []) {
        const text = `${task.title} ${task.description} #${task.id}`
        if (match(text)) {
          const projectName = task.project ? (overview?.find((p) => p.key === task.project)?.name ?? task.project) : null
          result.push({
            id: `task:${task.id}`,
            section: '任务',
            label: task.title,
            hint: [statusLabel(task.status), projectName].filter(Boolean).join(' · '),
            icon: <ListTodo className="size-4" />,
            onSelect: () => openTaskDetail(task.id),
            text,
          })
        }
      }
      for (const { message, excerpt } of hits)
        result.push({
          id: `message:${message.id}`,
          section: '消息',
          label: <Snippet text={excerpt || message.text} query={q} />,
          hint: `${message.is_me ? '我' : message.sender_name} · ${message.conversation_name} · ${shortTime(message.sent_at)}`,
          icon: <MessageSquare className="size-4" />,
          to: { name: 'messages', conversation: message.conversation_id, anchor: message.id },
          text: message.text,
        })
    }
    return result
  }, [query, overview, conversations, tasks, hits, openTaskDetail])

  const zIndex = useBackToClose(open, onClose)
  useEffect(() => setIndex(0), [query])

  if (!open) return null

  function go(item: Item | undefined) {
    if (!item) return
    if (item.onSelect) {
      item.onSelect()
      return
    }
    if (item.to) window.location.hash = href(item.to)
    onClose()
  }

  let lastSection = ''
  return (
    <div style={{ zIndex }} className="fixed inset-0 flex items-start justify-center p-0 sm:p-4 sm:pt-[12vh]">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[2px] max-sm:hidden dark:bg-black/50" onClick={onClose} />
      <div className="relative flex w-full max-w-xl flex-col overflow-hidden bg-white max-sm:h-dvh sm:rounded-2xl sm:border sm:border-stone-200 sm:shadow-2xl dark:bg-stone-900 sm:dark:border-stone-800">
        <div className="flex items-center gap-2 border-b border-stone-100 px-3 sm:px-4 dark:border-stone-800">
          <Search className="size-4 shrink-0 text-stone-400" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onClose()
              else if (event.key === 'ArrowDown') {
                event.preventDefault()
                setIndex((i) => Math.min(i + 1, items.length - 1))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setIndex((i) => Math.max(i - 1, 0))
              } else if (event.key === 'Enter') go(items[index])
            }}
            placeholder="搜索消息、任务、会话或项目"
            className="h-12 min-w-0 flex-1 bg-transparent text-fs15 outline-none placeholder:text-stone-400"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                input.current?.focus()
              }}
              className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800"
              aria-label="清空搜索"
            >
              <X className="size-4" />
            </button>
          )}
          <kbd className="rounded border border-stone-200 px-1.5 text-fs12 text-stone-400 max-sm:hidden dark:border-stone-700">esc</kbd>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md px-2 py-1.5 text-fs14 font-medium text-stone-600 hover:bg-stone-100 sm:hidden dark:text-stone-300 dark:hover:bg-stone-800"
          >
            取消
          </button>
        </div>
        <p className="px-4 pt-2 text-fs12 text-stone-400">支持检索全部本地消息、任务、会话和项目。</p>
        {searchError && <p role="alert" className="px-4 pt-2 text-fs12 break-words text-red-600">{searchError}</p>}
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:max-h-[55vh]">
          {items.length === 0 && (
            <p className="px-3 py-8 text-center text-fs13 text-stone-400">
              {searching ? '搜索中…' : '无匹配结果'}
            </p>
          )}
          {items.map((item, i) => {
            const header = item.section !== lastSection
            lastSection = item.section
            return (
              <div key={item.id}>
                {header && <div className="px-3 pt-2 pb-1 text-fs12 font-semibold text-stone-400">{item.section}</div>}
                <button
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => go(item)}
                  className={clsx(
                    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left',
                    i === index ? 'bg-stone-100 dark:bg-stone-800' : '',
                  )}
                >
                  <span className="text-stone-400">{item.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.hint && <span className="block truncate text-fs12 text-stone-400">{item.hint}</span>}
                  </span>
                  {i === index && <ArrowRight className="size-3.5 text-stone-400" />}
                </button>
              </div>
            )
          })}
          {needle && searching && items.length > 0 && <p className="px-3 py-2 text-center text-fs12 text-stone-400">搜索中…</p>}
          {cursor && !searching && (
            <button onClick={() => void loadMore()} className="w-full rounded-lg px-3 py-2 text-center text-fs12 font-medium text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800">
              加载更多消息
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function Snippet({ text, query }: { text: string; query: string }) {
  const flat = text.replace(/\s+/g, ' ')
  const at = flat.toLowerCase().indexOf(query)
  if (at < 0) return <>{flat.slice(0, 80)}</>
  const start = Math.max(0, at - 20)
  const before = (start > 0 ? '…' : '') + flat.slice(start, at)
  return (
    <>
      {before}
      <mark className="rounded bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30">{flat.slice(at, at + query.length)}</mark>
      {flat.slice(at + query.length, at + query.length + 60)}
    </>
  )
}
