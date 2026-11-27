import clsx from 'clsx'
import { Bot } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Level } from '../api'
import { levelOf } from '../levels'

/** 标签和胶囊共用的配色。 */
const TONES = {
  stone: ['bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300', 'bg-stone-400'],
  muted: ['bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400', 'bg-stone-400'],
  accent: ['bg-accent-50 text-accent-700 dark:bg-accent-500/15 dark:text-accent-100', 'bg-accent-500'],
  green: ['bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300', 'bg-emerald-500'],
  amber: ['bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', 'bg-amber-500'],
  red: ['bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300', 'bg-red-500'],
  sky: ['bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300', 'bg-sky-400'],
  violet: ['bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300', 'bg-violet-500'],
} as const
export type Tone = keyof typeof TONES

const TAG = 'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 text-fs12 leading-[18px] font-medium'

/** 小方角标签：任务卡片、列表行里的项目、优先级等。 */
export function Tag({ tone = 'stone', title, className, children }: { tone?: Tone; title?: string; className?: string; children: ReactNode }) {
  return <span title={title} className={clsx(TAG, TONES[tone][0], className)}>{children}</span>
}

/** 圆角胶囊：设置页里的状态、档位等；dot 时前面带一个同色圆点。 */
export function Pill({ tone = 'stone', dot, title, children }: { tone?: Tone; dot?: boolean; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={clsx('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 text-fs12 leading-5 font-medium', TONES[tone][0])}>
      {dot && <span className={clsx('size-1.5 rounded-full', TONES[tone][1])} />}
      {children}
    </span>
  )
}

/** 任务优先级标签，颜色只表示优先级。 */
export function LevelTag({ level, className }: { level: Level; className?: string }) {
  const { label, tone } = levelOf(level)
  return <Tag tone={tone} className={className}>{label}</Tag>
}

export function AiTag({ className }: { className?: string }) {
  return (
    <span className={clsx(TAG, 'font-semibold text-stone-600 ring-1 ring-stone-300 ring-inset dark:text-stone-300 dark:ring-stone-600', className)}>
      <Bot className="size-3" />
      AI
    </span>
  )
}

export function ProjectTag({ name, className }: { name: string; className?: string }) {
  return <Tag className={clsx('max-w-[10rem] truncate', className)}>{name}</Tag>
}

/** 路径太长时省略开头，保留最有辨识度的末段。 */
export function RepoPath({ path }: { path: string }) {
  const parts = path.split('/').filter(Boolean)
  const short = parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
  return (
    <span className="truncate" title={path}>
      {short}
    </span>
  )
}
