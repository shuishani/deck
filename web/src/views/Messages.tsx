import clsx from 'clsx'
import { Check, ListPlus, MessagesSquare, Search, SlidersHorizontal, Sparkles } from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { api, type AttentionThread, type OverviewConversation, type Source, errorText } from '../api'
import { ChatView } from '../components/ChatView'
import { EmptyState } from '../components/Feedback'
import { ConversationFilterBar, NO_FILTER, filterConversations, type ConversationFilter } from '../components/ConversationFilter'
import { iconButton, SyncButton } from '../components/PageHeader'
import { ResizeHandle, usePaneWidth, type PaneSize } from '../components/ResizeHandle'
import { SourceBadge, UnreadBadge } from '../components/SourceBadge'
import { useToast } from '../components/Toast'
import { Button } from '../components/ui'
import { fullTime, listTime, summarize } from '../format'
import { useAiDraft } from '../replies'
import { ReplyDraft } from '../components/ReplyDraft'
import { navigate } from '../router'
import { taskProject } from '../projectLinks'
import { taskDraftFrom, useDesktop, useActions, useData } from '../state'

const LIST: PaneSize = { key: 'deck.messageListWidth', initial: 320, min: 260, max: 560 }
type Mode = 'conversations' | 'awaiting'

export function Messages({ conversation, anchor, project }: { conversation?: number; anchor?: number; project?: string }) {
  const { openSearch, openAskAi } = useActions()
  const aiReady = !!useData().config?.ai_ready
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessagesPane
        selected={conversation}
        anchor={anchor}
        initialProject={project}
        onSelect={(id) => navigate({ name: 'messages', conversation: id })}
        toolbar={
          <div className="flex h-12 items-center gap-1 px-3 max-md:h-14 max-md:px-4">
            <h1 className="flex-1 text-fs16 font-semibold tracking-tight max-md:text-fs18">消息</h1>
            <button onClick={openSearch} className={clsx(iconButton, 'md:hidden')} aria-label="搜索">
              <Search className="size-4" />
            </button>
            {aiReady && (
              <button onClick={() => openAskAi()} className={iconButton} title="管家" aria-label="管家">
                <Sparkles className="size-4" />
              </button>
            )}
            <SyncButton icon />
          </div>
        }
      />
    </div>
  )
}

