import clsx from 'clsx'
import { Bot, Check, Copy, CornerUpLeft, ListChecks, ListPlus, MessageSquareReply, Sparkles, Pencil, RotateCcw, SquareCheck, Undo2, type LucideIcon } from 'lucide-react'
import { Suspense, forwardRef, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Message, Quote } from '../api'
import { aiMarks } from '../platforms'
import { clock, fullTime, shortTime, summarize } from '../format'
import { useActions } from '../state'
import { statusLabel } from '../tasks'
import { Attachments } from './Attachments'
import { Avatar } from './Avatar'
import { SourceBadge } from './SourceBadge'
import { useCopy } from './Copy'
import { ReplyDraft } from './ReplyDraft'
import { TOUCH, bubbleClass, chatColumnClass, menuItemClass, menuPanelClass, useBackToClose } from './ui'

// 触屏上没有右键：点消息从底部弹出操作面板。

interface Actions {
  onReply?: (message: Message) => void
  onTask?: (message: Message) => void
  onHandled?: (message: Message, handled: boolean) => void
  onJump?: (message: number) => void
  onEdit?: (message: Message) => void
  onRetract?: (message: Message) => void
  onDraft?: (message: Message) => void
  /** 进入多选（没在选时）或切换选中（在选时）。 */
  onPick?: (message: Message) => void
}

export const MessageItem = forwardRef<
  HTMLElement,
  Actions & {
    message: Message
    /** 接着上一条（同一人、时间相近）：不再显示头像和名字 */
    compact?: boolean
    /** 连续消息的最后一条：在气泡下方显示时间 */
    tail?: boolean
    highlight?: boolean
    showConversation?: boolean
    variant?: 'chat' | 'list'
    picking?: boolean
    picked?: boolean
  }
