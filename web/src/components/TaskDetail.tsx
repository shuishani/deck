import clsx from 'clsx'
import { CalendarDays, Crosshair, MessageSquareReply, Sparkles, X } from 'lucide-react'
import { useState } from 'react'
import { api, type Message, type Task, errorText } from '../api'
import { dueDate, fullTime, shortTime } from '../format'
import { href } from '../router'
import { useLoad, useActions, useData } from '../state'
import { levelOf } from '../levels'
import { statuses, useTaskActions, useTaskReply } from '../tasks'
import { AgentRuns } from './AgentRuns'
import { ErrorBar, MessageSkeleton } from './Feedback'
import { MessageItem } from './MessageItem'
import { AiTag, ProjectTag } from './Tags'
import { useToast } from './Toast'
import { Button, Dialog, inputClass, Select } from './ui'

export function TaskDetail({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { versions, overview, config } = useData()
  const { bump, openAskAi } = useActions()
  const toast = useToast()
  const replyInConversation = useTaskReply()
  const [removing, setRemoving] = useState<number | null>(null)
  const detail = useLoad(() => (id === null ? Promise.resolve(null) : api.task(id)), [id, versions.tasks, versions.messages, versions.assistant])

  if (id === null) return null
  const data = detail.data?.task.id === id ? detail.data : null
  const task = data?.task

  async function unlink(message: Message) {
    setRemoving(message.id)
    try {
      await api.unlinkTaskMessage(id!, message.id)
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setRemoving(null)
    }
  }

  return (
    <Dialog
      open
      fullScreenMobile
      onClose={onClose}
      width="max-w-2xl"
      title={task ? task.title : '任务'}
      footer={
        task && (config?.ai_ready || task.source) && (
          <>
            {config?.ai_ready && (
              <Button
                onClick={() => openAskAi(`关于任务 #${task.id}「${task.title}」：`)}
              >
                <Sparkles className="size-3.5" />
                问管家
              </Button>
            )}
            {task.source && (
              <Button
                variant="primary"
                onClick={() => {
                  onClose()
                  void replyInConversation(task)
                }}
              >
                <MessageSquareReply className="size-3.5" />
                回群说明进展
              </Button>
            )}
          </>
        )
      }
    >
      {detail.error && !data && <ErrorBar message={detail.error} onRetry={detail.reload} />}
      {!data && !detail.error && <MessageSkeleton rows={3} />}
      {task && data && (
        <div className="space-y-4">
          <Meta task={task} projectName={overview?.find((p) => p.key === task.project)?.name} />
          {task.description && (
            <p className="text-fs13 leading-relaxed whitespace-pre-wrap text-stone-600 dark:text-stone-300">{task.description}</p>
          )}
          <AgentRuns task={task} runs={data.agent_runs} repo={!!overview?.find((p) => p.key === task.project)?.repo} />
          {data.messages.length + data.missing.length > 0 && (
            <details>
              <summary className="min-h-9 cursor-pointer content-center text-fs13 font-semibold">
                相关消息 <span className="ml-1 text-fs12 font-normal text-stone-400 tabular-nums">{data.messages.length + data.missing.length}</span>
              </summary>
              <ol className="mt-1 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
                {data.messages.map((message) => {
                  const primary = task.source?.message_id === message.id
                  return (
                    <li key={message.id}>
                      <MessageItem message={{ ...message, tasks: message.tasks?.filter((t) => t.id !== task.id) }} variant="list" showConversation />
                      <div className="flex items-center gap-1 px-3 pb-2 pl-[3.25rem] text-fs12">
                        {primary && (
                          <span className="rounded bg-stone-100 px-1.5 leading-[18px] text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                            来源
                          </span>
                        )}
                        <a
                          href={href({ name: 'messages', conversation: message.conversation_id, anchor: message.id })}
                          onClick={onClose}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800 dark:hover:bg-stone-800 dark:hover:text-stone-200"
                        >
                          <Crosshair className="size-3" />
                          定位原消息
                        </a>
                        {!primary && (
                          <button
                            onClick={() => void unlink(message)}
                            disabled={removing === message.id}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-stone-500 hover:bg-stone-100 hover:text-red-600 disabled:opacity-50 dark:hover:bg-stone-800"
                          >
                            <X className="size-3" />
                            移出任务
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
                {data.missing.length > 0 && (
                  <li className="px-3 py-2.5 text-fs12 text-stone-400">
                    {data.missing.length} 条消息已过保留期限被清理
                    {task.source && data.missing.includes(task.source.message_id) && (
                      <span>；来源消息原文：{task.source.sender_name}：{task.source.text}</span>
                    )}
                  </li>
                )}
              </ol>
            </details>
          )}
          <Resolution key={`resolution-${task.id}`} task={task} />
        </div>
      )}
    </Dialog>
  )
}

function Meta({ task, projectName }: { task: Task; projectName?: string }) {
  const priority = levelOf(task.priority)
  const { update } = useTaskActions()
  return (
    <div className="flex flex-wrap items-center gap-2 text-fs12 text-stone-500 dark:text-stone-400">
      <Select
        value={task.status}
        options={statuses}
        onChange={(status) => void update(task.id, { status })}
        label="任务状态"
        className="!h-7 !text-fs12 max-md:!h-9"
      />
      <span className="inline-flex items-center gap-1">
        <span className={clsx('size-2 rounded-full', priority.dot)} />
        优先级{priority.label}
      </span>
      {task.project && <ProjectTag name={projectName ?? task.project} />}
      {task.due && (
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="size-3" />
          截止 {dueDate(task.due)}
        </span>
      )}
      {task.created_by === 'ai' && <AiTag />}
      <span className="ml-auto" title={fullTime(task.created_at)}>
        创建于 {shortTime(task.created_at)}
      </span>
    </div>
  )
}

/** 处理记录，可由人工保存或管家按指令写入；保存不会改变任务状态。服务端值变化时同步，但不覆盖正在编辑的未保存文本。 */
function Resolution({ task }: { task: Task }) {
  const { update } = useTaskActions()
  const toast = useToast()
  const [open, setOpen] = useState(!!task.resolution.trim())
  const [text, setText] = useState(task.resolution)
  const [base, setBase] = useState(task.resolution)
  const [outdated, setOutdated] = useState(false)
  const [busy, setBusy] = useState(false)
  const dirty = text !== task.resolution
  if (task.resolution !== base) {
    setBase(task.resolution)
    if (text === base) setText(task.resolution)
    if (task.resolution.trim()) setOpen(true)
    setOutdated(text !== base && text !== task.resolution)
  }

  async function save() {
    setBusy(true)
    const ok = await update(task.id, { resolution: text.trim() })
    setBusy(false)
    if (ok) {
      const next = text.trim()
      setText(next)
      setOutdated(false)
      if (!next) setOpen(false)
      toast('已保存处理记录')
    }
  }

  if (!open) {
    return (
      <section className="flex items-center justify-between gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
        <h3 className="text-fs13 font-semibold">处理记录</h3>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          添加记录
        </Button>
      </section>
    )
  }

  return (
    <section className="border-t border-stone-100 pt-3 dark:border-stone-800">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-fs13 font-semibold">处理记录</h3>
        <span className="text-fs12 text-stone-400">保存不改变任务状态</span>
      </header>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={4}
        maxLength={8000}
        disabled={busy}
        aria-label="处理记录"
        placeholder={'原因：\n处理方式：\n验证结果：\n未核对：'}
        className={`${inputClass} resize-y leading-[1.6]`}
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        {dirty && <span className="text-fs12 text-stone-400">{outdated ? '已在别处更新，保存将覆盖' : '有未保存的修改'}</span>}
        {!task.resolution.trim() && !dirty && (
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>收起</Button>
        )}
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={!dirty || busy}>
          {busy ? '保存中…' : '保存处理记录'}
        </Button>
      </div>
    </section>
  )
}
