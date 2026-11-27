import { useState } from 'react'
import { api } from '../api'
import { useActions, useData, useSubmit } from '../state'
import { ErrorBar, InlineError } from './Feedback'
import { Pager, usePaged } from './Pager'
import { ConversationFilterBar, NO_FILTER, filterConversations, type ConversationFilter } from './ConversationFilter'
import { SourceBadge } from './SourceBadge'
import { Pill } from './Tags'
import { chatLabel } from '../conversationModes'
import { useToast } from './Toast'
import { Button, Dialog } from './ui'

/** 从已有会话中选择与项目关联的会话，一次保存本项目的全部关联；挂载即打开。会话加载成功后才显示选择器，避免空列表覆盖原关联。 */
export function ProjectLinkDialog({ project, name, onClose }: { project: string; name: string; onClose: () => void }) {
  const { overview, overviewError, reloadOverview } = useData()
  if (overview) return <LinkPicker project={project} name={name} onClose={onClose} />
  return (
    <Dialog open onClose={onClose} title={`关联会话 · ${name}`} footer={<Button variant="ghost" onClick={onClose}>取消</Button>}>
      {overviewError ? <ErrorBar message={overviewError} onRetry={reloadOverview} /> : <p className="py-6 text-center text-fs13 text-stone-400">加载中…</p>}
    </Dialog>
  )
}

function LinkPicker({ project, name, onClose }: { project: string; name: string; onClose: () => void }) {
  const { conversations, overview } = useData()
  const { bump } = useActions()
  const toast = useToast()
  const initial = conversations.filter((g) => g.projects.includes(project)).map((g) => g.id)
  const [picked, setPicked] = useState(() => new Set(initial))
  const { busy, error, run } = useSubmit()
  const [filter, setFilter] = useState<ConversationFilter>(NO_FILTER)
  const changed = picked.size !== initial.length || initial.some((id) => !picked.has(id))
  const projects = (overview ?? []).map((p) => ({ key: p.key, name: p.name }))
  const projectName = (key: string) => projects.find((p) => p.key === key)?.name ?? key
  const { shown, pager, reset } = usePaged(filterConversations(conversations, filter, projectName))

  function toggle(id: number) {
    setPicked((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const save = () => run(async () => {
    await api.setProjectConversations(project, [...picked])
    toast('已保存关联')
    bump()
    onClose()
  })

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`关联会话 · ${name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !changed}>{busy ? '保存中…' : '保存'}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-fs12 text-stone-500">取消关联不删除消息，也不停止监听。</p>
        {conversations.length === 0 ? (
          <p className="rounded-lg bg-stone-50 px-3 py-4 text-center text-fs13 text-stone-500 dark:bg-stone-800/50">
            还没有会话，平台上有新消息时会自动出现。
          </p>
        ) : (
          <fieldset disabled={busy} className="min-w-0 space-y-2">
          <ConversationFilterBar conversations={conversations} value={filter} onChange={(value) => (setFilter(value), reset())} projects={projects} />
          {shown.length === 0 ? <p className="py-4 text-center text-fs13 text-stone-400">没有匹配的会话，已勾选项保留。</p> : (
          <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-700">
            {shown.map((conversation) => {
              const others = conversation.projects.filter((key) => key !== project).map(projectName)
              return (
                <li key={conversation.id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-stone-50 dark:hover:bg-stone-800">
                    <input type="checkbox" checked={picked.has(conversation.id)} onChange={() => toggle(conversation.id)} aria-label={conversation.name} className="size-4 shrink-0 accent-accent-600" />
                    <SourceBadge source={conversation.source} className="!size-6 shrink-0 !rounded-md" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fs14">{conversation.name}</span>
                      {others.length > 0 && <span className="block truncate text-fs12 text-stone-500">同时关联：{others.join('、')}</span>}
                    </span>
                    <Pill>{chatLabel(conversation.chat)}</Pill>
                  </label>
                </li>
              )
            })}
          </ul>
          )}
          <Pager label="会话分页" {...pager} className="!py-0" />
          </fieldset>
        )}
        <InlineError message={error} />
      </div>
    </Dialog>
  )
}