>(function MessageItem({ message, compact, tail, highlight, showConversation, variant = 'chat', picking, picked, ...actions }, ref) {
  // 打开的操作面板：右键菜单带坐标，触屏面板不带。
  const [panel, setPanel] = useState<{ at: Point | null } | null>(null)
  const selecting = useRef(false)
  const { openTaskDetail } = useActions()
  const items = useActionItems(message, actions)
  const mine = variant === 'chat' && message.is_me

  if (message.retracted) {
    return (
      <article ref={ref} className="flex justify-center py-1.5">
        <span className="text-fs12 text-stone-400" title={fullTime(message.sent_at)}>
          {message.is_me ? '你' : message.sender_name || '对方'}撤回了一条消息
        </span>
      </article>
    )
  }

  const hasText = !!message.text.trim()
  const onlyMedia = !hasText && message.attachments.length > 0 && !message.quote

  const body = onlyMedia ? (
    <Attachments message={message.id} items={message.attachments} mine={mine} />
  ) : (
    <div className={variant === 'chat' ? bubbleClass(mine, !compact) : 'min-w-0'}>
      {message.quote && <QuoteBlock quote={message.quote} mine={mine} onJump={actions.onJump} />}
      {hasText && <MessageText text={message.text} />}
      {message.attachments.length > 0 && (
        <div className={clsx(hasText && 'mt-2')}>
          <Attachments message={message.id} items={message.attachments} mine={mine} />
        </div>
      )}
      {!hasText && !message.attachments.length && <p className="text-stone-400 italic">（无文本内容）</p>}
    </div>
  )

  return (
    <article
      ref={ref}
      onClick={(event) => {
        // 操作面板挂在 body 上，React 事件仍会冒泡到这里，要排除。
        if (!event.currentTarget.contains(event.target as Node)) return
        if ((event.target as HTMLElement).closest('button, a, audio, video')) return
        if (picking) actions.onPick?.(message)
        else if (TOUCH && items.length) setPanel({ at: null })
      }}
      onMouseDown={(event) => {
        // macOS 上右键会先选中光标下的词，要在那之前记下用户是否自己选了文字。
        const selection = window.getSelection()
        selecting.current = !!selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)
      }}
      onContextMenu={(event) => {
        if (TOUCH || picking || !items.length || !event.currentTarget.contains(event.target as Node)) return
        // 选中文字、链接和图片音视频保留系统菜单。
        if (selecting.current || (event.target as HTMLElement).closest('a, img, audio, video')) return
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        setPanel({ at: { x: event.clientX, y: event.clientY } })
      }}
      aria-selected={picking ? !!picked : undefined}
      className={clsx(
        'relative flex min-w-0 max-w-full gap-2.5 rounded-xl px-3 transition-colors',
        picking && 'cursor-pointer pl-10 hover:bg-stone-100/70 dark:hover:bg-stone-900',
        picked && '!bg-accent-50 dark:!bg-accent-500/10',
        compact || mine ? 'py-0.5' : 'pt-2 pb-0.5',
        mine && !compact && 'mt-1.5',
        mine && 'flex-row-reverse',
        highlight && 'bg-amber-50 dark:bg-amber-500/10',
        variant === 'list' && 'py-2.5 hover:bg-stone-50 dark:hover:bg-stone-900/60',
      )}
    >
      {picking && (
        <button
          onClick={() => actions.onPick?.(message)}
          role="checkbox"
          aria-checked={!!picked}
          aria-label={picked ? '取消选择' : '选择这条消息'}
          className={clsx(
            'absolute top-1/2 left-3 flex size-[18px] -translate-y-1/2 items-center justify-center rounded-full border-2 transition-colors',
            picked ? 'border-accent-600 bg-accent-600 text-white' : 'border-stone-300 bg-white dark:border-stone-600 dark:bg-stone-900',
          )}
        >
          {picked && <Check className="size-3" strokeWidth={3} />}
        </button>
      )}
      {mine ? null : compact ? <span className="w-8 shrink-0" /> : <Avatar name={message.sender_name} />}
      <div className={variant === 'chat' ? chatColumnClass(mine) : 'relative flex min-w-0 flex-1 flex-col'}>
        {!compact && !mine && (
          <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 leading-5">
            <span className="text-fs13 font-semibold">{message.is_me ? '我' : message.sender_name || '未知'}</span>
            {variant === 'list' && <Meta message={message} time />}
            {showConversation && (
              <span className="inline-flex max-w-[16rem] items-center gap-1 rounded-md bg-stone-100 py-0.5 pr-1.5 pl-0.5 text-fs12 text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                <SourceBadge source={message.source} />
                <span className="truncate">{message.conversation_name}</span>
              </span>
            )}
          </header>
        )}
        {body}
        {variant === 'chat' && (tail || message.edited || message.ai) && (
          <div className="mt-0.5 px-1">
            <Meta message={message} time={tail} />
          </div>
        )}
        {!!message.tasks?.length && (
          <div className={clsx('mt-1 flex max-w-full flex-wrap gap-1', mine && 'justify-end')}>
            {message.tasks.map((task) => (
              <button
                key={task.id}
                onClick={() => openTaskDetail(task.id)}
                title={`查看任务：${task.title}`}
                className="inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-stone-200 bg-white px-2 py-px text-fs12 text-stone-500 hover:border-accent-500/50 hover:text-accent-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-400"
              >
                <ListChecks className="size-3 shrink-0" />
                <span className={clsx('shrink-0', task.status === 'done' ? 'text-emerald-600 dark:text-emerald-400' : 'text-stone-600 dark:text-stone-300')}>
                  {statusLabel(task.status)}
                </span>
                <span className="truncate">{task.title}</span>
              </button>
            ))}
          </div>
        )}
        {!mine && <ReplyDraft message={message} />}
      </div>
      {panel && <ActionPanel message={message} items={items} at={panel.at} onClose={() => setPanel(null)} />}
    </article>
  )
})

