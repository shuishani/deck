import { Bot } from 'lucide-react'
import { useState } from 'react'
import { AgentOverviewDialog } from '../components/AgentOverviewDialog'
import { iconButton, Page, PageHeader } from '../components/PageHeader'
import { TaskBoard } from '../components/TaskBoard'
import { Chips } from '../components/ui'
import { navigate } from '../router'
import { useData } from '../state'

export function Tasks({ project }: { project?: string }) {
  const { overview, tasks } = useData()
  const [agentsOpen, setAgentsOpen] = useState(false)
  const current = overview?.find((item) => item.key === project)
  const open = tasks?.filter((task) => task.status !== 'done' && (!project || task.project === project)).length
  const filters = [
    { id: '', label: '全部' },
    ...(project && overview && !current ? [{ id: project, label: `项目「${project}」不存在` }] : []),
    ...(overview ?? []).map((item) => ({ id: item.key, label: item.name })),
  ]

  return (
    <Page
      wide
      header={
        <PageHeader
          title="任务"
          subtitle={open === undefined ? '正在加载任务…' : `${open} 项未完成`}
          actions={
            <button onClick={() => setAgentsOpen(true)} className={iconButton} aria-label="Agent 状态" title="Agent 状态">
              <Bot className="size-4" />
            </button>
          }
        >
          {filters.length > 1 && (
            <Chips
              label="按项目筛选"
              nowrap
              value={project ?? ''}
              options={filters}
              onChange={(next) => navigate({ name: 'tasks', project: next || undefined })}
              className="px-4 pb-2.5 md:px-6"
            />
          )}
        </PageHeader>
      }
    >
      <TaskBoard key={project} project={project} canAdd={!project || !!current} />
      <AgentOverviewDialog open={agentsOpen} onClose={() => setAgentsOpen(false)} />
    </Page>
  )
}
