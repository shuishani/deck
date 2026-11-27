import { FolderGit2, FolderX, Settings2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Project } from '../api'
import { href } from '../router'
import { useData } from '../state'
import { EmptyState, ErrorBar, Skeleton } from './Feedback'
import { Page, PageHeader, iconButton } from './PageHeader'
import { RepoPath } from './Tags'
import { Button } from './ui'

/** 项目概况与设置共用加载、错误和不存在状态。 */
export function ProjectPage({ projectKey, settings = false, children }: {
  projectKey: string
  settings?: boolean
  children: (project: Project) => ReactNode
}) {
  const { overview, overviewError, reloadOverview } = useData()
  const project = overview?.find((item) => item.key === projectKey)
  if (overviewError) return <div className="p-6"><ErrorBar message={overviewError} onRetry={reloadOverview} /></div>
  if (!overview) return <div className="space-y-3 p-6"><Skeleton className="h-6 w-48" /><Skeleton className="h-32 w-full" /></div>
  if (!project) return (
    <div className="p-6">
      <EmptyState
        icon={<FolderX className="size-5" />}
        title={`项目「${projectKey}」不存在`}
        action={<a href={href({ name: 'projects' })}><Button>返回项目列表</Button></a>}
      />
    </div>
  )
  return (
    <Page header={
      <PageHeader
        back={settings ? { href: href({ name: 'project', key: project.key }), label: project.name } : { href: href({ name: 'projects' }), label: '项目' }}
        title={settings ? '项目设置' : (
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate" title={project.name}>{project.name}</span>
            <a href={href({ name: 'project-settings', key: project.key })} aria-label="项目设置" title="项目设置" className={`${iconButton} shrink-0`}>
              <Settings2 className="size-4" />
            </a>
          </span>
        )}
        subtitle={project.repo ? (
          <span className="flex min-w-0 items-center gap-1 font-mono"><FolderGit2 className="size-3 shrink-0" /><RepoPath path={project.repo} /></span>
        ) : '未关联仓库'}
        syncProject={project.key}
      />
    }>
      {children(project)}
    </Page>
  )
}
