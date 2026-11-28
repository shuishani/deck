import clsx from 'clsx'
import { ImagePlus, Loader2, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, api, newRequestId, type AssistantTurn, type AssistantView, errorText } from '../api'
import { RECONNECTED_EVENT } from '../connection'
import { useActions, useData, useLoad } from '../state'
import { AiAnswerContent } from './AiAnswerContent'
import { AssistActivity } from './AssistActivity'
import { ErrorBar, InlineError } from './Feedback'
import { Avatar } from './Avatar'
import { MessageText, MessageTime } from './MessageItem'
import { Button, TOUCH, bubbleClass, chatColumnClass, chatScrollClass, composerActionsClass, composerBoxClass, composerFooterClass, composerInputClass, sendButtonClass, sendsOnEnter } from './ui'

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
  const [images, setImages] = useState<{ name: string; url: string }[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [offerRound, setOfferRound] = useState(false)
  const [restart, setRestart] = useState(false)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  // 已发出、还没回来的问题：先显示在对话里，回来后由服务端记录替换。
  const [asking, setAsking] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  // 只响应服务端版本变化（钉钉群对话或后台管家/agent 更新），不因本地 bump 重复拉取。
  const serverVersion = versions.assistant.split(':')[0]
  const seenVersion = useRef(serverVersion)
  const [retryTick, setRetryTick] = useState(0)

  // 切回前台或网络恢复时，若有尚未成功同步的新版本，立刻重试一次。
  useEffect(() => {
    const kick = () => {
      if (document.visibilityState === 'visible' && seenVersion.current !== serverVersion) {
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
  }, [serverVersion])

  // 钉钉群对话或后台管家/agent 更新了记录时自动刷新；只在拉取成功后推进 seenVersion，
  // 失败或被打断时保留未同步状态，切回前台或重连时自动补拉。
  useEffect(() => {
    if (serverVersion === seenVersion.current || pending !== null) return
    const target = serverVersion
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
  }, [serverVersion, pending, retryTick, setData])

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
  const canSend = !locked && (!!text.trim() || images.length > 0) && (!askingRound || restart)
  // 问答和后台记录按时间排在同一个对话里；后台记录不算一轮，不影响确认最新一轮的操作。
  const timeline = [
    ...view.turns.map((turn) => ({ at: turn.created_at, turn })),
    ...view.activity.map((event) => ({ at: event.at, event })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

  function accept(next: AssistantView) {
    seenVersion.current = serverVersion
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

  function addImages(files: FileList | File[]) {
    const picked = [...files].filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type))
    if (!picked.length) return
    const remain = Math.max(0, 4 - images.length)
    for (const file of picked.slice(0, remain)) {
      if (file.size > 4 * 1024 * 1024) {
        setError(`图片「${file.name}」超过 4MB，未添加`)
        continue
      }
      const reader = new FileReader()
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((cur) => (cur.length < 4 ? [...cur, { name: file.name || '图片', url: reader.result as string }] : cur))
        }
      }
      reader.readAsDataURL(file)
    }
  }

  function submit(options?: { question?: string }) {
    const attached = options?.question ? [] : images
    const question = (options?.question ?? text).trim() || (attached.length ? '请看附图' : '')
    if (locked || !question || (askingRound && !restart)) return
    setText('')
    if (attached.length) setImages([])
    setAsking(attached.length ? `${question}（附 ${attached.length} 张图）` : question)
    return run(
      'ask',
      () => api.discussAssistant({
        question,
        request_id: newRequestId(),
        after: last?.id ?? null,
        ...(restart ? { restart: true } : {}),
        ...(attached.length ? { images: attached.map((i) => i.url) } : {}),
      }),
      () => {
        setRestart(false)
        setOfferRound(false)
      },
      // 没发出去：问题和图片放回输入框，不丢。
      () => {
        setText((current) => current || (options?.question ?? text))
        if (attached.length) setImages((current) => (current.length ? current : attached))
      },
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
      <div ref={list} className={clsx(chatScrollClass, 'space-y-3 p-4')}>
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
                  <AssistActivity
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
      <div className={clsx(composerFooterClass, 'space-y-2')}>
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
        <div className={composerBoxClass}>
          {images.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 pt-2.5">
              {images.map((img, i) => (
                <span key={`${img.name}-${i}`} className="relative inline-block">
                  <img src={img.url} alt={img.name} className="size-14 rounded-lg border border-stone-200 object-cover dark:border-stone-700" />
                  <button
                    type="button"
                    onClick={() => setImages((cur) => cur.filter((_, idx) => idx !== i))}
                    aria-label={`移除图片 ${img.name}`}
                    className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-stone-800 text-white shadow hover:bg-stone-950"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
              if (files.length) addImages(files)
            }}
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
            className={composerInputClass}
          />
          <div className={composerActionsClass}>
            <div className="flex items-center gap-1">
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) addImages(e.target.files)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={pending !== null || images.length >= 4}
                aria-label="上传图片"
                title="上传图片（最多 4 张，也可直接粘贴截图）"
                className="inline-flex h-7 items-center rounded-md px-2 text-stone-500 hover:bg-stone-100 disabled:opacity-40 max-md:h-9 max-md:px-2.5 max-md:[&_svg]:size-[18px] dark:hover:bg-stone-800"
              >
                <ImagePlus className="size-4" />
              </button>
            </div>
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

/** 和消息页同一套气泡：我的问题在右，管家的答复在左、带头像。 */
function Bubble({ mine = false, at, via, children }: { mine?: boolean; at?: string; via?: string; children: ReactNode }) {
  return (
    <div className={clsx('flex gap-2.5', mine && 'flex-row-reverse')}>
      {!mine && <Avatar name="管家" />}
      <div className={chatColumnClass(mine)}>
        <div className={bubbleClass(mine)}>{children}</div>
        {at && (
          <div className="mt-0.5 flex gap-1.5 px-1 text-fs12 leading-5 text-stone-500 dark:text-stone-400">
            {via && <span>来自{via}</span>}
            <MessageTime at={at} withDate />
          </div>
        )}
      </div>
    </div>
  )
}
