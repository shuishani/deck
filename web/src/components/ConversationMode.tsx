import clsx from 'clsx'
import type { ConversationMode } from '../api'
import { CONVERSATION_MODES, inactiveNote } from '../conversationModes'
import { useData } from '../state'

const segment = (active: boolean) =>
  clsx(
    'min-h-11 rounded-md px-1 py-1 text-fs12 sm:min-h-8',
    active ? 'bg-white font-medium shadow-sm dark:bg-stone-900' : 'text-stone-500 hover:text-stone-700 dark:hover:text-stone-300',
  )

/** 服务端判定的全局 AI 是否就绪；配置未加载时按未就绪处理。 */
export const useAiReady = () => !!useData().config?.ai_ready

/** 会话四档选择（受控）；value 为 null 表示所选会话档位不同，一项都不选中。 */
export function ConversationModePicker({ value, onChange, disabled }: {
  value: ConversationMode | null
  onChange: (mode: ConversationMode) => void
  disabled?: boolean
}) {
  return (
    <div className="grid grid-cols-2 gap-1 rounded-lg bg-stone-100 p-1 min-[360px]:grid-cols-4 dark:bg-stone-800/70" role="radiogroup" aria-label="接收与 AI">
      {CONVERSATION_MODES.map((item) => (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={value === item.id}
          disabled={disabled}
          onClick={() => value !== item.id && onChange(item.id)}
          className={segment(value === item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** 当前档位的说明；全局 AI 未就绪时追加“暂不生效”。 */
export function ConversationModeNote({ mode, ready }: { mode: ConversationMode; ready: boolean }) {
  const note = inactiveNote(mode, ready)
  return (
    <>
      <p className="text-fs12 text-stone-500">{CONVERSATION_MODES.find((item) => item.id === mode)?.hint}</p>
      {note && <p className="text-fs12 text-amber-700 dark:text-amber-400">{note}</p>}
    </>
  )
}