function MessagesPane({
  selected,
  anchor,
  onSelect,
  initialProject,
  toolbar,
}: {
  selected?: number
  /** 从搜索或 AI 引用跳来时要定位的消息 */
  anchor?: number
  onSelect: (conversation: number | undefined) => void
  /** 从项目页跳来时预选的项目筛选 */
  initialProject?: string
  toolbar?: ReactNode
}) {
  const { conversations, overview, attention } = useData()
  const desktop = useDesktop()
  const [listWidth] = usePaneWidth(LIST)
  const [mode, setMode] = useState<Mode>('conversations')
  const [focus, setFocus] = useState<number | undefined>()
  const [filter, setFilter] = useState<ConversationFilter>({ ...NO_FILTER, project: initialProject ?? 'all' })
  const [showFilters, setShowFilters] = useState(!!initialProject)
  const hasExtraFilter = !!filter.query || filter.project !== 'all'

  const projectPool = conversations
  const projectName = (key: string) => overview?.find((p) => p.key === key)?.name ?? key
  // 待处理列表只按平台筛；群列表三项都用。
  const pool = filterConversations(projectPool, filter, projectName, ['source'])
  const inProject = new Set(projectPool.map((g) => g.id))
  const ids = new Set(pool.map((g) => g.id))
  const items = (attention ?? []).filter((t) => ids.has(t.conversation_id))
  // 保持接口顺序（最近有新消息的在前）。
  const listed = mode === 'conversations' ? [] : items

  const shown = filterConversations(projectPool, filter, projectName).sort((a, b) =>
    (b.last_message?.sent_at ?? '').localeCompare(a.last_message?.sent_at ?? ''),
  )

  const fallback = mode === 'conversations' ? shown[0]?.id : listed[0]?.conversation_id
  const effective = selected ?? (desktop ? fallback : undefined)
  const active = projectPool.find((g) => g.id === effective)

  return (
    <div className="flex min-h-0 flex-1">
      <aside
        style={{ '--pane-w': `${listWidth}px` } as CSSProperties}
        className={clsx(
          'relative flex w-full shrink-0 flex-col border-r border-stone-200 bg-white md:w-(--pane-w) dark:border-stone-800 dark:bg-stone-900',
          active && 'max-md:hidden',
        )}
      >
        <ResizeHandle size={LIST} label="调整消息列表宽度" />
        {toolbar}
        <div className={clsx('space-y-2 border-b border-stone-100 px-3 pb-2.5 max-md:space-y-2.5 max-md:px-4 max-md:pb-3 dark:border-stone-800', !toolbar && 'pt-3')}>
          <div className="flex items-center gap-1.5">
            <div className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-stone-100 p-1 dark:bg-stone-800/70" role="tablist">
              {(
                [
                  ['conversations', '会话', 0],
                  ['awaiting', '需回复', items.length],
                ] as const
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={mode === id}
                  onClick={() => setMode(id)}
                  className={clsx(
                    'inline-flex items-center justify-center gap-1 rounded-md py-1 text-fs12 font-medium transition-colors max-md:h-8 max-md:py-0',
                    mode === id
                      ? 'bg-white text-stone-900 shadow-sm dark:bg-stone-900 dark:text-stone-100'
                      : 'text-stone-500 hover:text-stone-700 dark:hover:text-stone-300',
                  )}
                >
                  {label}
                  {count > 0 && <span className="text-stone-400 tabular-nums">{count}</span>}
                </button>
              ))}
            </div>
            {mode === 'conversations' && (
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                aria-expanded={showFilters || hasExtraFilter}
                aria-label="筛选会话"
                title="按名称或项目筛选"
                className={clsx(
                  'inline-flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors md:hidden',
                  showFilters || hasExtraFilter
                    ? 'bg-accent-50 text-accent-700 dark:bg-accent-500/15 dark:text-accent-400'
                    : 'bg-stone-100 text-stone-500 dark:bg-stone-800/70 dark:text-stone-400',
                )}
              >
                <SlidersHorizontal className="size-4" />
              </button>
            )}
          </div>
          <ConversationFilterBar
            conversations={projectPool}
            value={filter}
            onChange={setFilter}
            projects={(overview ?? []).map((p) => ({ key: p.key, name: p.name }))}
            fields={mode === 'conversations' && (desktop || showFilters || hasExtraFilter) ? undefined : ['source']}
            counts={
              mode === 'conversations'
                ? undefined
                : (source) => (attention ?? []).filter((t) => inProject.has(t.conversation_id) && (source === 'all' || t.source === source)).length
            }
          />
        </div>
        <ul className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1.5">
          {mode === 'conversations' ? (
            <>
              {shown.length === 0 && (
                <li className="p-3">
                  <EmptyState
                    icon={<MessagesSquare className="size-5" />}
                    title={projectPool.length ? '没有匹配的会话' : '暂无监测的会话'}
                    hint={projectPool.length ? undefined : '平台上有新消息时，会话会自动出现在这里。'}
                  />
                </li>
              )}
              {shown.map((conversation) => (
                <li key={conversation.id}>
                  <ConversationRow
                    conversation={conversation}
                    active={conversation.id === effective}
                    onClick={() => {
                      setFocus(undefined)
                      onSelect(conversation.id)
                    }}
                  />
                </li>
              ))}
            </>
          ) : (
            <>
              {listed.length === 0 && (
                <li className="p-3">
                  <EmptyState
                    icon={<Check className="size-5" />}
                    title="暂无需回复"
                    hint="按各会话的需回复范围计入，每个会话一项；回复或标记已处理后移除。"
                  />
                </li>
              )}
              {listed.map((thread) => (
                <li key={thread.conversation_id}>
                  <ThreadRow
                    thread={thread}
                    projectFilter={filter.project}
                    active={thread.messages[0].id === focus}
                    onClick={() => {
                      setFocus(thread.messages[0].id)
                      onSelect(thread.conversation_id)
                    }}
                  />
                </li>
              ))}
            </>
          )}
        </ul>
      </aside>
      {active ? (
        <ChatView key={active.id} conversation={active} chosen={selected !== undefined} projectFilter={filter.project} focus={anchor ?? focus} anchored={anchor !== undefined} onBack={() => onSelect(undefined)} />
      ) : (
        <div className="hidden flex-1 items-center justify-center md:flex">
          <p className="text-fs13 text-stone-400">选择一个会话查看消息</p>
        </div>
      )}
    </div>
  )
}

/** 最新一句：群聊带上发送人；单聊标题就是对方，只在自己发的前面写「我」。 */
const preview = (chat: OverviewConversation['chat'] | undefined, sender: { is_me: boolean; sender_name: string }, text: string) =>
  `${sender.is_me ? '我：' : chat === 'direct' ? '' : `${sender.sender_name}：`}${text || '（无文本内容）'}`

const rowClass = (active: boolean) =>
  clsx('rounded-lg px-2.5 py-2.5 transition-colors max-md:py-3', active ? 'bg-accent-50 dark:bg-accent-500/10' : 'hover:bg-stone-50 dark:hover:bg-stone-800/60')

