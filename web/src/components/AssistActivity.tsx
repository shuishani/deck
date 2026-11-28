import clsx from 'clsx'
import type { ReactNode } from 'react'
import type { AssistantActivity } from '../api'
import { navigate } from '../router'
import { useActions } from '../state'
import { Button } from './ui'

const PERMISSION_STATUS: Record<'allowed' | 'denied' | 'expired', [string, string]> = {
  allowed: ['已允许', 'text-emerald-700 dark:text-emerald-400'],
  denied: ['已拒绝', 'text-stone-400'],
  expired: ['已超时', 'text-stone-400'],
}

/** 管家在后台做的一件事：建或挂任务、起草代答/追问、agent 权限请求或运行结果；可直接打开任务或会话。 */
export function AssistActivity({ event, onNavigate, deciding, onDecidePermission }: {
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
    const label = event.action === 'auto_reply'
      ? '已按「AI 回复」档直接代答'
      : event.action === 'auto_clarify'
        ? '需求还不明确，已按「AI 回复」档直接追问（未建任务）'
        : event.action === 'reply'
          ? '起草了建议代答（未自动发送）'
          : '需求还不明确，起草了建议追问（未建任务、未自动发送）'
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
