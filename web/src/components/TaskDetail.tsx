import clsx from 'clsx'
import { Bot, CalendarDays, Crosshair, MessageSquareReply, Sparkles, X } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { api, type AgentDiff, type AgentRun, type Message, type Task, errorText } from '../api'
import { dueDate, fullTime, shortTime } from '../format'
import { href } from '../router'
import { useLoad, useActions, useData } from '../state'
import { levelOf } from '../levels'
import { statuses, useTaskActions, useTaskReply } from '../tasks'
import { CopyIcon } from './Copy'
import { ErrorBar, MessageSkeleton } from './Feedback'
import { MessageItem } from './MessageItem'
import { AiTag, Pill, ProjectTag, type Tone } from './Tags'
import { useToast } from './Toast'
import { Button, Dialog, inputClass, Select } from './ui'

const MessageMarkdown = lazy(() => import('./Markdown'))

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
      onClose={onClose}
      width="max-w-2xl"
      title={task ? task.title : '任务'}
      footer={
        task && (config?.ai_ready || task.source) && (
          <>
            {config?.ai_ready && (
              <Button
                onClick={() => {
                  onClose()
                  openAskAi(`关于任务 #${task.id}「${task.title}」：`)
                }}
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
          <details>
            <summary className="min-h-9 cursor-pointer content-center text-fs13 font-semibold">
              相关消息 <span className="ml-1 text-fs12 font-normal text-stone-400 tabular-nums">{data.messages.length + data.missing.length}</span>
            </summary>
            <p className="mb-2 text-fs12 text-stone-400">通过消息的「转为任务」或「多选」关联更多消息。</p>
            <ol className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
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
              {data.messages.length + data.missing.length === 0 && (
                <li className="px-3 py-6 text-center text-fs12 text-stone-400">这个任务没有关联消息</li>
              )}
            </ol>
          </details>
          <Resolution key={`resolution-${task.id}`} task={task} />
        </div>
      )}
    </Dialog>
  )
}

const RISK_TONE: Record<'L0' | 'L1' | 'L2' | 'L3', Tone> = {
  L0: 'green',
  L1: 'sky',
  L2: 'amber',
  L3: 'red',
}

const RUN_STATUS: Record<AgentRun['status'], [string, Tone]> = {
  starting: ['启动中', 'amber'],
  running: ['运行中', 'sky'],
  done: ['已完成', 'green'],
  failed: ['未完成', 'red'],
  unknown: ['结果未知', 'amber'],
}

