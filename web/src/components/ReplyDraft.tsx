import { Sparkles } from 'lucide-react'
import type { Message } from '../api'
import { useActions } from '../state'
import { useToast } from './Toast'
import { Button } from './ui'

const STATES = {
  running: 'AI 正在起草回复…',
  unknown: 'AI 起草中断，结果未知；不会自动重试，可手动「AI 起草」。',
} as const

/** 管家或 agent 生成的回复草稿：只填进输入框，发送仍要经过预览和确认。 */
export function ReplyDraft({ message }: { message: Message }) {
  const { openReply } = useActions()
  const toast = useToast()
  const draft = message.reply_draft
  if (!draft || !message.awaiting) return null
  if (draft.status === 'done') {
    const text = draft.text
    if (!text) return null
    return (
      <div className="mt-1.5 rounded-lg border border-accent-500/30 bg-accent-50/60 px-2.5 py-2 text-fs12 dark:bg-accent-500/10">
        <p className="flex items-center gap-1 font-medium text-accent-700 dark:text-accent-500">
          <Sparkles className="size-3" />
          AI 草稿，尚未发送
        </p>
        <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-stone-700 dark:text-stone-200">{text}</p>
        <Button
          size="sm"
          className="mt-1.5 max-md:min-h-9"
          onClick={() => {
            openReply({ conversation: message.conversation_id, replyTo: message, handle: message.id, initialText: text, ai: true })
            toast('已填入 AI 草稿，请核对后再发送', 'info')
          }}
        >
          使用草稿
        </Button>
      </div>
    )
  }
  return (
    <p className="mt-1 text-fs12 text-stone-400">
      {draft.status === 'failed' ? `AI 起草失败：${draft.error ?? '未返回原因'}。可手动「AI 起草」。` : STATES[draft.status]}
    </p>
  )
}