function Meta({ message, time }: { message: Message; time?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 text-fs12 leading-5 text-stone-500 tabular-nums dark:text-stone-400">
      {time && <MessageTime at={message.sent_at} />}
      {message.edited && <span>已编辑</span>}
      {message.ai && (
        <span className="inline-flex items-center gap-0.5" title={`以 AI 身份发送：${aiMarks()}`}>
          <Bot className="size-3" />
          AI 发送
        </span>
      )}
    </span>
  )
}

/** 消息时间；没有按天分组的地方（如管家）用 withDate 带上日期。 */
export function MessageTime({ at, withDate }: { at: string; withDate?: boolean }) {
  return <time title={fullTime(at)} className="text-fs12 leading-5 text-stone-500 tabular-nums dark:text-stone-400">{withDate ? shortTime(at) : clock(at)}</time>
}

function QuoteBlock({ quote, mine, onJump }: { quote: Quote; mine: boolean; onJump?: (id: number) => void }) {
  const box = clsx(
    'mb-1.5 block w-full rounded-md border-l-2 px-2 py-1 text-left text-fs12 leading-[1.5] [overflow-wrap:anywhere]',
    mine ? 'border-accent-500/60 bg-white/50 dark:bg-black/15' : 'border-stone-300 bg-stone-50 dark:border-stone-600 dark:bg-stone-800/60',
  )
  if (!quote.found) {
    return (
      <span className={clsx(box, 'flex items-center gap-1 text-stone-400')}>
        <CornerUpLeft className="size-3" />
        回复了一条较早的消息
      </span>
    )
  }
  const inner = (
    <>
      <span className="block font-medium text-stone-600 dark:text-stone-300">{quote.is_me ? '我' : quote.sender_name}</span>
      <span className="line-clamp-2 text-stone-500 dark:text-stone-400">{quote.text || '（无文本内容）'}</span>
    </>
  )
  return onJump && quote.id !== null ? (
    <button onClick={() => onJump(quote.id!)} className={clsx(box, 'hover:opacity-80')} title="定位到原消息">
      {inner}
    </button>
  ) : (
    <span className={box}>{inner}</span>
  )
}

interface ActionItem {
  label: string
  icon: LucideIcon
  danger?: boolean
  run: () => void
}

function useActionItems(
  message: Message,
  { onReply, onTask, onHandled, onEdit, onRetract, onDraft, onPick }: Actions,
): ActionItem[] {
  const copy = useCopy()
  const canCopy = !!message.text.trim()
  const items: (ActionItem | false)[] = [
    !!onHandled && !message.is_me && (message.awaiting || message.handled) &&
      (message.handled
        ? { label: '撤销已处理', icon: Undo2, run: () => onHandled(message, false) }
        : { label: '标记已处理', icon: Check, run: () => onHandled(message, true) }),
    !!onReply && { label: '回复', icon: MessageSquareReply, run: () => onReply(message) },
    !!onDraft && !message.is_me && canCopy && { label: 'AI 起草', icon: Sparkles, run: () => onDraft(message) },
    !!onTask && { label: '转为任务', icon: ListPlus, run: () => onTask(message) },
    !!onPick && { label: '多选', icon: SquareCheck, run: () => onPick(message) },
    canCopy && {
      label: '复制',
      icon: Copy,
      run: () => void copy(message.text, '已复制', '复制失败，请手动选择文字复制'),
    },
    // 只有纯文字消息能改；图片、语音只能撤回。
    !!onEdit && message.is_me && canCopy && !message.attachments.length && { label: '编辑', icon: Pencil, run: () => onEdit(message) },
    !!onRetract && message.is_me && { label: '撤回', icon: RotateCcw, danger: true, run: () => onRetract(message) },
  ]
  return items.filter((item): item is ActionItem => !!item)
}

type Point = { x: number; y: number }

