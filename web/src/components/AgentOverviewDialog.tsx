import { Bot, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, errorText, type AgentOverviewItem } from '../api'
import { shortTime } from '../format'
import { useActions, useData, useLoad } from '../state'
import { RUN_STATUS } from './AgentRuns'
import { CopyIcon } from './Copy'
import { EmptyState, ErrorBar, MessageSkeleton } from './Feedback'
import { Pill, ProjectTag } from './Tags'
import { useToast } from './Toast'
import { Button, Chips, Dialog } from './ui'

type Filter = 'all' | 'running' | 'worktree'

/** 全局 Agent 运行与 worktree 状态面板。 */
export function AgentOverviewDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { overview: projects, versions } = useData()
  const { openTaskDetail, bump } = useActions()
  const toast = useToast()
  const [filter, setFilter] = useState<Filter>('all')
  const [cleaning, setCleaning] = useState<number | null>(null)
  const loaded = useLoad(() => (open ? api.agentOverview() : Promise.resolve(null)), [open, versions.tasks, versions.assistant])
  const data = loaded.data

  async function cleanup(item: AgentOverviewItem) {
    setCleaning(item.task_id)
    try {
      const res = await api.cleanupAgentWorktree(item.task_id)
      toast(res.removed ? '已清理 worktree（git 分支已保留）' : 'worktree 已不存在')
      loaded.reload()
      bump()
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setCleaning(null)
    }
  }

  const visible = (data?.items ?? []).filter((item) => {
    if (filter === 'running') return item.status === 'starting' || item.status === 'running'
    if (filter === 'worktree') return item.worktree_exists
    return true
  })

  return (
    <Dialog
      open={open}
      fullScreenMobile
      onClose={onClose}
      width="max-w-2xl"
      title="Agent 状态"
    >
      {loaded.error && !data && <ErrorBar message={loaded.error} onRetry={loaded.reload} />}
      {!data && !loaded.error && <MessageSkeleton rows={3} />}
      {data && data.items.length === 0 && (
        <EmptyState icon={<Bot className="size-5" />} title="暂无 Agent 运行记录" hint="在任务详情点「交给 agent」或由管家自动派发后会显示在这里。" />
      )}
      {data && data.items.length > 0 && (
        <div className="space-y-3">
          <Chips
            label="筛选运行记录"
            nowrap
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: '全部', count: data.items.length },
              { id: 'running', label: '运行中', count: data.running },
              { id: 'worktree', label: '有 worktree', count: data.worktrees },
            ]}
          />
          {visible.length === 0 ? (
            <p className="rounded-xl border border-dashed border-stone-200 py-8 text-center text-fs13 text-stone-400 dark:border-stone-800">
              当前筛选下没有记录
            </p>
          ) : (
            <ol className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
              {visible.map((item) => {
                const [label, tone] = RUN_STATUS[item.status]
                const running = item.status === 'starting' || item.status === 'running'
                const projectName = item.project ? projects?.find((p) => p.key === item.project)?.name : undefined
                return (
                  <li
                    key={item.run_id}
                    onClick={() => openTaskDetail(item.task_id)}
                    className="cursor-pointer space-y-1.5 px-3.5 py-3 text-fs12 transition-colors hover:bg-stone-50/80 dark:hover:bg-stone-800/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          openTaskDetail(item.task_id)
                        }}
                        className="min-w-0 flex-1 text-left text-fs14 font-medium text-stone-900 hover:text-accent-600 dark:text-stone-100"
                      >
                        <span className="line-clamp-1">{item.title}</span>
                      </button>
                      <Pill dot tone={tone}>{label}</Pill>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-stone-500 dark:text-stone-400">
                      {projectName && <ProjectTag name={projectName} />}
                      {item.branch && (
                        <span className="inline-flex items-center gap-0.5 font-mono text-stone-700 dark:text-stone-200" onClick={(e) => e.stopPropagation()}>
                          {item.branch}
                          {item.worktree_exists && <CopyIcon text={item.worktree} label="复制 worktree 路径" />}
                        </span>
                      )}
                      {item.commits !== null && <span>{item.commits} 个提交</span>}
                      <span className="ml-auto">{shortTime(item.finished_at ?? item.started_at)}</span>
                    </div>
                    {item.error && <p className="text-red-600 dark:text-red-400">{item.error}</p>}
                    {item.worktree_exists && !running && (
                      <div className="flex justify-end pt-0.5" onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="ghost" onClick={() => void cleanup(item)} disabled={cleaning === item.task_id}>
                          <Trash2 className="size-3.5" />
                          {cleaning === item.task_id ? '清理中…' : '清理 worktree'}
                        </Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </Dialog>
  )
}
