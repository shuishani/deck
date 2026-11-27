import clsx from 'clsx'
import { Copy } from 'lucide-react'
import { copyText } from '../clipboard'
import { useToast } from './Toast'

/** 复制文字并用提示告知结果。 */
export function useCopy() {
  const toast = useToast()
  return async (text: string, done = '已复制', failed = '复制失败，请手动复制') => toast((await copyText(text)) ? done : failed, 'info')
}

/** 只有图标的复制按钮。 */
export function CopyIcon({ text, label }: { text: string; label: string }) {
  const copy = useCopy()
  return (
    <button
      type="button"
      onClick={() => void copy(text)}
      title={label}
      aria-label={label}
      className="flex size-11 shrink-0 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-600 focus-visible:outline-2 focus-visible:outline-accent-500 dark:text-stone-400 dark:hover:bg-stone-800"
    >
      <Copy className="size-3.5" />
    </button>
  )
}

export function CopyRow({ label, value, big }: { label: string; value: string; big?: boolean }) {
  const copy = useCopy()
  return (
    <div className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 dark:border-stone-700 dark:bg-stone-950">
      <span className="w-16 shrink-0 text-fs12 text-stone-500">{label}</span>
      <span
        className={clsx(
          'min-w-0 flex-1 font-mono select-all',
          big ? 'truncate text-fs18 font-semibold tracking-[0.2em]' : 'text-fs12 break-all text-stone-600 dark:text-stone-300',
        )}
        title={value}
      >
        {value}
      </span>
      <button
        type="button"
        onClick={() => void copy(value)}
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-stone-500 hover:bg-stone-200/70 focus-visible:outline-2 focus-visible:outline-accent-500 dark:hover:bg-stone-800"
        aria-label={`复制${label}`}
      >
        <Copy className="size-4" />
      </button>
    </div>
  )
}