/** 交给 agent：项目填了本地仓库才能派；同一任务同时只跑一个。 */
function AgentRuns({ task, runs, repo }: { task: Task; runs: AgentRun[]; repo: boolean }) {
  const { bump } = useActions()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [diff, setDiff] = useState<AgentDiff | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [merging, setMerging] = useState(false)
  const [confirmMerge, setConfirmMerge] = useState(false)
  const [feedback, setFeedback] = useState('')
  const running = runs.some((run) => run.status === 'starting' || run.status === 'running')
  const hasBranch = runs.some((run) => !!run.branch)
  if (!repo && !runs.length) return null

  async function start(note?: string) {
    setBusy(true)
    try {
      await api.startAgent(task.id, note)
      setDiff(null)
      setConfirmMerge(false)
      setFeedback('')
      bump()
      toast(note ? '已带修改意见重新交给 agent' : '已交给 agent，跑完会推送通知')
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function toggleDiff() {
    if (diff) {
      setDiff(null)
      setConfirmMerge(false)
      return
    }
    setLoadingDiff(true)
    try {
      setDiff(await api.agentDiff(task.id))
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setLoadingDiff(false)
    }
  }

  async function merge() {
    setMerging(true)
    try {
      const res = await api.mergeAgentBranch(task.id)
      setDiff(null)
      setConfirmMerge(false)
      bump()
      toast(`已合并 ${res.branch} 到本地 ${res.target}（未推送远端）`)
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setMerging(false)
    }
  }

  async function stop() {
    setStopping(true)
    try {
      await api.stopAgent(task.id)
      bump()
      toast('已停止 agent')
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setStopping(false)
    }
  }

  async function cleanup() {
    setCleaning(true)
    try {
      const res = await api.cleanupAgentWorktree(task.id)
      if (diff) setDiff({ ...diff, worktree_exists: false })
      toast(res.removed ? '已清理 worktree（git 分支已保留）' : 'worktree 已不存在')
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setCleaning(false)
    }
  }

  return (
    <section>
      <header className="mb-2 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-fs13 font-semibold">交给 agent</h3>
          <p className="mt-0.5 text-fs12 text-stone-400">Claude Code 在项目仓库的新分支里改代码并提交，不推送、不合并；跑完任务进待审阅。</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasBranch && (
            <Button size="sm" variant="ghost" onClick={() => void toggleDiff()} disabled={loadingDiff}>
              {loadingDiff ? '加载中…' : diff ? '收起改动' : '查看改动'}
            </Button>
          )}
          {running && (
            <Button size="sm" variant="ghost" onClick={() => void stop()} disabled={stopping}>
              {stopping ? '停止中…' : '停止'}
            </Button>
          )}
          {repo && (
            <Button size="sm" onClick={() => void start()} disabled={busy || running}>
              <Bot className="size-3.5" />
              {running ? '运行中' : busy ? '启动中…' : '交给 agent'}
            </Button>
          )}
        </div>
      </header>
      {diff && (
        <div className="mb-2 space-y-2 rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-fs12 dark:border-stone-800 dark:bg-stone-900/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {diff.risk && <Pill dot tone={RISK_TONE[diff.risk.level]}>{diff.risk.level} · {diff.risk.label}</Pill>}
              <span className="font-mono text-stone-700 dark:text-stone-200">
                {diff.branch ?? '无分支'} · {diff.commits.length} 个提交
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {diff.commits.length > 0 && !running && (
                confirmMerge ? (
                  <>
                    <Button size="sm" variant="primary" onClick={() => void merge()} disabled={merging}>
                      {merging ? '合并中…' : '确认合并到本地'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmMerge(false)} disabled={merging}>取消</Button>
                  </>
                ) : (
                  <Button size="sm" variant="primary" onClick={() => setConfirmMerge(true)} disabled={merging}>
                    合并到本地分支
                  </Button>
                )
              )}
              {diff.worktree_exists && !running && (
                <Button size="sm" variant="ghost" onClick={() => void cleanup()} disabled={cleaning}>
                  {cleaning ? '清理中…' : '清理 worktree'}
                </Button>
              )}
            </div>
          </div>
          {diff.sensitive_files.length > 0 && (
            <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              注意：改动涉及敏感路径（{diff.sensitive_files.join('、')}），合并前请仔细核对。
            </p>
          )}
          {diff.commits.length > 0 && (
            <ul className="space-y-0.5 font-mono text-stone-600 dark:text-stone-300">
              {diff.commits.map((line) => <li key={line} className="truncate">{line}</li>)}
            </ul>
          )}
          {diff.stat && (
            <pre className="overflow-x-auto rounded bg-white p-2 font-mono text-fs12 text-stone-600 dark:bg-stone-950 dark:text-stone-300">{diff.stat}</pre>
          )}
          {diff.patch ? (
            <pre className="scroll-thin max-h-80 overflow-auto rounded bg-white p-2 font-mono text-fs12 leading-relaxed dark:bg-stone-950">
              {diff.patch.split('\n').map((line, i) => (
                <span
                  key={i}
                  className={clsx(
                    'block',
                    line.startsWith('+') && !line.startsWith('+++') && 'text-emerald-700 dark:text-emerald-400',
                    line.startsWith('-') && !line.startsWith('---') && 'text-red-600 dark:text-red-400',
                    line.startsWith('@@') && 'text-sky-600 dark:text-sky-400',
                  )}
                >
                  {line}
                </span>
              ))}
            </pre>
          ) : (
            <p className="text-stone-400">这个分支目前没有代码改动。</p>
          )}
          {diff.truncated && <p className="text-stone-400">改动较长，只显示前 64 KB；完整内容请在本地 git diff 查看。</p>}
          {repo && !running && (
            <div className="flex items-center gap-2 border-t border-stone-200 pt-2 dark:border-stone-800">
              <input
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="不满意？输入修改意见打回重做…"
                maxLength={2000}
                className={clsx(inputClass, '!h-8 flex-1 text-fs12')}
              />
              <Button size="sm" onClick={() => void start(feedback.trim())} disabled={busy || !feedback.trim()}>
                带意见重跑
              </Button>
            </div>
          )}
        </div>
      )}
      {runs.length > 0 && (
        <ol className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
          {runs.map((run) => {
            const [label, tone] = RUN_STATUS[run.status]
            return (
              <li key={run.id} className="space-y-1.5 px-3 py-2.5 text-fs12 text-stone-500 dark:text-stone-400">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill dot tone={tone}>{label}</Pill>
                  {run.branch && <span className="font-mono text-stone-700 dark:text-stone-200">{run.branch}</span>}
                  {run.commits !== null && <span>{run.commits} 个提交</span>}
                  <span className="ml-auto" title={fullTime(run.started_at)}>
                    {run.created_by === 'ai' ? '管家派出 · ' : ''}
                    {shortTime(run.started_at)}
                  </span>
                </div>
                {run.worktree && (
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="truncate font-mono" title={run.worktree}>{run.worktree}</span>
                    <CopyIcon text={run.worktree} label="复制 worktree 路径" />
                  </div>
                )}
                {run.error && <p className="text-red-600 dark:text-red-400">{run.error}</p>}
                {run.summary && (
                  <details>
                    <summary className="cursor-pointer text-stone-600 dark:text-stone-300">agent 的说明</summary>
                    <div className="mt-1 leading-relaxed text-stone-600 dark:text-stone-300">
                      <Suspense fallback={<p className="whitespace-pre-wrap">{run.summary}</p>}>
                        <MessageMarkdown text={run.summary} />
                      </Suspense>
                    </div>
                  </details>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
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
  const [text, setText] = useState(task.resolution)
  const [base, setBase] = useState(task.resolution)
  const [outdated, setOutdated] = useState(false)
  const [busy, setBusy] = useState(false)
  const dirty = text !== task.resolution
  if (task.resolution !== base) {
    setBase(task.resolution)
    if (text === base) setText(task.resolution)
    setOutdated(text !== base && text !== task.resolution)
  }

  async function save() {
    setBusy(true)
    const ok = await update(task.id, { resolution: text.trim() })
    setBusy(false)
    if (ok) {
      setText(text.trim())
      setOutdated(false)
      toast('已保存处理记录')
    }
  }

  return (
    <section>
      <header className="mb-2">
        <h3 className="text-fs13 font-semibold">处理记录</h3>
        <p className="mt-0.5 text-fs12 text-stone-400">记录原因、处理方式、验证结果，以及尚未核对的事项。保存不会改变任务状态。</p>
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
        {dirty && <span className="text-fs12 text-stone-400">{outdated ? '处理记录已在别处更新，保存将覆盖；有未保存的修改' : '有未保存的修改'}</span>}
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={!dirty || busy}>
          {busy ? '保存中…' : '保存处理记录'}
        </Button>
      </div>
    </section>
  )
}
