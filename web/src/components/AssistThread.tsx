import clsx from 'clsx'
import { Loader2, Send } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, api, newRequestId, type AssistantActivity, type AssistantTurn, type AssistantView, errorText } from '../api'
import { RECONNECTED_EVENT } from '../connection'
import { navigate } from '../router'
import { useActions, useData, useLoad } from '../state'
import { AiAnswerContent } from './AiAnswerContent'
import { ErrorBar, InlineError } from './Feedback'
import { Avatar } from './Avatar'
import { MessageText, MessageTime } from './MessageItem'
import { BUBBLE_WIDTH, Button, TOUCH, bubbleClass, composerBoxClass, composerInputClass, sendButtonClass, sendsOnEnter } from './ui'

/** 供空状态的示例问题使用：直接提交一个问题。 */
interface AssistContext {
  /** 有写请求进行中，或记录需要先刷新 */
  locked: boolean
  submit: (options?: { question?: string }) => Promise<void> | undefined
}

/** 管家的持续对话：记录以服务端为准；写请求失败不自动重放，只读取最新记录确认服务端是否已收到。 */
export function AssistThread({ onNavigate, draft, empty }: {
  /** 跳转前关闭所在的面板 */
  onNavigate: () => void
  /** 从别处带来的问题草稿（如任务详情的「问管家」），at 变化时填入输入框 */
  draft?: { text: string; at: number }
  empty: (ctx: AssistContext) => ReactNode
}) {
  const { versions } = useData()
  const { bump } = useActions()
  const loaded = useLoad(() => api.assistant(), [])
  const { setData } = loaded
  const view = loaded.data
  const input = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [offerRound, setOfferRound] = useState(false)
  const [restart, setRestart] = useState(false)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  // 已发出、还没回来的问题：先显示在对话里，回来后由服务端记录替换。
  const [asking, setAsking] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const seenVersion = useRef(versions.assistant)
  const [retryTick, setRetryTick] = useState(0)

  // 切回前台或网络恢复时，若有尚未成功同步的新版本，立刻重试一次。
  useEffect(() => {
    const kick = () => {
      if (document.visibilityState === 'visible' && seenVersion.current !== versions.assistant) {
        setRetryTick((n) => n + 1)
      }
    }
    window.addEventListener(RECONNECTED_EVENT, kick)
    window.addEventListener('focus', kick)
    document.addEventListener('visibilitychange', kick)
    return () => {
      window.removeEventListener(RECONNECTED_EVENT, kick)
      window.removeEventListener('focus', kick)
      document.removeEventListener('visibilitychange', kick)
    }
  }, [versions.assistant])

  // 钉钉群对话或后台管家/agent 更新了记录时自动刷新；只在拉取成功后推进 seenVersion，
  // 失败或被打断时保留未同步状态，切回前台或重连时自动补拉。
  useEffect(() => {
    if (versions.assistant === seenVersion.current || pending !== null) return
    const target = versions.assistant
    let cancelled = false
    void api.assistant().then((next) => {
      if (cancelled) return
      seenVersion.current = target
      setData(next)
      setNeedsRefresh(false)
    }).catch(() => {
      // 后台刷新失败不打断当前页面；保留 seenVersion，切回前台、重连或下次版本变化时自动重试。
    })
    return () => { cancelled = true }
  }, [versions.assistant, pending, retryTick, setData])

  useEffect(() => {
    if (!draft) return
    setText(draft.text)
    input.current?.focus()
  }, [draft])

  // 新的一轮、新的后台记录或发出问题后滚到底部。
  const turns = loaded.data?.turns.length
  const events = loaded.data?.activity.length
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [turns, events, asking])

  if (!view) {
    return <div className="flex-1 p-4">{loaded.error ? <ErrorBar message={loaded.error} onRetry={loaded.reload} /> : <p className="text-fs12 text-stone-400">加载中…</p>}</div>
  }
  const last = view.turns.at(-1)
  const needRound = !!last && last.status !== 'done'
  const askingRound = needRound || offerRound
  const locked = pending !== null || needsRefresh
  const canSend = !locked && !!text.trim() && (!askingRound || restart)
  // 问答和后台记录按时间排在同一个对话里；后台记录不算一轮，不影响确认最新一轮的操作。
  const timeline = [
    ...view.turns.map((turn) => ({ at: turn.created_at, turn })),
    ...view.activity.map((event) => ({ at: event.at, event })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

  function accept(next: AssistantView) {
    seenVersion.current = versions.assistant
    setData(next)
    setNeedsRefresh(false)
  }

  async function refresh() {
    setPending('refresh')
    try {
      accept(await api.assistant())
      setError(null)
    } catch (err) {
      setError(`记录刷新失败：${errorText(err)}`)
      setNeedsRefresh(true)
    } finally {
      setPending(null)
    }
  }

  async function run(kind: string, action: () => Promise<AssistantView>, onDone?: () => void, onFail?: () => void) {
    setPending(kind)
    setError(null)
    try {
      accept(await action())
      onDone?.()
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onFail?.()
      if (err instanceof ApiError && err.status === 400 && message.includes('新一轮')) setOfferRound(true)
      try {
        accept(await api.assistant())
      } catch (refreshError) {
        setNeedsRefresh(true)
        setError(`${message}；记录刷新失败：${errorText(refreshError)}。请刷新记录后继续。`)
      }
    } finally {
      setPending(null)
      setAsking(null)
    }
  }

  function submit(options?: { question?: string }) {
    const question = (options?.question ?? text).trim()
    if (locked || !question || (askingRound && !restart)) return
    setText('')
    setAsking(question)
    return run(
      'ask',
      () => api.discussAssistant({ question, request_id: newRequestId(), after: last?.id ?? null, ...(restart ? { restart: true } : {}) }),
      () => {
        setRestart(false)
        setOfferRound(false)
      },
      // 没发出去：问题放回输入框，不丢。
      () => setText((current) => current || question),
    )
  }

  /** 确认或取消一个待确认操作；执行后数据可能变了，全部刷新。 */
  function act(turn: number, index: number, confirm: boolean) {
    return run(`act-${index}`, () => api.actAssistant(turn, index, confirm), confirm ? bump : undefined)
  }

  /** 允许或拒绝 agent 运行中途的一次权限请求。 */
  function decidePermission(id: number, allow: boolean) {
    return run(`perm-${id}`, () => api.decideAgentPermission(id, allow))
  }

  return (
    <>
      <div ref={list} className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="text-fs12 text-stone-500 dark:text-stone-400">只读 AI 可读会话的内容；修改和发送都要你确认后才执行。</p>
          <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={pending !== null}>刷新记录</Button>
        </div>
        {view.turns.length === 0 && !asking && empty({ locked, submit })}
        {(timeline.length > 0 || asking) && (
          <ol className="space-y-5">
            {timeline.map((item) => 'turn' in item ? (
              <Turn
                key={`turn-${item.turn.id}`}
                turn={item.turn}
                onNavigate={onNavigate}
                acting={pending?.startsWith('act-') ? Number(pending.slice(4)) : null}
                onAct={item.turn.id === last?.id && !locked ? (index, confirm) => void act(item.turn.id, index, confirm) : undefined}
              />
            ) : (
              <li key={`${item.event.kind}-${item.event.kind === 'permission' ? item.event.id : 'task_id' in item.event ? item.event.task_id : item.event.message_id}-${item.at}`}>
                <Bubble at={item.at}>
                  <Activity
                    event={item.event}
                    onNavigate={onNavigate}
                    deciding={pending?.startsWith('perm-') ? Number(pending.slice(5)) : null}
                    onDecidePermission={!locked ? (id, allow) => void decidePermission(id, allow) : undefined}
                  />
                </Bubble>
              </li>
            ))}
            {asking && (
              <li className="space-y-3">
                <Bubble mine><MessageText text={asking} /></Bubble>
                <Bubble>
                  <p role="status" className="flex items-center gap-1.5 text-stone-500 dark:text-stone-400">
                    <Loader2 className="size-3.5 animate-spin" />
                    正在查询并回复…
                  </p>
                </Bubble>
              </li>
            )}
          </ol>
        )}
      </div>
      <div className="space-y-2 border-t border-stone-200 px-3 py-2.5 dark:border-stone-800">
        {askingRound && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-fs12 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            <p>
              {last?.status === 'unknown'
                ? '上一轮可能仍在处理，可先刷新查看结果；不会自动重试。'
                : needRound
                  ? '上一轮未完成或失败，不会自动重试。'
                  : '不能沿用之前的对话。'}
              继续需要新一轮：不再沿用之前的对话，旧记录保留；之前的请求可能已送达模型并计费。
            </p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {last?.status === 'unknown' && (
                <button
                  type="button"
                  onClick={() => void refresh()}
                  disabled={pending !== null}
                  className="rounded-md bg-amber-200 px-2 py-1 font-medium hover:bg-amber-300 disabled:opacity-50 dark:bg-amber-500/30 dark:hover:bg-amber-500/40"
                >
                  {pending === 'refresh' ? '刷新中…' : '刷新查看结果'}
                </button>
              )}
              <button
                type="button"
                aria-pressed={restart}
                onClick={() => setRestart(!restart)}
                className="rounded-md border border-amber-300 px-2 py-1 font-medium hover:bg-amber-100 aria-pressed:bg-amber-200 dark:border-amber-500/40 dark:hover:bg-amber-500/20"
              >
                {restart ? '已选择新一轮（点击取消）' : '开始新一轮'}
              </button>
            </div>
          </div>
        )}
        <div className={clsx(composerBoxClass, 'flex items-end gap-2 py-1.5 pr-1.5 pl-3')}>
          <textarea
            ref={input}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (sendsOnEnter(event)) {
                event.preventDefault()
                void submit()
              }
            }}
            rows={Math.min(6, Math.max(1, text.split('\n').length))}
            maxLength={4000}
            disabled={pending !== null}
            aria-label="向管家提问"
            placeholder={TOUCH ? '问管家' : '问管家（Enter 发送，Shift + Enter 换行）'}
            className={clsx(composerInputClass, 'flex-1 py-0.5')}
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSend}
            className={sendButtonClass}
          >
            {pending === 'ask' ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {restart ? '新一轮提问' : '提问'}
          </button>
        </div>
        <InlineError message={error} />
      </div>
    </>
  )
}

