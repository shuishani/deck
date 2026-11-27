import clsx from 'clsx'
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api, type Source, type SourceHealth, type OverviewConversation, errorText } from '../../api'
import { ErrorBar } from '../../components/Feedback'
import { Disclosure, SectionHeader } from '../../components/SettingsLayout'
import { SourceBadge, problemOf, watchTone } from '../../components/SourceBadge'
import { Pill, type Tone } from '../../components/Tags'
import { useToast } from '../../components/Toast'
import { Switch } from '../../components/ui'
import { shortTime, shortVersion } from '../../format'
import { PLATFORMS, type Platform } from '../../platforms'
import { useLoad, useActions, useData, useSubmit } from '../../state'
import { ConversationList } from './Chats'
import { Retention } from './Retention'

/** 设置 → 会话：deck 从哪些平台拉哪些会话、存多久。 */
export function Connections({ source }: { source?: Source }) {
  const { conversations, versions } = useData()
  const { bump } = useActions()
  const toast = useToast()
  const sources = useLoad(() => api.sources(), [versions.health, versions.config])
  const paused = new Set(sources.data?.sources.filter((s) => s.paused).map((s) => s.source))
  // 点平台卡片上的异常数：列表按这个平台筛选并滚过去，异常会话排在最前。
  const [picked, setPicked] = useState<{ source?: Source; at: number }>({ source, at: 0 })

  function showChats(source: Source) {
    setPicked({ source, at: Date.now() })
    requestAnimationFrame(() => document.getElementById('chats')?.scrollIntoView({ behavior: 'smooth' }))
  }

  async function toggle(source: Source, name: string, pause: boolean) {
    try {
      await api.setSourcePaused(source, pause)
      toast(pause ? `已暂停 ${name} 监听，恢复后将补齐期间的消息` : `已恢复 ${name} 监听`)
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    }
  }

  return (
    <div className="space-y-8">
      <section>
      <SectionHeader title="平台" />
      {sources.error && (
        <div className="mb-3">
          <ErrorBar message={sources.error} onRetry={sources.reload} />
        </div>
      )}
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
        {Object.values(PLATFORMS).map((platform) => (
          <PlatformCard
            key={platform.source}
            {...platform}
            health={sources.data?.sources.find((s) => s.source === platform.source)?.health}
            paused={paused.has(platform.source)}
            loaded={!!sources.data}
            onToggle={(pause) => toggle(platform.source, platform.name, pause)}
            conversations={conversations.filter((g) => g.source === platform.source)}
            onShowChats={() => showChats(platform.source)}
          />
        ))}
      </div>
      </section>
      <Retention />
      <ConversationList key={picked.at} initialSource={picked.source} />
    </div>
  )
}

const STATE = {
  realtime: { label: '监听中', tone: 'green' },
  poll: { label: '监听中', tone: 'green' },
  error: { label: '异常', tone: 'red' },
  paused: { label: '已暂停', tone: 'muted' },
  idle: { label: '未使用', tone: 'muted' },
} satisfies Record<string, { label: string; tone: Tone }>

