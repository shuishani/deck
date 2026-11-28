import type { Conversation, ConversationMode, ReplyScope } from './api'

/** 会话四档，每档包含上一档。弹窗、集中页面和会话列表共用这一份定义。 */
export const CONVERSATION_MODES: { id: ConversationMode; label: string; hint: string }[] = [
  { id: 'off', label: '停止监听', hint: '不再接收新消息，已有消息保留。' },
  { id: 'listen', label: '仅监听', hint: '接收消息并提醒，AI 不读取。' },
  { id: 'ai', label: 'AI 可读', hint: 'AI 可读取消息，用于管家和起草。' },
  { id: 'draft', label: 'AI 回复', hint: '超时未回时管家可直接代答或追问，仅对开启后的新消息生效。' },
]

export const modeLabel = (mode: ConversationMode) => CONVERSATION_MODES.find((item) => item.id === mode)?.label ?? mode

/** 选了需要 AI 的档位但全局 AI 未就绪时的说明；其余返回 null。 */
export function inactiveNote(mode: ConversationMode, ready: boolean): string | null {
  return !ready && (mode === 'ai' || mode === 'draft') ? '全局 AI 未启用，暂不生效。' : null
}

/** 需回复范围：只决定消息是否计入需回复。 */
export const REPLY_SCOPES: { id: ReplyScope['scope']; label: string; hint: string }[] = [
  { id: 'all', label: '全部', hint: '别人发的每条消息都计入需回复。' },
  { id: 'mentions', label: '仅 @我', hint: '只计入 @我或回复我的消息。' },
  { id: 'keywords', label: '关键词', hint: '只计入包含关键词的消息。' },
  { id: 'off', label: '不计入', hint: '消息照常保存，不计入需回复。' },
]

export const chatLabel = (chat: Conversation['chat']) => (chat === 'direct' ? '单聊' : '群聊')

export const scopeLabel = (scope: ReplyScope['scope']) => REPLY_SCOPES.find((item) => item.id === scope)?.label ?? scope
