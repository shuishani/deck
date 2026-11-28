import clsx from 'clsx'
import type { MouseEvent } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AiAnswer, AiReference, AssistantAction } from '../api'
import { href, navigate } from '../router'
import { MARKDOWN } from './Markdown'
import { useActions } from '../state'
import { Button } from './ui'

const STATUS: Partial<Record<AssistantAction['status'], [string, string]>> = {
  running: ['执行中…', 'text-stone-500'],
  cancelled: ['已取消', 'text-stone-400'],
  expired: ['已过期：之后又提问了，需要时请让管家重新生成', 'text-stone-400'],
}

/** 一个待确认操作：确认后才执行；结果以服务端回执为准。 */
function ActionCard({ action, onAct, busy, onOpenTask, onOpenConversation }: {
  action: AssistantAction
  onAct?: (confirm: boolean) => void
  busy: boolean
  onOpenTask: (id: number) => void
  onOpenConversation: (id: number) => void
}) {
  const { status, receipt } = action
  const shown = STATUS[status]
  return (
    <li className="space-y-1.5 border-l-2 border-stone-200 pl-2.5 text-fs12 dark:border-stone-700">
      <p className="break-words whitespace-pre-wrap text-stone-700 dark:text-stone-200">{action.summary}</p>
      {status === 'pending' && (
        onAct ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => onAct(true)} disabled={busy} className="max-md:min-h-11">
              {busy ? '处理中…' : action.type === 'send_message' ? '确认发送' : '确认执行'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onAct(false)} disabled={busy} className="max-md:min-h-11">取消</Button>
            {action.type === 'send_message' && <span className="text-stone-500">发送前请核对会话和正文。</span>}
          </div>
        ) : <p className="text-stone-400">待确认</p>
      )}
      {status === 'done' && receipt && (
        <p role="status" className="text-emerald-700 dark:text-emerald-400">
          {receipt.text}
          {receipt.task_id !== undefined && <button onClick={() => onOpenTask(receipt.task_id!)} className="ml-2 text-accent-600 hover:underline">查看任务</button>}
          {receipt.conversation_id !== undefined && <button onClick={() => onOpenConversation(receipt.conversation_id!)} className="ml-2 text-accent-600 hover:underline">查看会话</button>}
        </p>
      )}
      {(status === 'failed' || status === 'unknown') && (
        <p role="alert" className={clsx('break-words', status === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-300')}>
          {status === 'failed' ? '执行失败' : '结果未知'}：{action.error}
        </p>
      )}
      {shown && <p className={shown[1]}>{shown[0]}</p>}
    </li>
  )
}

/** 带引用链接、待确认操作和用量的 AI 答复。onNavigate 在跳转前关闭所在的面板；onAct 只给最新一轮。 */
export function AiAnswerContent({ result, onNavigate, onAct, acting = null }: {
  result: AiAnswer
  onNavigate: () => void
  onAct?: (index: number, confirm: boolean) => void
  acting?: number | null
}) {
  const { answer, references, context, usage, actions } = result
  const { openTaskDetail } = useActions()
  const byMark = new Map(references.map((ref) => [`[${ref.kind === 'task' ? 'T' : 'M'}${ref.id}]`, ref]))
  const link = (ref: AiReference) => ({
    href: ref.kind === 'task' ? href({ name: 'tasks' }) : href({ name: 'messages', conversation: ref.conversation_id, anchor: ref.id }),
    onClick: (event: MouseEvent) => {
      onNavigate()
      if (ref.kind === 'task') {
        event.preventDefault()
        openTaskDetail(ref.id)
      }
    },
  })
  return (
    <div className="min-w-0 max-w-full space-y-2">
      {answer.trim() && (
        <div className="min-w-0 max-w-full leading-[1.6] text-stone-800 [overflow-wrap:anywhere] dark:text-stone-200">
          {/* 引用标记换成站内链接；没读过的编号保持原样。 */}
          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              ...MARKDOWN,
              a: ({ href: target, children }) => {
                const ref = target?.startsWith('#ref-') ? byMark.get(`[${target.slice(5)}]`) : undefined
                return ref
                  ? <a {...link(ref)} className="text-accent-600 hover:underline">{children}</a>
                  : <a href={target} target="_blank" rel="noreferrer" className="text-accent-600 hover:underline">{children}</a>
              },
            }}
          >
            {answer.replace(/\[[MT]\d+\]/g, (mark) => (byMark.has(mark) ? `[\\${mark.slice(0, -1)}\\]](#ref-${mark.slice(1, -1)})` : mark))}
          </Markdown>
        </div>
      )}
      {actions.length > 0 && (
        <ul aria-label="待确认操作" className="space-y-1.5">
          {actions.map((action, index) => (
            <ActionCard
              key={index}
              action={action}
              busy={acting !== null}
              onAct={onAct && ((confirm) => onAct(index, confirm))}
              onOpenTask={(id) => { onNavigate(); openTaskDetail(id) }}
              onOpenConversation={(id) => { onNavigate(); navigate({ name: 'messages', conversation: id }) }}
            />
          ))}
        </ul>
      )}
      {references.length > 0 && (
        <ul className="space-y-1 border-t border-stone-200 pt-2 text-fs12 dark:border-stone-700">
          {references.map((ref) => (
            <li key={`${ref.kind}-${ref.id}`}>
              <a {...link(ref)} className="block min-w-0 rounded px-1 py-0.5 hover:bg-stone-200/70 dark:hover:bg-stone-700/60">
                <span className="text-stone-400">{ref.kind === 'task' ? '任务' : '消息'} #{ref.id} · </span>
                <span className="font-medium">{ref.title}</span>
                <span className="line-clamp-2 break-words text-stone-500">{ref.text}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="text-fs12 text-stone-400">
        {[
          context.messages > 0 && `查阅 ${context.messages} 条消息`,
          context.tasks > 0 && `${context.tasks} 个任务`,
          context.limited && '部分结果过长已截断',
          `${usage.input_tokens + usage.output_tokens} token`,
        ].filter(Boolean).join(' · ')}
      </p>
    </div>
  )
}