function Turn({ turn, onNavigate, onAct, acting }: {
  turn: AssistantTurn
  onNavigate: () => void
  onAct?: (index: number, confirm: boolean) => void
  acting: number | null
}) {
  return (
    <li className="space-y-3">
      {turn.new_round && <p className="border-t border-dashed border-stone-200 pt-2 text-center text-fs12 text-stone-400 dark:border-stone-700">新一轮：以下不沿用之前的对话</p>}
      <Bubble mine at={turn.created_at} via={turn.request_id.startsWith('dingtalk-') ? '钉钉群' : undefined}><MessageText text={turn.question} /></Bubble>
      <Bubble>
        {turn.status === 'done' && turn.result && <AiAnswerContent result={turn.result} onNavigate={onNavigate} onAct={onAct} acting={acting} />}
        {turn.status === 'failed' && <p role="alert" className="break-words text-red-600 dark:text-red-400">失败：{turn.error ?? '未返回原因'}</p>}
        {turn.status === 'unknown' && <p className="text-amber-700 dark:text-amber-300">结果未知：调用未完成或结果未能确认，不会自动重试，请求可能已计费。</p>}
      </Bubble>
    </li>
  )
}

const PERMISSION_STATUS: Record<'allowed' | 'denied' | 'expired', [string, string]> = {
  allowed: ['已允许', 'text-emerald-700 dark:text-emerald-400'],
  denied: ['已拒绝', 'text-stone-400'],
  expired: ['已超时', 'text-stone-400'],
}

