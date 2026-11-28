import clsx from 'clsx'
import { ChevronLeft, Settings2, Sparkles, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { href } from '../router'
import { AssistThread } from './AssistThread'
import { useBackToClose } from './ui'

const examples = ['昨天有谁找我？', '还有哪些需回复没处理？', '本周哪些任务快到期或已逾期？', '哪些会话还不是 AI 可读？']

/** 管家：只有一个持续对话，记录在服务端，跨设备共用。抽屉首次打开后一直保留，关闭再打开不丢输入。 */
export function AskAiDrawer({ open, onClose, draft }: { open: boolean; onClose: () => void; draft?: { text: string; at: number } }) {
  const aside = useRef<HTMLElement>(null)
  const zIndex = useBackToClose(open, onClose)

  useEffect(() => {
    if (!open) return
    setTimeout(() => aside.current?.querySelector('textarea')?.focus(), 0)
  }, [open])

  return (
    <>
      <div
        style={{ zIndex }}
        className={clsx(
          'fixed inset-0 bg-stone-900/20 transition-opacity dark:bg-black/40',
          open ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={onClose}
      />
      <aside
        ref={aside}
        style={{ zIndex }}
        className={clsx(
          'fixed inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-stone-200 bg-white transition-[translate,visibility,box-shadow] dark:border-stone-800 dark:bg-stone-900',
          open ? 'visible translate-x-0 shadow-2xl' : 'invisible translate-x-full shadow-none',
        )}
      >
        <header className="flex h-14 items-center gap-2 border-b border-stone-100 px-3 md:px-4 dark:border-stone-800">
          <button onClick={onClose} className="-ml-1 rounded-md p-1 text-stone-500 md:hidden" aria-label="关闭">
            <ChevronLeft className="size-5" />
          </button>
          <span className="flex size-7 items-center justify-center rounded-lg bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-200">
            <Sparkles className="size-4" />
          </span>
          <h2 className="flex-1 font-semibold">管家</h2>
          <a
            href={href({ name: 'settings', tab: 'ai' })}
            onClick={onClose}
            className="flex size-11 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 max-md:-mr-1 md:size-9 dark:text-stone-400 dark:hover:bg-stone-800"
            aria-label="管家设置"
            title="管家设置"
          >
            <Settings2 className="size-5 md:size-4" />
          </a>
          <button onClick={onClose} className="rounded-md p-1 text-stone-400 hover:bg-stone-100 max-md:hidden dark:hover:bg-stone-800" aria-label="关闭">
            <X className="size-4" />
          </button>
        </header>
        <AssistThread
          onNavigate={onClose}
          draft={draft}
          empty={(ctx) => (
            <div className="space-y-2">
              <p className="text-fs13 leading-relaxed text-stone-500 dark:text-stone-400">
                可以问谁找过你、哪些还没回、任务进展，也可以让管家改会话设置、建任务或回复消息。
              </p>
              <div className="flex flex-col gap-2">
                {examples.map((example) => (
                  <button
                    key={example}
                    onClick={() => void ctx.submit({ question: example })}
                    disabled={ctx.locked}
                    className="rounded-lg border border-stone-200 px-3 py-2 text-left text-fs13 text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent dark:border-stone-700 dark:text-stone-200 dark:hover:border-stone-600 dark:hover:bg-stone-800"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>
          )}
        />
      </aside>
    </>
  )
}
