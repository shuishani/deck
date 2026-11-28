import clsx from 'clsx'
import { FolderGit2, FolderKanban, ListTodo, MessagesSquare, Plus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Project } from '../api'
import { toneClass } from '../components/Avatar'
import { CardSkeleton, EmptyState, ErrorBar } from '../components/Feedback'
import { Page, PageHeader } from '../components/PageHeader'
import { ProjectDialog } from '../components/ProjectDialog'
import { SourceBadge } from '../components/SourceBadge'
import { Button, addCardClass } from '../components/ui'
import { useTasks } from '../tasks'
import { SOURCES } from '../platforms'
import { href } from '../router'
import { useData, useProjectConversations } from '../state'
import { RepoPath } from '../components/Tags'

export function Projects() {
  const { overview, overviewError, reloadOverview } = useData()
  const [creating, setCreating] = useState(false)

  return (
    <Page
      header={
        <PageHeader
          title="项目"
          subtitle={overview ? `${overview.length} 个项目` : undefined}
        />
      }
    >
      {overviewError && <ErrorBar message={overviewError} onRetry={reloadOverview} />}
      {!overview && !overviewError && <CardSkeleton rows={3} />}
      {overview?.length === 0 && (
        <EmptyState
          icon={<FolderKanban className="size-5" />}
          title="暂无项目"
          hint="项目用于关联会话、代码仓库和任务。"
          action={
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus className="size-3.5" />
              新建项目
            </Button>
          }
        />
      )}
      {overview && overview.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {overview.map((project) => (
            <ProjectCard key={project.key} project={project} />
          ))}
          <button
            type="button"
            onClick={() => setCreating(true)}
            className={clsx(addCardClass, 'py-4 sm:min-h-32 sm:p-4')}
          >
            <Plus className="size-4" />
            新建项目
          </button>
        </div>
      )}
      <ProjectDialog open={creating} onClose={() => setCreating(false)} />
    </Page>
  )
}

const CHIPS = 8

function ProjectCard({ project }: { project: Project }) {
  const tasks = useTasks().filter((task) => task.project === project.key && task.status !== 'done')
  // 需回复的在前，其余按平台顺序；只露前几个，避免会话多时撑满卡片。
  const conversations = useProjectConversations(project.key).sort(
    (a, b) => Number(b.awaiting) - Number(a.awaiting) || SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source),
  )
  const hidden = conversations.length - CHIPS
  return (
    <a
      href={href({ name: 'project', key: project.key })}
      className="group flex flex-col rounded-xl border border-stone-200 bg-white p-4 transition-[border-color,box-shadow] hover:border-stone-300 hover:shadow-sm dark:border-stone-800 dark:bg-stone-900 dark:hover:border-stone-700"
    >
      <div className="flex items-start gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg text-fs14 font-bold ${toneClass(project.name)}`}>
          {[...project.name][0]?.toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 truncate font-semibold group-hover:text-accent-700 dark:group-hover:text-accent-500" title={project.name}>
              {project.name}
            </h3>
            <span className="shrink-0 rounded bg-stone-100 px-1.5 font-mono text-fs12 text-stone-500 dark:bg-stone-800">{project.key}</span>
          </div>
          {project.repo ? (
            <p className="mt-0.5 flex min-w-0 items-center gap-1 font-mono text-fs12 text-stone-500">
              <FolderGit2 className="size-3 shrink-0" />
              <RepoPath path={project.repo} />
            </p>
          ) : (
            <p className="mt-0.5 text-fs12 text-stone-400">未关联仓库</p>
          )}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 border-t border-stone-100 pt-3 text-fs12 dark:border-stone-800">
        <Stat icon={<MessagesSquare className="size-3.5" />} label="关联会话" value={conversations.length} />
        <Stat icon={<ListTodo className="size-3.5" />} label="未完成任务" value={tasks.length} />
      </div>
      {conversations.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {conversations.slice(0, CHIPS).map((conversation) => (
            <span
              key={conversation.id}
              className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-stone-50 py-0.5 pr-1.5 pl-0.5 text-fs12 text-stone-600 dark:bg-stone-800/60 dark:text-stone-300"
            >
              <SourceBadge source={conversation.source} />
              <span className="truncate">{conversation.name}</span>
              {conversation.awaiting && <span role="img" aria-label="需回复" title="需回复" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
            </span>
          ))}
          {hidden > 0 && <span className="rounded-md bg-stone-50 px-1.5 py-0.5 text-fs12 text-stone-500 dark:bg-stone-800/60 dark:text-stone-400">+{hidden}</span>}
        </div>
      )}
    </a>
  )
}

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return (
    <div>
      <div className="flex items-center gap-1 text-stone-400">
        {icon}
        {label}
      </div>
      <div className="mt-0.5 text-fs16 font-semibold tabular-nums">
        {value}
      </div>
    </div>
  )
}
