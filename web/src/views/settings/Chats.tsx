import clsx from 'clsx'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { Conversation, ReplyScope, Source } from '../../api'
import { ErrorBar } from '../../components/Feedback'
import { useData } from '../../state'
import { ConversationSettingsDialog } from '../../components/ConversationSettingsDialog'
import { chatLabel, modeLabel, scopeLabel } from '../../conversationModes'
import { Pill, type Tone } from '../../components/Tags'
import { Section } from '../../components/SettingsLayout'
import { ConversationFilterBar, NO_FILTER, filterConversations, type ConversationFilter } from '../../components/ConversationFilter'
import { Button } from '../../components/ui'
import { Pager, usePaged } from '../../components/Pager'
import { SourceBadge, StatusDot, problemOf, watchLabel, watchShort, watchTone } from '../../components/SourceBadge'
import { PLATFORMS } from '../../platforms'

const SCOPE_TONE: Record<Exclude<ReplyScope['scope'], 'all'>, Tone> = { mentions: 'sky', keywords: 'violet', off: 'muted' }
const checkbox = 'size-4 shrink-0 cursor-pointer accent-accent-600'

/** 设置 → 会话：平台上有新消息时自动加入的全部会话，可筛选、分页；点一行或勾选多个（可跨页），打开同一个设置弹窗。 */
export function ConversationList({ initialSource }: { initialSource?: Source }) {
  const { conversations: all, overview, overviewError, reloadOverview } = useData()
  const [editing, setEditing] = useState<Conversation[] | null>(null)
  const [filter, setFilter] = useState<ConversationFilter>({ ...NO_FILTER, source: initialSource ?? 'all' })
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const projectName = (key: string) => overview?.find((p) => p.key === key)?.name ?? key
  const rows = filterConversations(all, filter, projectName).sort(
    (a, b) => Number(watchTone(b.watch) === 'error') - Number(watchTone(a.watch) === 'error'),
  )
  const { shown, pager, reset } = usePaged(rows)
  // 只对当前筛选下的勾选项生效；全选只选这一页。
  const chosen = rows.filter((row) => selected.has(row.id))
  const pageChosen = shown.filter((row) => selected.has(row.id)).length
  const allChosen = shown.length > 0 && pageChosen === shown.length

  function selectPage() {
    const next = new Set(selected)
    for (const row of shown) {
      if (allChosen) next.delete(row.id)
      else next.add(row.id)
    }
    setSelected(next)
  }

  function toggle(id: number) {
    const next = new Set(selected)
    if (!next.delete(id)) next.add(id)
    setSelected(next)
  }

  return (
    <Section
      id="chats"
      title="会话列表"
      description="有新消息的会话自动加入（默认仅监听）；可勾选批量设为停止监听。"
    >
      <div className="px-3 py-2.5">
        <ConversationFilterBar
          conversations={all}
          value={filter}
          onChange={(value) => {
            setFilter(value)
            reset()
          }}
          projects={(overview ?? []).map((p) => ({ key: p.key, name: p.name }))}
          fields={all.length ? undefined : []}
          placeholder="搜索会话或项目"
        />
      </div>
      {overviewError && (
        <div className="p-3">
          <ErrorBar message={overviewError} onRetry={reloadOverview} />
        </div>
      )}
      {!overview && !overviewError && <p className="px-4 py-4 text-fs13 text-stone-400">加载中…</p>}
      {overview && all.length === 0 && <p className="px-4 py-4 text-fs13 text-stone-400">还没有会话，平台上有新消息时会自动出现。</p>}
      {all.length > 0 && rows.length === 0 && <p className="px-4 py-4 text-fs13 text-stone-400">没有匹配的会话</p>}
      {rows.length > 0 && (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 bg-stone-50/60 px-4 py-1.5 text-fs12 text-stone-400 dark:bg-stone-950/30">
          <input
            type="checkbox"
            checked={allChosen}
            ref={(el) => {
              if (el) el.indeterminate = pageChosen > 0 && !allChosen
            }}
            onChange={selectPage}
            aria-label="全选本页"
            className={checkbox}
          />
          {chosen.length > 0 ? (
            <>
              <span className="font-medium text-stone-700 dark:text-stone-200">已选 {chosen.length} 个</span>
              <span className="flex flex-1 justify-end gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  取消选择
                </Button>
                <Button size="sm" variant="primary" onClick={() => setEditing(chosen)}>
                  设置所选
                </Button>
              </span>
            </>
          ) : (
            <>
              <span className="w-8 shrink-0 max-md:hidden" />
              <span className="flex-1">会话</span>
              <span className="hidden w-28 shrink-0 md:block">运行状态</span>
              <span className="hidden w-52 shrink-0 text-right md:block">配置</span>
              <span className="hidden w-4 shrink-0 md:block" />
            </>
          )}
        </div>
      )}
      <div className="divide-y divide-stone-100 dark:divide-stone-800">
        {shown.map((conversation) => (
          <ConversationRow
            key={conversation.id}
            conversation={conversation}
            projects={conversation.projects.map(projectName)}
            checked={selected.has(conversation.id)}
            onCheck={() => toggle(conversation.id)}
            onOpen={() => setEditing([conversation])}
          />
        ))}
      </div>
      <Pager label="会话分页" {...pager} className="border-t border-stone-100 px-4 dark:border-stone-800" />
      {editing && <ConversationSettingsDialog conversations={editing} onClose={() => setEditing(null)} />}
    </Section>
  )
}

