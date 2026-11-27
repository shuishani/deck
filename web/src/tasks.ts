import { api, type Task, type TaskInput, type TaskStatus, errorText } from './api'
import { useToast } from './components/Toast'
import { useActions, useData } from './state'

export const statuses: { id: TaskStatus; label: string }[] = [
  { id: 'todo', label: '待处理' },
  { id: 'doing', label: '进行中' },
  { id: 'review', label: '待审阅' },
  { id: 'done', label: '已完成' },
]

export function useTasks(): Task[] {
  return useData().tasks ?? []
}

function today() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function isOverdue(task: Task) {
  return !!task.due && task.status !== 'done' && task.due < today()
}

export function statusLabel(status: TaskStatus) {
  return statuses.find((s) => s.id === status)?.label ?? status
}

/** 修改、删除任务：成功后刷新，失败提示原因。 */
export function useTaskActions() {
  const { bump } = useActions()
  const toast = useToast()
  async function run(action: () => Promise<unknown>) {
    try {
      await action()
      bump()
      return true
    } catch (err) {
      toast(errorText(err), 'error')
      return false
    }
  }
  return {
    update: (id: number, body: TaskInput) => run(() => api.updateTask(id, body)),
    remove: (id: number) => run(() => api.removeTask(id)),
  }
}

/** 回群说明的初稿，只填进输入框，由用户修改后再预览、确认发送。 */
function progressText(task: Pick<Task, 'title' | 'status'>) {
  return {
    todo: `已收到，已记录为待处理：${task.title}`,
    doing: `正在处理：${task.title}`,
    review: `处理结果待确认：${task.title}`,
    done: `已标记为完成：${task.title}。如仍有问题请告知。`,
  }[task.status]
}

/** 打开原消息所在的群，引用原消息起草进展说明。 */
export function useTaskReply() {
  const { openReply } = useActions()
  const toast = useToast()
  return async (task: Task) => {
    if (!task.source) return
    try {
      const { message } = await api.message(task.source.message_id)
      const drafted = message.reply_draft?.status === 'done' && message.reply_draft.text
      openReply({
        conversation: message.conversation_id,
        replyTo: message,
        handle: message.is_me ? undefined : message.id,
        initialText: drafted || progressText(task),
        ai: !!drafted,
      })
      toast(drafted ? '已填入 AI 进展草稿，核对后再发送' : '已填入进展说明，修改后发送，发送前仍会预览确认', 'info')
    } catch (err) {
      toast(errorText(err), 'error')
    }
  }
}
