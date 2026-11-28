import clsx from 'clsx'
import { Bot } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { api, type AgentDiff, type AgentProgress, type AgentRun, type Task, errorText } from '../api'
import { fullTime, shortTime } from '../format'
import { useActions } from '../state'
import { CopyIcon } from './Copy'
import { Pill, type Tone } from './Tags'
import { useToast } from './Toast'
import { Button, inputClass } from './ui'

const MessageMarkdown = lazy(() => import('./Markdown'))

const RISK_TONE: Record<'L0' | 'L1' | 'L2' | 'L3', Tone> = {
  L0: 'green',
  L1: 'sky',
  L2: 'amber',
  L3: 'red',
}

export const RUN_STATUS: Record<AgentRun['status'], [string, Tone]> = {
  starting: ['启动中', 'amber'],
  running: ['运行中', 'sky'],
  done: ['已完成', 'green'],
  failed: ['未完成', 'red'],
  unknown: ['结果未知', 'amber'],
}

/** 交给 agent：派发、停止、查看改动与风险分级、带意见打回重跑、本地合并和清理 worktree。 */
export function AgentRuns({ task, runs, repo }: { task: Task; runs: AgentRun[]; repo: boolean }) {
  const { bump } = useActions()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [diff, setDiff] = useState<AgentDiff | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [showProgress, setShowProgress] = useState(false)
  const [progress, setProgress] = useState<AgentProgress | null>(null)
  const [loadingProgress, setLoadingProgress] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [merging, setMerging] = useState(false)
  const [confirmMerge, setConfirmMerge] = useState(false)
  const [feedback, setFeedback] = useState('')
  const running = runs.some((run) => run.status === 'starting' || run.status === 'running')
  const hasCommits = runs.some((run) => (run.commits ?? 0) > 0)

  useEffect(() => {
    if (!showProgress) return
    let active = true
    const load = async (initial = false) => {
      if (initial) setLoadingProgress(true)
      try {
        const res = await api.agentProgress(task.id)
        if (active) setProgress(res)
      } catch (err) {
        if (active && initial) toast(errorText(err), 'error')
      } finally {
        if (active && initial) setLoadingProgress(false)
      }
    }
    void load(true)
    if (!running) return () => { active = false }
    const timer = window.setInterval(() => void load(false), 4000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [showProgress, running, task.id, toast])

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
    setShowProgress(false)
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
      bump()
      toast(res.removed ? '已清理 worktree（git 分支已保留）' : 'worktree 已不存在')
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setCleaning(false)
    }
  }

  return (
    <section>
      <header className="mb-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-fs13 font-semibold">Agent</h3>
          <div className="flex shrink-0 items-center gap-1.5">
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
        </div>
        {runs.length === 0 ? (
          <p className="text-fs12 text-stone-400">在独立分支修改代码并提交（不推送、不合并），完成后进入待审阅。</p>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDiff(null)
                setConfirmMerge(false)
                setShowProgress((v) => !v)
              }}
              disabled={loadingProgress}
              aria-pressed={showProgress}
              className={clsx(
                'inline-flex h-7 items-center rounded-md border px-2.5 text-fs12 font-medium transition-colors disabled:opacity-50',
                showProgress
                  ? 'border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
                  : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800',
              )}
            >
              {loadingProgress ? '加载中…' : showProgress ? '收起进度' : '查看进度'}
            </button>
            {hasCommits && (
              <button
                type="button"
                onClick={() => void toggleDiff()}
                disabled={loadingDiff}
                aria-pressed={!!diff}
                className={clsx(
                  'inline-flex h-7 items-center rounded-md border px-2.5 text-fs12 font-medium transition-colors disabled:opacity-50',
                  diff
                    ? 'border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
                    : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800',
                )}
              >
                {loadingDiff ? '加载中…' : diff ? '收起改动' : '查看改动'}
              </button>
            )}
          </div>
        )}
      </header>
      {showProgress && (
        <div className="mb-2 space-y-1.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3 text-fs12 dark:border-stone-800 dark:bg-stone-900/60">
          <div className="flex items-center justify-between gap-2 text-stone-500 dark:text-stone-400">
            <span className="font-medium text-stone-700 dark:text-stone-200">
              执行进度{running ? '（每 4 秒刷新）' : ''}
            </span>
            {progress && <span className="tabular-nums">{progress.steps.length} 步</span>}
          </div>
          {progress && progress.steps.length > 0 ? (
            <ol className="scroll-thin max-h-56 space-y-1 overflow-y-auto font-mono text-stone-600 dark:text-stone-300">
              {progress.steps.map((step, i) => (
                <li key={i} className={clsx('break-all', step.kind === 'done' && 'font-sans font-medium text-emerald-700 dark:text-emerald-400', step.kind === 'note' && 'font-sans text-stone-500 dark:text-stone-400')}>
                  {step.kind === 'tool' ? `› ${step.text}` : step.text}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-stone-400">{loadingProgress ? '加载中…' : running ? '正在启动，暂无步骤输出…' : '此次运行无步骤记录。'}</p>
          )}
          {progress?.stderr && (
            <pre className="overflow-x-auto rounded bg-red-50/70 p-2 font-mono text-fs12 text-red-700 dark:bg-red-500/10 dark:text-red-300">{progress.stderr}</pre>
          )}
        </div>
      )}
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
            <p className="text-stone-400">暂无代码改动。</p>
          )}
          {diff.truncated && <p className="text-stone-400">改动较长，只显示前 64 KB；完整内容请在本地 git diff 查看。</p>}
          {repo && !running && diff.commits.length > 0 && (
            <div className="flex items-center gap-2 border-t border-stone-200 pt-2 dark:border-stone-800">
              <input
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="输入修改意见打回重做…"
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
        <div className="space-y-2">
          <ol className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
            {runs.slice(0, 2).map((run) => <RunRow key={run.id} run={run} />)}
          </ol>
          {runs.length > 2 && (
            <details>
              <summary className="cursor-pointer text-fs12 text-stone-500 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200">
                更早的 {runs.length - 2} 条记录
              </summary>
              <ol className="mt-1.5 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
                {runs.slice(2).map((run) => <RunRow key={run.id} run={run} />)}
              </ol>
            </details>
          )}
        </div>
      )}
    </section>
  )
}

function RunRow({ run }: { run: AgentRun }) {
  const [label, tone] = RUN_STATUS[run.status]
  return (
    <li className="space-y-1.5 px-3 py-2.5 text-fs12 text-stone-500 dark:text-stone-400">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Pill dot tone={tone}>{label}</Pill>
        {run.branch && (
          <span className="inline-flex items-center gap-0.5 font-mono text-stone-700 dark:text-stone-200">
            {run.branch}
            {run.worktree && <CopyIcon text={run.worktree} label="复制 worktree 路径" />}
          </span>
        )}
        {run.commits !== null && <span>{run.commits} 个提交</span>}
        <span className="ml-auto" title={fullTime(run.started_at)}>
          {run.created_by === 'ai' ? '管家派出 · ' : ''}
          {shortTime(run.started_at)}
        </span>
      </div>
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
}
