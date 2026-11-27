import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, type Message, type VersionParts, type OverviewConversation } from './api'
import { RECONNECTED_EVENT, startPolling, type ConnectionState } from './connection'
import { deferred } from './components/deferred'
import { MobileTabs, Sidebar } from './components/Sidebar'
import { navigate, useRoute } from './router'
import {
  ActionsContext,
  DataContext,
  UiContext,
  useLoad,
  useMediaQuery,
  type DeckActions,
  type DeckData,
  type DeckUi,
  type ReplyDraft,
  type TaskDraft,
} from './state'
import { Messages } from './views/Messages'

const Projects = deferred(() => import('./views/Projects').then((module) => module.Projects), '项目')
const ProjectHome = deferred(() => import('./views/ProjectHome').then((module) => module.ProjectHome), '项目详情')
const ProjectSettings = deferred(() => import('./views/ProjectSettings').then((module) => module.ProjectSettings), '项目设置')
const Tasks = deferred(() => import('./views/Tasks').then((module) => module.Tasks), '任务')
const LogPage = deferred(() => import('./views/Log').then((module) => module.LogPage), '日志')
const Settings = deferred(() => import('./views/settings/Settings').then((module) => module.Settings), '设置')
const TaskDialog = deferred(() => import('./components/TaskDialog').then((module) => module.TaskDialog), '创建或关联任务')
const TaskDetail = deferred(() => import('./components/TaskDetail').then((module) => module.TaskDetail), '任务详情')
const CommandPalette = deferred(() => import('./components/CommandPalette').then((module) => module.CommandPalette), '搜索')
const AskAiDrawer = deferred(() => import('./components/AskAiDrawer').then((module) => module.AskAiDrawer), '管家')

const NO_CONVERSATIONS: OverviewConversation[] = []
const NO_PARTS: VersionParts = { messages: '', conversations: '', tasks: '', config: '', assistant: '', health: '' }

function sameParts(a: VersionParts, b: VersionParts) {
  return (Object.keys(a) as (keyof VersionParts)[]).every((key) => a[key] === b[key])
}