function PlatformCard({
  source,
  name,
  cli,
  conversations,
  health,
  paused,
  loaded,
  onToggle,
  onShowChats,
}: Platform & {
  conversations: OverviewConversation[]
  health?: SourceHealth
  paused: boolean
  loaded: boolean
  onToggle: (pause: boolean) => void
  onShowChats: () => void
}) {
  const { bump } = useActions()
  const toast = useToast()
  const { busy: syncing, run } = useSubmit((message) => toast(message, 'error'))
  const errors = conversations.filter((g) => watchTone(g.watch) === 'error')
  const realtime = conversations.some((g) => watchTone(g.watch) === 'realtime')
  const loginBad = !!health && (health.auth_state === 'missing' || health.auth_state === 'needs_login')
  const unhealthy = !!health && (!health.available || !!health.error || loginBad)
  const state: keyof typeof STATE = paused ? 'paused' : unhealthy || errors.length ? 'error' : !conversations.length ? 'idle' : realtime ? 'realtime' : 'poll'
  // 平台级问题（版本、登录、工具）只列一次；单个会话的异常在会话列表里看。
  const problems = new Map<string, string>()
  const note = (text: string, fallback: string) => {
    const problem = problemOf(text, cli)
    const title = problem.hint ? problem.short : fallback
    if (!problems.has(title)) problems.set(title, text)
  }
  if (health?.error) note(health.error, `${name}命令行工具`)
  if (loginBad) note(health!.auth_state === 'missing' ? 'not logged in' : 'reauthentication_required', `${name}登录`)
  for (const g of errors) if (g.watch.error && problemOf(g.watch.error, cli).platform) note(g.watch.error, name)
  const login = health ? { configured: '已登录', missing: '未登录', needs_login: '需重新登录', unknown: '登录状态未知' }[health.auth_state] : null
  const receive = conversations.length && !paused && !realtime ? '推送中断，定时拉取' : '实时推送'

  function syncNow() {
    return run(async () => {
      const { results } = await api.sync(undefined, source)
      const failed = results.filter((r) => r.error)
      const added = results.reduce((sum, r) => sum + r.added, 0)
      toast(failed.length ? `${failed.length} 个会话同步失败，原因见卡片` : added ? `已同步，新增 ${added} 条消息` : '已同步，没有新消息', failed.length ? 'error' : 'success')
      bump()
    })
  }

  return (
    <section className="flex flex-col overflow-hidden rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
      <header className="flex items-center gap-3 px-4 pt-4 pb-3">
        <SourceBadge source={source} className={clsx('!size-9 shrink-0 !rounded-lg !text-fs14', paused && 'opacity-50')} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-fs15 font-semibold">{name}</h4>
            <Pill dot tone={STATE[state].tone}>{STATE[state].label}</Pill>
          </div>
          <p className="mt-0.5 truncate text-fs12 text-stone-500">
            {health ? (
              <>
                {health.account || '账号未知'} · <span className={clsx(loginBad && 'text-red-600 dark:text-red-400')}>{login}</span>
              </>
            ) : (
              '正在读取账号…'
            )}
          </p>
        </div>
        {loaded && (
          <span title={paused ? `恢复 ${name} 监听` : `暂停 ${name} 监听：不再接收新消息，仍可发送`}>
            <Switch checked={!paused} onChange={(on) => onToggle(!on)} label={<span className="sr-only">{name}监听</span>} />
          </span>
        )}
      </header>

      {problems.size > 0 && (
        <ul className="space-y-2 px-4 pb-3">
          {[...problems].map(([title, text]) => (
            <Problem key={title} title={title} text={text} cli={cli} />
          ))}
        </ul>
      )}

      <div className={clsx('flex-1 space-y-3 border-t border-stone-100 px-4 py-3 dark:border-stone-800', paused && 'opacity-60')}>
        {errors.length > 0 && (
          <button
            onClick={onShowChats}
            title="在下方会话列表里查看"
            className="flex min-h-11 w-full items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-left text-fs13 font-medium text-red-700 transition-colors hover:bg-red-100 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/15"
          >
            <span className="min-w-0 flex-1">{errors.length} 个会话监听异常</span>
            <ChevronRight className="size-4 shrink-0" />
          </button>
        )}
        {conversations.length ? (
          <dl>
            <Fact label="接收方式">{receive}</Fact>
          </dl>
        ) : (
          <p className="text-fs12 text-stone-500">暂无会话，有新消息时自动出现。</p>
        )}
        <Disclosure summary="连接详情" className="text-fs12 text-stone-500 dark:text-stone-400">
          <dl className="space-y-1.5 pt-1">
            <Fact label="命令行工具">
              <span className="font-mono text-fs12" title={health?.version || undefined}>
                {cli} {health ? shortVersion(health.version) : '…'}
              </span>
            </Fact>
            <Fact label="登录凭据">
              {health?.expires_at ? `${shortTime(health.expires_at)} 到期 · 自动续期` : `由 ${cli} 管理`}
            </Fact>
          </dl>
          <p className="mt-2">登录状态读取自本机，未联网验证。</p>
        </Disclosure>
      </div>

      {conversations.length > 0 && !paused && (
        <footer className="flex justify-end border-t border-stone-100 px-2 py-1.5 dark:border-stone-800">
          <button
            onClick={() => void syncNow()}
            disabled={syncing}
            title="立即同步这个平台的会话"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-fs12 font-medium text-stone-600 hover:bg-stone-100 disabled:opacity-50 dark:text-stone-300 dark:hover:bg-stone-800"
          >
            <RefreshCw className={clsx('size-3.5', syncing && 'animate-spin')} />
            {syncing ? '同步中' : '立即同步'}
          </button>
        </footer>
      )}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-4">
      <dt className="shrink-0 text-fs12 text-stone-500">{label}</dt>
      <dd className="min-w-0 text-right text-fs13 text-stone-800 [overflow-wrap:anywhere] dark:text-stone-100">{children}</dd>
    </div>
  )
}

/** 平台问题：有处理办法时显示办法，原文可展开。 */
function Problem({ title, text, cli }: { title: string; text: string; cli: string }) {
  const [open, setOpen] = useState(false)
  const { hint } = problemOf(text, cli)
  return (
    <li className="flex gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-fs12 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 leading-relaxed">{hint ?? text}</p>
        {hint && (
          <>
            <button onClick={() => setOpen(!open)} className="mt-1 inline-flex items-center gap-0.5 text-red-700/80 hover:underline dark:text-red-300/80">
              <ChevronDown className={clsx('size-3 transition-transform', open && 'rotate-180')} />
              {open ? '收起原始错误' : '查看原始错误'}
            </button>
            {open && <p className="mt-1 font-mono text-fs12 break-all text-red-700/90 dark:text-red-300/90">{text}</p>}
          </>
        )}
      </div>
    </li>
  )
}
