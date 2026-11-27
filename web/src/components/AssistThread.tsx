import clsx from 'clsx'
import { Loader2, Send } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, api, newRequestId, type AssistantTurn, type AssistantView, errorText } from '../api'
import { useActions, useLoad } from '../state'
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

/** 全局助理的持续对话：记录以服务端为准；写请求失败不自动重放，只读取最新记录确认服务端是否已收到。 */
export function AssistThread({ onNavigate, draft, empty }: {
  /** 跳转前关闭所在的面板 */
  onNavigate: () => void
  /** 从别处带来的问题草稿（如任务详情的「问助理」），at 变化时填入输入框 */
  draft?: { text: string; at: number }
  empty: (ctx: AssistContext) => ReactNode
}) {
  const { bump } = useActions()
  const loaded = useLoad(() => api.assistant(), [])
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

  useEffect(() => {
    if (!draft) return
    setText(draft.text)
    input.current?.focus()
  }, [draft])

  // 新的一轮或发出问题后滚到底部。
  const turns = loaded.data?.turns.length
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [turns, asking])

  if (!view) {
    return <div className="flex-1 p-4">{loaded.error ? <ErrorBar message={loaded.error} onRetry={loaded.reload} /> : <p className="text-fs12 text-stone-400">加载中…</p>}</div>
  }
  const last = view.turns.at(-1)
  const needRound = !!last && last.status !== 'done'
  const askingRound = needRound || offerRound
  const locked = pending !== null || needsRefresh
  const canSend = !locked && !!text.trim() && (!askingRound || restart)

  function accept(next: AssistantView) {
    loaded.setData(next)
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

  return (
    <>
      <div ref={list} className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="text-fs12 text-stone-500 dark:text-stone-400">只读开启了 AI 分析的会话内容；修改和发送都要你确认后才执行。</p>
          <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={pending !== null}>刷新记录</Button>
        </div>
        {view.turns.length === 0 && !asking && empty({ locked, submit })}
        {(view.turns.length > 0 || asking) && (
          <ol className="space-y-5">
            {view.turns.map((turn) => (
              <Turn
                key={turn.id}
                turn={turn}
                onNavigate={onNavigate}
                acting={pending?.startsWith('act-') ? Number(pending.slice(4)) : null}
                onAct={turn.id === last?.id && !locked ? (index, confirm) => void act(turn.id, index, confirm) : undefined}
              />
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
            aria-label="向助理提问"
            placeholder={TOUCH ? '问助理' : '问助理（Enter 发送，Shift + Enter 换行）'}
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
      <Bubble mine at={turn.created_at}><MessageText text={turn.question} /></Bubble>
      <Bubble>
        {turn.status === 'done' && turn.result && <AiAnswerContent result={turn.result} onNavigate={onNavigate} onAct={onAct} acting={acting} />}
        {turn.status === 'failed' && <p role="alert" className="break-words text-red-600 dark:text-red-400">失败：{turn.error ?? '未返回原因'}</p>}
        {turn.status === 'unknown' && <p className="text-amber-700 dark:text-amber-300">结果未知：调用未完成或结果未能确认，不会自动重试，请求可能已计费。</p>}
      </Bubble>
    </li>
  )
}

/** 和消息页同一套气泡：我的问题在右，助理的答复在左、带头像。 */
function Bubble({ mine = false, at, children }: { mine?: boolean; at?: string; children: ReactNode }) {
  return (
    <div className={clsx('flex gap-2.5', mine && 'flex-row-reverse')}>
      {!mine && <Avatar name="助理" />}
      <div className={clsx('flex min-w-0 flex-col', BUBBLE_WIDTH, mine ? 'items-end' : 'items-start')}>
        <div className={bubbleClass(mine)}>{children}</div>
        {at && <div className="mt-0.5 px-1"><MessageTime at={at} withDate /></div>}
      </div>
    </div>
  )
}