export default function App() {
  const route = useRoute()
  const mobile = useMediaQuery('(max-width: 767px)')
  const [parts, setParts] = useState<VersionParts>(NO_PARTS)
  const [audit, setAudit] = useState(0)
  const [connection, setConnection] = useState<ConnectionState>('connecting')
  const [local, setLocal] = useState(0)
  const [reply, setReply] = useState<ReplyDraft | null>(null)
  const [taskDraft, setTaskDraft] = useState<TaskDraft | null>(null)
  const [taskDetail, setTaskDetail] = useState<number | null>(null)
  const [picking, setPicking] = useState<Message[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [asking, setAsking] = useState(false)
  const [askDraft, setAskDraft] = useState<{ text: string; at: number }>()

  useEffect(() => {
    const poll = startPolling({
      probe: (signal) => api.version(signal),
      onState: setConnection,
      onValue: ({ parts: next, audit }, recovered) => {
        setParts((current) => (sameParts(current, next) ? current : next))
        setAudit(audit)
        if (recovered) window.dispatchEvent(new Event(RECONNECTED_EVENT))
      },
    })
    const wake = () => { if (document.visibilityState === 'visible') poll.wake() }
    const offline = () => poll.disconnect()
    window.addEventListener('online', wake)
    window.addEventListener('offline', offline)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      poll.stop()
      window.removeEventListener('online', wake)
      window.removeEventListener('offline', offline)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearching((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 各类数据只在自己的版本变了时重拉；本地操作（bump）一律全部刷新。
  const versions = useMemo(
    () => Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, `${value}:${local}`])) as Record<keyof VersionParts, string>,
    [parts, local],
  )
  const stamp = `${parts.messages}:${parts.conversations}:${parts.tasks}:${parts.config}:${local}`
  const config = useLoad(() => api.config(), [versions.config])
  // 概览一并带上需回复；推送等待时间（config）改了会影响是否超时。
  const overview = useLoad(() => api.overview(), [versions.messages, versions.conversations, versions.config, versions.health])
  const tasks = useLoad(() => api.tasks(), [versions.tasks])

  const data = useMemo<DeckData>(
    () => ({
      version: stamp,
      versions,
      auditVersion: `${audit}:${local}`,
      config: config.data,
      overview: overview.data?.projects ?? null,
      overviewError: overview.error,
      reloadOverview: overview.reload,
      conversations: overview.data?.conversations ?? NO_CONVERSATIONS,
      attention: overview.data?.threads ?? null,
      tasks: tasks.data?.tasks ?? null,
      tasksError: tasks.error,
    }),
    [stamp, versions, audit, local, config.data, overview.data, overview.error, overview.reload, tasks.data, tasks.error],
  )
  // 只用到 setState，引用永远不变。
  const actions = useMemo<DeckActions>(
    () => ({
      bump: () => setLocal((n) => n + 1),
      openReply: (draft: ReplyDraft) => {
        setReply(draft)
        navigate({ name: 'messages', conversation: draft.conversation })
      },
      clearReply: () => setReply(null),
      openTask: setTaskDraft,
      openTaskDetail: setTaskDetail,
      setPicking,
      openSearch: () => setSearching(true),
      openAskAi: (text) => {
        if (text) setAskDraft({ text, at: Date.now() })
        setAsking(true)
      },
    }),
    [],
  )
  const ui = useMemo<DeckUi>(() => ({ reply, picking }), [reply, picking])

  return (
    <DeckProvider actions={actions} data={data} ui={ui}>
      <div className="flex h-dvh">
        <Sidebar route={route} />
        {/* 手机上打开会话时让出底栏，输入区贴底。 */}
        <main className="flex min-w-0 flex-1 flex-col max-md:pb-[calc(64px+env(safe-area-inset-bottom))] max-md:[body:has([data-conversation])_&]:pb-[env(safe-area-inset-bottom)]">
          {connection !== 'online' && (
            <div role="status" className="flex shrink-0 items-center justify-between gap-2 bg-amber-50 px-4 py-2 text-fs12 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <span>{connection === 'connecting' ? '正在连接 deck…' : '网络暂时中断，正在自动重连；登录和未发送内容会保留'}</span>
              <button onClick={() => window.dispatchEvent(new Event('online'))} className="shrink-0 underline">立即重试</button>
            </div>
          )}
          {route.name === 'messages' && <Messages key={route.project ?? ''} conversation={route.conversation} anchor={route.anchor} project={route.project} />}
          {route.name === 'tasks' && <Tasks project={route.project} />}
          {route.name === 'projects' && <Projects />}
          {route.name === 'project' && <ProjectHome key={route.key} projectKey={route.key} />}
          {route.name === 'project-settings' && <ProjectSettings key={route.key} projectKey={route.key} />}
          {route.name === 'log' && (mobile ? <Settings tab="log" /> : <LogPage />)}
          {route.name === 'settings' && <Settings tab={route.tab} source={route.source} />}
        </main>
      </div>
      <MobileTabs route={route} />
      <TaskDialog when={taskDraft !== null} draft={taskDraft} onClose={() => setTaskDraft(null)} />
      <TaskDetail when={taskDetail !== null} id={taskDetail} onClose={() => setTaskDetail(null)} />
      <CommandPalette when={searching} open={searching} onClose={() => setSearching(false)} />
      <AskAiDrawer when={asking} open={asking} onClose={() => setAsking(false)} draft={askDraft} />
    </DeckProvider>
  )
}

function DeckProvider({ actions, data, ui, children }: { actions: DeckActions; data: DeckData; ui: DeckUi; children: ReactNode }) {
  return (
    <ActionsContext.Provider value={actions}>
      <DataContext.Provider value={data}>
        <UiContext.Provider value={ui}>{children}</UiContext.Provider>
      </DataContext.Provider>
    </ActionsContext.Provider>
  )
}