/** 会话列表和需回复共用的一行：平台图标、会话名、时间，下面是最新一句。 */
function RowBody({ conversation, at, preview, strong, end }: {
  conversation: { source: Source; name: string }
  at?: string
  preview: string
  strong?: boolean
  end?: ReactNode
}) {
  return (
    <>
      <SourceBadge source={conversation.source} className="!mt-0.5 !size-8 !rounded-lg !text-fs13 max-md:!size-10 max-md:!rounded-xl" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={clsx('min-w-0 truncate', strong ? 'font-semibold' : 'font-medium')} title={conversation.name}>
            {conversation.name}
          </span>
          <span className="ml-auto shrink-0 pl-1 text-fs12 text-stone-400 tabular-nums" title={at ? fullTime(at) : undefined}>
            {at ? listTime(at) : ''}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-fs12 text-stone-500 dark:text-stone-400">{preview}</span>
          {end}
        </span>
      </span>
    </>
  )
}

function ConversationRow({ conversation, active, onClick }: { conversation: OverviewConversation; active: boolean; onClick: () => void }) {
  const last = conversation.last_message
  return (
    <button onClick={onClick} className={clsx('flex w-full items-start gap-3 text-left', rowClass(active))}>
      <RowBody
        conversation={conversation}
        at={last?.sent_at}
        preview={last ? preview(conversation.chat, last, last.text) : '暂无消息'}
        strong={conversation.unread_count > 0}
        end={<UnreadBadge conversation={conversation} />}
      />
    </button>
  )
}

const rowAction = 'text-stone-500 max-md:h-9 max-md:px-3 max-md:text-fs13'

/** 一个会话的需回复，和会话列表同一种行：显示最新一句，条数和超时放在右侧；处理、转任务都作用于这一项的全部消息。 */
function ThreadRow({ thread, active, onClick, projectFilter }: { thread: AttentionThread; active: boolean; onClick: () => void; projectFilter: string }) {
  const { bump, openTask } = useActions()
  const { conversations, config } = useData()
  const { drafting, draft } = useAiDraft()
  const toast = useToast()
  const latest = thread.messages[thread.messages.length - 1]
  const count = thread.messages.length
  const conversation = conversations.find((c) => c.id === thread.conversation_id)
  const drafted = latest.reply_draft?.status === 'done'

  async function done() {
    try {
      await api.setHandled(thread.messages.map((m) => m.id), true)
      toast(count > 1 ? `已将 ${count} 条消息标记为已处理` : '已标记为已处理')
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    }
  }

  return (
    <div className={clsx('group relative max-md:pb-1.5', rowClass(active))}>
      <button onClick={onClick} className="flex w-full items-start gap-3 text-left">
        <RowBody
          conversation={{ source: thread.source, name: thread.conversation_name }}
          at={latest.sent_at}
          preview={preview(conversation?.chat, latest, summarize(latest))}
          strong
          end={
            (count > 1 || thread.overdue) && (
              <span className="shrink-0 text-fs12 text-stone-400 tabular-nums">
                {count > 1 && `${count} 条`}
                {count > 1 && thread.overdue && ' · '}
                {thread.overdue && <span className="text-red-600 dark:text-red-400">已超时</span>}
              </span>
            )
          }
        />
      </button>
      <div className="pl-11 max-md:pl-[52px]">
        <ReplyDraft message={latest} />
      </div>
      {/* 手机上常驻一行；电脑上悬停或键盘聚焦时浮在右下角，不占列表高度。有草稿时常驻在草稿下方，不压住草稿。 */}
      <div
        role="group"
        aria-label="处理这一项"
        className={clsx(
          'flex justify-end gap-0.5 max-md:mt-1',
          drafted
            ? 'mt-1'
            : 'md:absolute md:right-1.5 md:bottom-1.5 md:rounded-lg md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:focus-within:opacity-100',
          !drafted && (active ? 'md:bg-accent-50 dark:md:bg-stone-900' : 'md:bg-stone-50 dark:md:bg-stone-800'),
        )}
      >
        <Button
          size="sm"
          variant="ghost"
          className={rowAction}
          onClick={() => openTask(taskDraftFrom(thread.messages, taskProject(conversation, projectFilter)))}
        >
          <ListPlus className="size-3.5" />
          转任务
        </Button>
        {config?.ai_ready && (
          <Button size="sm" variant="ghost" className={rowAction} disabled={drafting !== null} onClick={() => void draft(latest)}>
            <Sparkles className="size-3.5" />
            {drafting === latest.id ? '起草中…' : 'AI 起草'}
          </Button>
        )}
        <Button size="sm" variant="ghost" className={rowAction} onClick={() => void done()}>
          <Check className="size-3.5" />
          已处理
        </Button>
      </div>
    </div>
  )
}