/** 管家在后台做的一件事：建或挂任务、起草代答/追问、agent 权限请求或运行结果；可直接打开任务或会话。 */
function Activity({ event, onNavigate, deciding, onDecidePermission }: {
  event: AssistantActivity
  onNavigate: () => void
  deciding?: number | null
  onDecidePermission?: (id: number, allow: boolean) => void
}) {
  const { openTaskDetail } = useActions()
  if (event.kind === 'permission') {
    const busy = deciding === event.id
    return (
      <div className="space-y-1.5">
        <p className="text-fs12 text-stone-400">agent 权限请求</p>
        <p>任务「{event.title}」请求执行 <code className="font-mono">{event.tool}</code>：</p>
        <p className="rounded bg-stone-100 px-2 py-1 font-mono text-fs12 break-all text-stone-700 dark:bg-stone-800 dark:text-stone-200">{event.summary}</p>
        {event.status === 'pending' ? (
          onDecidePermission ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button size="sm" variant="primary" disabled={deciding !== null} onClick={() => onDecidePermission(event.id, true)} className="max-md:min-h-11">
                {busy ? '处理中…' : '仅允许这一次'}
              </Button>
              <Button size="sm" variant="ghost" disabled={deciding !== null} onClick={() => onDecidePermission(event.id, false)} className="max-md:min-h-11">
                拒绝
              </Button>
            </div>
          ) : <p className="text-fs12 text-stone-400">待授权</p>
        ) : (
          <p className={clsx('text-fs12', PERMISSION_STATUS[event.status][1])}>{PERMISSION_STATUS[event.status][0]}</p>
        )}
        <button onClick={() => { onNavigate(); openTaskDetail(event.task_id) }} className="text-fs12 text-accent-600 hover:underline">查看任务</button>
      </div>
    )
  }
  if ('message_id' in event) {
    const label = event.action === 'reply' ? '起草了建议代答（未自动发送）' : '需求还不明确，起草了建议追问（未建任务、未自动发送）'
    return (
      <div className="space-y-1">
        <p className="text-fs12 text-stone-400">后台处理</p>
        <p>「{event.conversation}」里有消息超时未回，{label}。</p>
        {event.draft && <p className="rounded bg-stone-100 px-2 py-1 text-fs12 whitespace-pre-wrap text-stone-700 dark:bg-stone-800 dark:text-stone-200">{event.draft}</p>}
        {event.reason && <p className="text-fs12 text-stone-500 dark:text-stone-400">{event.reason}</p>}
        <button
          onClick={() => { onNavigate(); navigate({ name: 'messages', conversation: event.conversation_id, anchor: event.message_id }) }}
          className="text-fs12 text-accent-600 hover:underline"
        >
          查看会话
        </button>
      </div>
    )
  }
  const task = <>任务「{event.title}」</>
  let text: ReactNode
  let note: string | null = null
  if (event.kind === 'butler') {
    text = event.action === 'create'
      ? <>「{event.conversation}」里有消息超时未回，新建了{task}。</>
      : <>「{event.conversation}」里的新消息，挂到了{task}。</>
    note = event.reason
  } else if (event.status === 'done') {
    text = event.commits === 0
      ? <>agent 评估了{task}：未改代码，待你确认。</>
      : <>agent 改完了{task}：分支 <code className="font-mono">{event.branch}</code>，{event.commits ?? '?'} 个提交，待你审阅。</>
    note = event.headline
  } else if (event.status === 'failed' || event.status === 'unknown') {
    text = <>agent 没完成{task}{event.status === 'unknown' ? '，结果未知' : ''}。</>
    note = event.error
  } else {
    text = <>{event.by === 'ai' ? '已把' : '你把'}{task}交给 agent，正在处理。</>
  }
  return (
    <div className="space-y-1">
      <p className="text-fs12 text-stone-400">后台处理</p>
      <p>{text}</p>
      {note && <p className="text-fs12 text-stone-500 dark:text-stone-400">{note}</p>}
      <button onClick={() => { onNavigate(); openTaskDetail(event.task_id) }} className="text-fs12 text-accent-600 hover:underline">查看任务</button>
    </div>
  )
}

/** 和消息页同一套气泡：我的问题在右，管家的答复在左、带头像。 */
function Bubble({ mine = false, at, via, children }: { mine?: boolean; at?: string; via?: string; children: ReactNode }) {
  return (
    <div className={clsx('flex gap-2.5', mine && 'flex-row-reverse')}>
      {!mine && <Avatar name="管家" />}
      <div className={clsx('flex min-w-0 flex-col', BUBBLE_WIDTH, mine ? 'items-end' : 'items-start')}>
        <div className={bubbleClass(mine)}>{children}</div>
        {at && (
          <div className="mt-0.5 flex gap-1.5 px-1 text-fs12 leading-5 text-stone-400">
            {via && <span>来自{via}</span>}
            <MessageTime at={at} withDate />
          </div>
        )}
      </div>
    </div>
  )
}
