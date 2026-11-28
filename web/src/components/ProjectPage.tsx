import { FolderGit2, FolderX } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Project } from '../api'
import { href } from '../router'
import { useData } from '../state'
import { EmptyState, ErrorBar, Skeleton } from './Feedback'
import { Page, PageHeader } from './PageHeader'
import { RepoPath } from './Tags'
import { Button } from './ui'

/** 项目页外壳：统一加载、错误与不存在状态。 */
export function ProjectPage({ projectKey, children }: {
  projectKey: string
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
    <Page
      subpage
      wide
      header={
        <PageHeader
          back={{ href: href({ name: 'projects' }), label: '项目' }}
          title={project.name}
          subtitle={project.repo ? (
            <span className="flex min-w-0 items-center gap-1 font-mono"><FolderGit2 className="size-3 shrink-0" /><RepoPath path={project.repo} /></span>
          ) : undefined}
          syncProject={project.key}
        />
      }
    >
      {children(project)}
    </Page>
  )
}
