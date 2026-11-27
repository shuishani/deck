import { Plus } from 'lucide-react'
import { Page, PageHeader } from '../components/PageHeader'
import { TaskBoard } from '../components/TaskBoard'
import { Button, Select } from '../components/ui'
import { navigate } from '../router'
import { useActions, useData } from '../state'

export function Tasks({ project }: { project?: string }) {
  const { overview, tasks } = useData()
  const { openTask } = useActions()
  const current = overview?.find((item) => item.key === project)
  const open = tasks?.filter((task) => task.status !== 'done' && (!project || task.project === project)).length

  return (
    <Page
      wide
      header={
        <PageHeader
          title="任务"
          subtitle={open === undefined ? '正在加载任务…' : `${open} 项未完成`}
          actions={
            <Button variant="primary" aria-label="新建任务" disabled={!!project && !current} onClick={() => openTask({ project: current?.key ?? null })}>
              <Plus className="size-3.5" />
              <span className="max-md:hidden">新建任务</span>
            </Button>
          }
        >
          <div className="px-4 pb-3 md:px-6">
            <Select
              field
              value={project ?? ''}
              options={[
                { id: '', label: '全部项目' },
                ...(project && overview && !current ? [{ id: project, label: `项目「${project}」不存在` }] : []),
                ...(overview ?? []).map((item) => ({ id: item.key, label: item.name })),
              ]}
              onChange={(project) => navigate({ name: 'tasks', project: project || undefined })}
              label="按项目筛选"
              className="w-full sm:!w-64"
            />
          </div>
        </PageHeader>
      }
    >
      <TaskBoard key={project} project={project} />
    </Page>
  )
}
