import clsx from 'clsx'
import { ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { useActions, useSubmit } from '../state'
import { useToast } from './Toast'

/** 区块标题：全站统一，标题 + 说明 + 右侧操作。 */
export function SectionHeader({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className={clsx('mb-3 flex justify-between gap-3', description ? 'items-end max-md:flex-col max-md:items-start max-md:gap-2' : 'items-center')}>
      <div className="min-w-0">
        <h2 className="text-fs15 font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-fs12 leading-relaxed text-stone-500 dark:text-stone-400">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/** 设置页的一块：标题、说明，下面是一张分行的卡片。 */
export function Section({ id, title, description, action, children, className }: {
  id?: string
  title: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section id={id} className={clsx('scroll-mt-4', className)}>
      <SectionHeader title={title} description={description} action={action} />
      <div className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm shadow-stone-900/[0.02] dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
        {children}
      </div>
    </section>
  )
}

/** 一行设置：左边名称和说明，右边控件；手机上或 stacked 时上下排。 */
export function SettingRow({ label, hint, badge, stacked, children, className }: {
  label: ReactNode
  hint?: ReactNode
  badge?: ReactNode
  stacked?: boolean
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={clsx('flex flex-col gap-3 px-4 py-4', !stacked && 'sm:flex-row sm:items-center sm:gap-8', className)}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-fs14 font-medium text-stone-800 dark:text-stone-100">{label}</span>
          {badge}
        </div>
        {hint && <p className="mt-1 text-fs12 leading-relaxed text-stone-500 dark:text-stone-400">{hint}</p>}
      </div>
      {children && <div className={clsx('shrink-0', !stacked && 'sm:max-w-[60%]')}>{children}</div>}
    </div>
  )
}

/** 设置页里次要信息的折叠：只放排查时才看的内容。 */
export function Disclosure({ summary, children, className }: { summary: string; children: ReactNode; className?: string }) {
  return (
    <details className={clsx('group', className)}>
      <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 rounded-md text-fs12 text-stone-500 select-none dark:text-stone-400 hover:text-stone-700 focus-visible:outline-2 focus-visible:outline-accent-500 sm:min-h-8 dark:hover:text-stone-200 [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronDown className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      {children}
    </details>
  )
}

/** 保存条：有改动时出现。默认放在卡片底部；floating 时整页共用一个，贴在底部。 */
export function SaveBar({ busy, disabled, error, message = '有未保存的修改', saveLabel = '保存', floating, onCancel, onSave }: {
  busy: boolean
  disabled?: boolean
  error?: string | null
  message?: string
  saveLabel?: string
  floating?: boolean
  onCancel: () => void
  onSave: () => void
}) {
  return (
    <div
      className={clsx(
        'flex items-center gap-2 bg-stone-50 px-4 py-2.5 dark:bg-stone-800/40',
        floating && 'sticky bottom-3 z-10 overflow-hidden rounded-xl border border-stone-200 shadow-lg dark:border-stone-700',
      )}
    >
      <p role={error ? 'alert' : 'status'} className={clsx('min-w-0 flex-1 text-fs12', error ? 'text-red-600 dark:text-red-400' : 'text-stone-500')}>{error ?? message}</p>
      <button onClick={onCancel} disabled={busy} className="h-7 shrink-0 rounded-md px-2.5 text-fs12 font-medium text-stone-600 hover:bg-stone-200/60 max-md:h-11 dark:text-stone-300 dark:hover:bg-stone-700">
        还原
      </button>
      <button
        onClick={onSave}
        disabled={busy || disabled}
        className="h-7 shrink-0 rounded-md bg-accent-600 px-3 text-fs12 font-medium text-white hover:bg-accent-700 disabled:opacity-50 max-md:h-11"
      >
        {busy ? '保存中…' : saveLabel}
      </button>
    </div>
  )
}

export const numberInput =
  'h-8 w-20 rounded-lg border border-stone-200 bg-white px-2.5 text-left text-fs13 text-stone-900 tabular-nums outline-none max-md:h-10 dark:text-stone-100 focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-stone-700 dark:bg-stone-950'

/** 保存设置：成功后提示并刷新，失败把原因留给保存条显示。 */
export function useSettingsSave() {
  const { bump } = useActions()
  const toast = useToast()
  const submit = useSubmit()
  const save = (body: Parameters<typeof api.updateConfig>[0], done: string) => submit.run(async () => {
    await api.updateConfig(body)
    toast(done)
    bump()
  })
  return { ...submit, save }
}