/** 消息操作：电脑上是鼠标处的右键菜单，触屏上从底部弹出。 */
function ActionPanel({ message, items, at, onClose }: { message: Message; items: ActionItem[]; at: Point | null; onClose: () => void }) {
  const list = useRef<HTMLUListElement>(null)
  useBackToClose(!at, onClose)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useLayoutEffect(() => {
    if (!at || !list.current) return
    const { width, height } = list.current.getBoundingClientRect()
    list.current.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - width - 8))}px`
    list.current.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - height - 8))}px`
  }, [at])

  const actions = items.map(({ label, icon: Icon, danger, run }) => (
    <li key={label}>
      <button
        onClick={() => {
          onClose()
          run()
        }}
        className={
          at
            ? menuItemClass(danger)
            : clsx(
                'flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-fs15 active:bg-stone-100 dark:active:bg-stone-800',
                danger ? 'text-red-600 dark:text-red-400' : 'text-stone-800 dark:text-stone-100',
              )
        }
      >
        <Icon className={clsx(at ? 'size-4' : 'size-5', !danger && 'text-stone-500 dark:text-stone-400')} />
        {label}
      </button>
    </li>
  ))

  return createPortal(
    <div
      className={clsx('fixed inset-0 z-50', !at && 'flex items-end')}
      onClick={onClose}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      {at ? (
        <ul
          ref={list}
          aria-label="消息操作"
          className={clsx(menuPanelClass, 'fixed')}
        >
          {actions}
        </ul>
      ) : (
        <>
          <div className="absolute inset-0 bg-stone-900/30 dark:bg-black/50" />
          <div
            role="dialog"
            aria-label="消息操作"
            onClick={(event) => event.stopPropagation()}
            className="relative w-full rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-xl dark:bg-stone-900"
          >
            <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-stone-300 dark:bg-stone-700" />
            <p className="line-clamp-2 border-b border-stone-100 px-5 pt-3 pb-2.5 text-fs13 text-stone-500 dark:border-stone-800">
              <span className="font-medium text-stone-700 dark:text-stone-200">{message.is_me ? '我' : message.sender_name || '对方'}</span>：
              {summarize(message) || '（无文本内容）'}
            </p>
            <ul className="p-2">{actions}</ul>
            <div className="px-2 pb-2">
              <button onClick={onClose} className="h-12 w-full rounded-xl bg-stone-100 text-fs15 font-medium text-stone-700 dark:bg-stone-800 dark:text-stone-200">
                取消
              </button>
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  )
}

const MessageMarkdown = lazy(() => import('./Markdown'))
/** 看起来带 Markdown 标记（加粗、代码、标题、列表、引用、链接）才按 Markdown 渲染，其余照纯文本显示。 */
const MARKUP = /\*\*|__|~~|`|\[[^\]\n]+\]\([^)\s]+\)|^ {0,3}(#{1,6} |[-*+] |\d+\. |> )/m

export function MessageText({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && !expanded) setOverflowing(el.scrollHeight > el.clientHeight + 2)
  }, [text, expanded])

  const plain = <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{highlightMentions(text)}</p>
  return (
    <div className="min-w-0 max-w-full">
      <div
        ref={ref}
        className={clsx(
          'min-w-0 max-w-full leading-[1.6] text-stone-800 break-words [overflow-wrap:anywhere] dark:text-stone-200',
          !expanded && 'line-clamp-6',
        )}
      >
        {MARKUP.test(text) ? (
          <Suspense fallback={plain}>
            <MessageMarkdown text={text} mark={highlightMentions} />
          </Suspense>
        ) : plain}
      </div>
      {(overflowing || expanded) && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-1 text-fs12 font-medium text-accent-600 hover:underline dark:text-accent-500"
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      )}
    </div>
  )
}

function highlightMentions(text: string) {
  return text.split(/(@[^\s@]+)/g).map((part, index) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={index} className="font-medium text-accent-700 dark:text-accent-500">
        {part}
      </span>
    ) : (
      part
    ),
  )
}
