import { Link2, Settings2 } from 'lucide-react'
import { useState } from 'react'
import type { OverviewConversation, Project } from '../api'
import { ConversationSettingsDialog } from '../components/ConversationSettingsDialog'
import { ProjectLinkDialog } from '../components/ProjectLinkDialog'
import { ErrorBar, Skeleton } from '../components/Feedback'
import { ProjectPage } from '../components/ProjectPage'
import { SectionHeader } from '../components/SettingsLayout'
import { SourceBadge, StatusDot, UnreadBadge, watchLabel } from '../components/SourceBadge'
import { Button } from '../components/ui'
import { Pager, usePaged } from '../components/Pager'
import { chatLabel, modeLabel } from '../conversationModes'
import { href } from '../router'
import { useActions, useData, useProjectConversations } from '../state'
import { statuses } from '../tasks'

/** 项目只提供背景、进展概况和关联入口；具体处理留在消息、任务模块。 */
export function ProjectHome({ projectKey }: { projectKey: string }) {
  return <ProjectPage projectKey={projectKey}>{(project) => <ProjectOverview project={project} />}</ProjectPage>
}

function ProjectOverview({ project }: { project: Project }) {
  const { tasks, tasksError } = useData()
  const conversations = useProjectConversations(project.key)
  const { shown, pager } = usePaged(conversations)
  const { bump } = useActions()
  const [linking, setLinking] = useState(false)
  const [editing, setEditing] = useState<OverviewConversation | null>(null)
  const projectTasks = tasks?.filter((task) => task.project === project.key)
  const awaiting = conversations.filter((conversation) => conversation.awaiting).length
  const link = 'inline-flex min-h-11 items-center text-fs13 text-accent-600 hover:underline sm:min-h-8'
  const row = 'flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6'

  return (
    <div className="max-w-4xl space-y-8">
      <section>
        <SectionHeader title="项目背景" action={<a href={href({ name: 'project-settings', key: project.key })} className={link}>编辑背景</a>} />
        {project.background ? (
          <p className="max-w-3xl whitespace-pre-wrap break-words text-fs14 leading-relaxed text-stone-700 dark:text-stone-300">{project.background}</p>
        ) : (
          <p className="text-fs13 leading-relaxed text-stone-500">尚未填写项目背景。</p>
        )}
      </section>
      <section>
        <SectionHeader title="工作概况" />
        <div className="divide-y divide-stone-200 border-y border-stone-200 dark:divide-stone-800 dark:border-stone-800">
          <div className={row}>
            <div className="min-w-0">
              <h3 className="text-fs14 font-medium">任务进展</h3>
              {tasksError ? <ErrorBar message={tasksError} onRetry={bump} /> : projectTasks ? (
                <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-fs13 text-stone-500">
                  {projectTasks.length ? statuses.map((status) => <span key={status.id}>{status.label} {projectTasks.filter((task) => task.status === status.id).length}</span>) : '暂无任务。'}
                </p>
              ) : <Skeleton className="mt-2 h-4 w-48" />}
            </div>
            <a href={href({ name: 'tasks', project: project.key })} className={`${link} shrink-0`}>管理任务</a>
          </div>
          <div className={row}>
            <div>
              <h3 className="text-fs14 font-medium">关联会话消息</h3>
              <p className="mt-1 text-fs13 text-stone-500">{awaiting} 个会话需回复。</p>
            </div>
            <a href={href({ name: 'messages', project: project.key })} className={`${link} shrink-0`}>查看消息</a>
          </div>
        </div>
      </section>
      <section>
        <SectionHeader title="关联会话" action={<Button size="sm" onClick={() => setLinking(true)}><Link2 className="size-3.5" />关联会话</Button>} />
        {conversations.length === 0 ? (
          <p className="text-fs13 text-stone-500">尚未关联会话。</p>
        ) : (
          <ul aria-label="关联会话" className="divide-y divide-stone-200 border-y border-stone-200 dark:divide-stone-800 dark:border-stone-800">
            {shown.map((conversation) => (
              <li key={conversation.id} className="flex items-center gap-3 py-2">
                <a href={href({ name: 'messages', conversation: conversation.id })} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg hover:text-accent-700 dark:hover:text-accent-500">
                  <SourceBadge source={conversation.source} className="!size-7 shrink-0 !rounded-lg" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-fs14 font-medium">{conversation.name}</span>
                    <span className="flex items-center gap-1.5 text-fs12 text-stone-500" title={watchLabel(conversation.watch)}>
                      <StatusDot watch={conversation.watch} />
                      {chatLabel(conversation.chat)} · {modeLabel(conversation.mode)}
                      {conversation.projects.length > 1 && ` · 共关联 ${conversation.projects.length} 个项目`}
                    </span>
                  </span>
                  <UnreadBadge conversation={conversation} />
                </a>
                <button
                  onClick={() => setEditing(conversation)}
                  className="flex size-11 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 md:size-9 dark:text-stone-400 dark:hover:bg-stone-800"
                  aria-label={`${conversation.name} 的会话设置`}
                  title="会话设置"
                >
                  <Settings2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <Pager label="关联会话分页" {...pager} />
      </section>
      {linking && <ProjectLinkDialog project={project.key} name={project.name} onClose={() => setLinking(false)} />}
      {editing && <ConversationSettingsDialog conversations={[editing]} onClose={() => setEditing(null)} />}
    </div>
  )
}
