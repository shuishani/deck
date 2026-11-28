import clsx from 'clsx'
import { Plus } from 'lucide-react'
import { Page, PageHeader } from '../components/PageHeader'
import { TaskBoard } from '../components/TaskBoard'
import { Button } from '../components/ui'
import { navigate } from '../router'
import { useActions, useData } from '../state'

export function Tasks({ project }: { project?: string }) {
  const { overview, tasks } = useData()
  const { openTask } = useActions()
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
            <Button variant="primary" aria-label="新建任务" disabled={!!project && !current} onClick={() => openTask({ project: current?.key ?? null })}>
              <Plus className="size-3.5" />
              <span className="max-md:hidden">新建任务</span>
            </Button>
          }
        >
          {filters.length > 1 && (
            <div role="group" aria-label="按项目筛选" className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-4 pb-2.5 md:px-6">
              {filters.map((item) => {
                const active = (project ?? '') === item.id
                return (
                  <button
                    key={item.id || '__all__'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => navigate({ name: 'tasks', project: item.id || undefined })}
                    className={clsx(
                      'shrink-0 rounded-full px-3 py-1 text-fs12 font-medium transition-colors',
                      active
                        ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200/70 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700',
                    )}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
          )}
        </PageHeader>
      }
    >
      <TaskBoard key={project} project={project} />
    </Page>
  )
}
