import { useState } from 'react'
import { api, type Message, errorText } from './api'
import { useToast } from './components/Toast'
import { useActions } from './state'

/** AI 起草回复：只填进输入框，发送仍要经过预览和确认。drafting 为正在起草的消息。 */
export function useAiDraft() {
  const { openReply } = useActions()
  const toast = useToast()
  const [drafting, setDrafting] = useState<number | null>(null)
  const draft = async (message: Message) => {
    if (drafting) return
    setDrafting(message.id)
    try {
      const result = await api.draftAi({ message_id: message.id })
      openReply({
        conversation: result.conversation_id,
        replyTo: message,
        handle: message.awaiting ? message.id : undefined,
        initialText: result.draft,
        ai: true,
      })
      toast('AI 已起草，尚未发送，请核对后再发送', 'info')
    } catch (err) {
      toast(errorText(err), 'error')
    } finally {
      setDrafting(null)
    }
  }
  return { drafting, draft }
}
