import clsx from 'clsx'
import { Link2, Plus, Settings2 } from 'lucide-react'
import { useState } from 'react'
import type { OverviewConversation, Project } from '../api'
import { ConversationSettingsDialog } from '../components/ConversationSettingsDialog'
import { ProjectLinkDialog } from '../components/ProjectLinkDialog'
import { ProjectPage } from '../components/ProjectPage'
import { SourceBadge, StatusDot, UnreadBadge, watchLabel } from '../components/SourceBadge'
import { TaskBoard } from '../components/TaskBoard'
import { Button } from '../components/ui'
import { Pager, usePaged } from '../components/Pager'
import { chatLabel, modeLabel } from '../conversationModes'
import { href } from '../router'
import { useActions, useData, useProjectConversations } from '../state'
import { ProjectForm } from './ProjectSettings'

type Tab = 'tasks' | 'conversations' | 'settings'

/** 项目详情：页内分「任务 / 会话 / 设置」，不再跳去其他主 Tab 或独立设置页。 */
export function ProjectHome({ projectKey, initialTab = 'tasks' }: { projectKey: string; initialTab?: Tab }) {
  return <ProjectPage projectKey={projectKey}>{(project) => <ProjectOverview project={project} initialTab={initialTab} />}</ProjectPage>
}

function ProjectOverview({ project, initialTab }: { project: Project; initialTab: Tab }) {
  const { tasks } = useData()
  const conversations = useProjectConversations(project.key)
  const { shown, pager } = usePaged(conversations)
  const { openTask } = useActions()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [linking, setLinking] = useState(false)
  const [editing, setEditing] = useState<OverviewConversation | null>(null)
  const openTasks = tasks?.filter((task) => task.project === project.key && task.status !== 'done').length
  const awaiting = conversations.filter((conversation) => conversation.awaiting).length

  const tabs: { id: Tab; label: string; count?: number; alert?: boolean }[] = [
    { id: 'tasks', label: '任务', count: openTasks },
    { id: 'conversations', label: '会话', count: conversations.length, alert: awaiting > 0 },
    { id: 'settings', label: '设置' },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="项目内容" className="grid grid-cols-3 gap-1 rounded-lg bg-stone-100 p-1 max-md:w-full dark:bg-stone-800/60">
          {tabs.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={clsx(
                'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-fs13 font-medium transition-colors',
                tab === item.id ? 'bg-white text-stone-900 shadow-sm dark:bg-stone-900 dark:text-stone-100' : 'text-stone-500 hover:text-stone-800 dark:hover:text-stone-200',
              )}
            >
              {item.label}
              {item.count !== undefined && (
                <span className={clsx('text-fs12 tabular-nums', item.alert ? 'font-semibold text-red-600 dark:text-red-400' : 'text-stone-400')}>
                  {item.count}
                </span>
              )}
            </button>
          ))}
        </div>
        {tab === 'tasks' && (
          <Button size="sm" variant="primary" onClick={() => openTask({ project: project.key })}>
            <Plus className="size-3.5" />
            新建任务
          </Button>
        )}
        {tab === 'conversations' && (
          <Button size="sm" onClick={() => setLinking(true)}>
            <Link2 className="size-3.5" />
            关联会话
          </Button>
        )}
      </div>

      {tab === 'tasks' && <TaskBoard key={project.key} project={project.key} />}

      {tab === 'conversations' && (
        <section className="max-w-4xl">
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
      )}

      {tab === 'settings' && <ProjectForm project={project} />}

      {linking && <ProjectLinkDialog project={project.key} name={project.name} onClose={() => setLinking(false)} />}
      {editing && <ConversationSettingsDialog conversations={[editing]} onClose={() => setEditing(null)} />}
    </div>
  )
}