function ConversationRow({
  conversation,
  projects,
  checked,
  onCheck,
  onOpen,
}: {
  conversation: Conversation
  projects: string[]
  checked: boolean
  onCheck: () => void
  onOpen: () => void
}) {
  const { scope, keywords } = conversation.rules
  const tone = watchTone(conversation.watch)
  const abnormal = tone === 'error' || tone === 'paused' || tone === 'off'
  const error = tone === 'error' ? problemOf(conversation.watch.error ?? '', PLATFORMS[conversation.source].cli).short : null
  const status = abnormal ? (
    <span className={clsx('inline-flex items-center gap-1.5', error && 'text-red-600 dark:text-red-400')} title={watchLabel(conversation.watch)}>
      <StatusDot watch={conversation.watch} />
      {watchShort(conversation.watch)}
    </span>
  ) : null
  return (
    <div className={clsx('flex items-center transition-colors hover:bg-stone-50 dark:hover:bg-stone-800/40', checked && 'bg-accent-50/50 dark:bg-accent-500/5')}>
      <label className="flex min-h-11 cursor-pointer items-center self-stretch py-3 pr-3 pl-4">
        <input type="checkbox" checked={checked} onChange={onCheck} aria-label={`选择 ${conversation.name}`} className={checkbox} />
      </label>
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-4 text-left">
        <SourceBadge source={conversation.source} className="!size-8 shrink-0 !rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-fs14 font-medium">{conversation.name}</span>
          {error ? (
            <span className="block truncate text-fs12 text-red-600 dark:text-red-400" title={conversation.watch.error ?? undefined}>
              {error}
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-fs12 text-stone-500">
              <span className="shrink-0">{chatLabel(conversation.chat)}</span>
              <span className="truncate">· {projects.length ? projects.join('、') : '未关联项目'}</span>
              {status && <span className="shrink-0 md:hidden">· {status}</span>}
            </span>
          )}
        </span>
        <span className="hidden w-24 shrink-0 text-fs12 text-stone-600 md:block dark:text-stone-300">{status}</span>
        <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 md:w-52">
          <Pill tone={conversation.mode === 'draft' ? 'accent' : 'stone'} title="接收与 AI">{modeLabel(conversation.mode)}</Pill>
          {scope !== 'all' && (
            <Pill tone={SCOPE_TONE[scope]} title={scope === 'keywords' ? `需回复范围：${keywords.join('、')}` : '需回复范围'}>
              {scopeLabel(scope)}
              {scope === 'keywords' && keywords.length > 0 && ` · ${keywords.length}`}
            </Pill>
          )}
        </span>
        <ChevronRight className="size-4 shrink-0 text-stone-300 dark:text-stone-600" />
      </button>
    </div>
  )
}
