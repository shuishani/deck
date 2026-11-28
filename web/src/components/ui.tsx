import clsx from 'clsx'
import { Check, ChevronDown, ChevronLeft, X } from 'lucide-react'
import { Fragment, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      {...props}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-accent-500/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        size === 'md' ? 'h-8 px-3 text-fs13' : 'h-7 px-2.5 text-fs12',
        variant === 'primary' && 'bg-accent-600 text-white hover:bg-accent-700',
        variant === 'secondary' &&
          'border border-stone-200 bg-white text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800',
        variant === 'ghost' && 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800',
        variant === 'danger' && 'bg-red-600 text-white hover:bg-red-700',
        className,
      )}
    />
  )
}

type LayerEntry = { id: number; close: () => void; popped: boolean }
let nextLayerId = 0
let ignoringPops = 0
const layerStack: LayerEntry[] = []

function onLayerPop() {
  if (ignoringPops > 0) {
    ignoringPops--
    return
  }
  const top = layerStack.pop()
  if (!top) return
  top.popped = true
  top.close()
}

function onLayerKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || layerStack.length === 0) return
  const top = layerStack[layerStack.length - 1]
  top.close()
}

function onLayerHashChange() {
  if (layerStack.length === 0) return
  // 真正切换路由时统一收起所有叠加浮层，不回退历史，避免底层弹窗残留盖在新页面上。
  const toClose = layerStack.splice(0, layerStack.length)
  for (let i = toClose.length - 1; i >= 0; i--) {
    toClose[i].popped = true
    toClose[i].close()
  }
}

let popBound = false
function ensurePopListener() {
  if (popBound) return
  popBound = true
  window.addEventListener('popstate', onLayerPop)
  window.addEventListener('keydown', onLayerKey)
  window.addEventListener('hashchange', onLayerHashChange)
}

/** 浮层统一管理：每层独立压入一条历史状态（不在 popstate 里补推，兼容微信 WKWebView）、按打开顺序分配 zIndex、切换路由统一收起。 */
export function useBackToClose(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose)
  const [zIndex, setZIndex] = useState(40)
  useEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    if (!open) return
    ensurePopListener()
    const id = ++nextLayerId
    const entry: LayerEntry = { id, close: () => closeRef.current(), popped: false }
    layerStack.push(entry)
    setZIndex(40 + (layerStack.length - 1) * 2)
    const base = window.history.state && typeof window.history.state === 'object' ? window.history.state : {}
    window.history.pushState({ ...base, __deckLayer: id }, '', window.location.href)
    return () => {
      const idx = layerStack.indexOf(entry)
      if (idx !== -1) layerStack.splice(idx, 1)
      if (entry.popped) return
      // 仅当栈顶仍是本层对应的历史项时回退一步，并用 ignoringPops 防止误关下一层。
      if (window.history.state?.__deckLayer === id) {
        ignoringPops++
        window.history.back()
      }
    }
  }, [open])

  return zIndex
}

export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  width = 'max-w-lg',
  fullScreenMobile = false,
  trackHistory = true,
}: {
  open: boolean
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: string
  fullScreenMobile?: boolean
  trackHistory?: boolean
}) {
  const titleId = useId()
  const zIndex = useBackToClose(open && trackHistory, onClose)
  if (!open) return null
  return (
    <div style={{ zIndex }} className="fixed inset-0 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className={clsx('absolute inset-0 bg-stone-900/30 backdrop-blur-[2px] dark:bg-black/50', fullScreenMobile && 'max-sm:hidden')} onClick={onClose} />
      <div
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        className={clsx(
          'relative flex w-full flex-col border border-stone-200 bg-white shadow-xl sm:max-h-[90vh] sm:rounded-2xl dark:border-stone-800 dark:bg-stone-900',
          fullScreenMobile ? 'max-sm:h-dvh max-sm:max-h-dvh max-sm:rounded-none max-sm:border-0' : 'max-h-[90vh] rounded-t-2xl',
          width,
        )}
      >
        <div className={clsx('flex items-center gap-2 border-b border-stone-100 py-3.5 dark:border-stone-800', fullScreenMobile ? 'px-3 sm:px-5' : 'px-5')}>
          {fullScreenMobile && (
            <button onClick={onClose} className="-ml-1 rounded-md p-1 text-stone-500 sm:hidden" aria-label="关闭">
              <ChevronLeft className="size-5" />
            </button>
          )}
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-fs15 font-semibold">{title}</h2>
          <button
            onClick={onClose}
            className={clsx('rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600 dark:hover:bg-stone-800', fullScreenMobile && 'max-sm:hidden')}
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className={clsx('scroll-thin flex-1 overflow-y-auto px-4 py-4 sm:px-5', !footer && 'max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))]')}>{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-stone-100 px-4 py-3 sm:px-5 max-sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))] dark:border-stone-800">{footer}</div>
        )}
      </div>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-fs13 font-medium text-stone-700 dark:text-stone-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-fs12 text-stone-500 dark:text-stone-400">{hint}</span>}
    </label>
  )
}

/** 触屏设备：Enter 换行、用按钮发送；消息改为点按打开操作。 */
export const TOUCH = window.matchMedia('(pointer: coarse)').matches

/** 多行输入框统一按键：Enter 发送，Shift + Enter 换行；输入法选词的 Enter 和触屏上的 Enter 不算发送。 */
export function sendsOnEnter(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
  return event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !TOUCH
}

/** 虚线新建卡片，项目列表与任务看板共用。 */
export const addCardClass =
  'flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stone-300 bg-transparent text-fs13 font-medium text-stone-500 transition-colors hover:border-accent-500/60 hover:bg-white/80 hover:text-accent-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-stone-700 dark:text-stone-400 dark:hover:border-accent-500/50 dark:hover:bg-stone-900/60 dark:hover:text-accent-400'

/** 聊天气泡、滚动容器与底部输入区，消息页和管家共用一套；亮色底与微信内置浏览器底栏 #ededed 保持一致。 */
export const chatBgClass = 'bg-[#ededed] dark:bg-stone-950'
export function bubbleClass(mine: boolean, first = true) {
  return clsx(
    'min-w-0 max-w-full overflow-hidden rounded-2xl px-3 py-2 [overflow-wrap:anywhere]',
    mine
      ? clsx('bg-accent-100 dark:bg-accent-700/30', first && 'rounded-tr-md')
      : clsx('bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border dark:border-stone-800 dark:bg-stone-900 dark:shadow-none', first && 'rounded-tl-md'),
  )
}
export const BUBBLE_WIDTH = 'max-w-[min(40rem,82%)]'
export function chatColumnClass(mine: boolean) {
  return clsx('relative flex min-w-0 flex-col', BUBBLE_WIDTH, mine ? 'items-end' : 'items-start')
}
export const chatScrollClass = clsx('scroll-thin min-h-0 flex-1 overflow-x-hidden overflow-y-auto', chatBgClass)

/** 发消息、问管家共用的底部输入栏外壳、白底输入槽和发送按钮。 */
export const composerFooterClass = clsx(
  'shrink-0 px-3 pt-1.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] md:px-4',
  chatBgClass,
)
export const composerBoxClass =
  'rounded-2xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.05)] transition-shadow focus-within:shadow-[0_2px_8px_rgba(0,0,0,0.08)] dark:bg-stone-900 dark:shadow-none dark:ring-1 dark:ring-stone-800'
export const composerInputClass = 'block w-full resize-none bg-transparent px-3 pt-2.5 text-fs14 leading-[1.6] outline-none placeholder:text-stone-400 md:min-h-[3.6rem]'
export const composerActionsClass = 'flex items-center justify-between gap-2 px-2 py-1 md:py-2'
export const sendButtonClass =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-accent-600 px-3 text-fs12 font-medium text-white hover:bg-accent-700 disabled:opacity-40'

export const inputClass =
  'w-full rounded-lg border border-stone-200 bg-white px-3 py-2 text-fs14 outline-none placeholder:text-stone-400 focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20 dark:border-stone-700 dark:bg-stone-950'

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: ReactNode
  disabled?: boolean
}) {
  return (
    <label className={clsx('relative inline-flex items-center gap-2 select-none', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          'relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors',
          checked ? 'bg-accent-600' : 'bg-stone-300 dark:bg-stone-700',
        )}
      >
        <span
          className={clsx(
            'absolute top-[2px] size-[14px] rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-[16px]' : 'translate-x-[2px]',
          )}
        />
      </button>
      <span className="text-fs13 text-stone-700 dark:text-stone-300">{label}</span>
    </label>
  )
}

export function Chips<T extends string>({
  value,
  options,
  onChange,
  label,
  nowrap,
  className,
}: {
  value: T
  options: { id: T; label: ReactNode; count?: number }[]
  onChange: (value: T) => void
  label?: string
  nowrap?: boolean
  className?: string
}) {
  return (
    <div
      role={label ? 'group' : undefined}
      aria-label={label}
      className={clsx('no-scrollbar flex gap-1.5', nowrap ? 'flex-nowrap overflow-x-auto' : 'flex-wrap', className)}
    >
      {options.map((option) => (
        <button
          key={option.id || '__all__'}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={clsx(
            'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-fs12 font-medium transition-colors max-md:h-9 max-md:px-3.5 max-md:text-fs13',
            value === option.id
              ? 'border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
              : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800',
          )}
        >
          {option.label}
          {option.count !== undefined && option.count > 0 && (
            <span className={clsx('tabular-nums', value === option.id ? 'opacity-70' : 'text-stone-400')}>
              {option.count}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

export function Tabs<T extends string>({
  value,
  options,
  hrefOf,
  className,
}: {
  value: T
  options: { id: T; label: ReactNode }[]
  hrefOf: (id: T) => string
  className?: string
}) {
  return (
    <nav className={clsx('no-scrollbar flex gap-1 overflow-x-auto', className)}>
      {options.map((option) => (
        <a
          key={option.id}
          href={hrefOf(option.id)}
          className={clsx(
            'relative inline-flex min-h-10 shrink-0 items-center px-3 pt-1 pb-1.5 text-fs14 font-medium transition-colors',
            value === option.id
              ? 'text-stone-900 after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-accent-600 dark:text-stone-50'
              : 'text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200',
          )}
        >
          {option.label}
        </a>
      ))}
    </nav>
  )
}

/** 下拉选择：弹层挂到 body，不会被卡片的 overflow 裁掉，靠近屏幕底部时向上展开。 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  field,
}: {
  value: T
  /** section：分组标题，出现在这一项之前。 */
  options: { id: T; label: string; hint?: ReactNode; section?: string }[]
  onChange: (value: T) => void
  label: string
  className?: string
  /** 表单里用：和输入框同样的边框与高度。 */
  field?: boolean
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!anchor) return
    const close = () => setAnchor(null)
    const inside = (target: EventTarget | null) =>
      !!target && (list.current?.contains(target as Node) || button.current?.contains(target as Node))
    const onDown = (event: PointerEvent) => !inside(event.target) && close()
    const onScroll = (event: Event) => {
      if (list.current?.contains(event.target as Node)) return
      // 打开前的滚动事件可能延迟到达；锚点没移动时，不关闭菜单。
      const current = button.current?.getBoundingClientRect()
      if (!current || current.top !== anchor.top || current.left !== anchor.left) close()
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close()
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey)
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [anchor])

  const current = options.find((option) => option.id === value)
  let style: CSSProperties | undefined
  if (anchor) {
    const below = window.innerHeight - anchor.bottom
    const up = below < 260 && anchor.top > below
    const minWidth = Math.max(anchor.width, 176)
    const alignRight = !field && anchor.right - minWidth >= 8 && anchor.left + minWidth > window.innerWidth - 8
    const left = alignRight
      ? Math.max(8, anchor.right - minWidth)
      : Math.max(8, Math.min(anchor.left, window.innerWidth - minWidth - 8))
    style = {
      position: 'fixed',
      minWidth,
      maxWidth: window.innerWidth - 16,
      maxHeight: Math.min(320, (up ? anchor.top : below) - 12),
      left,
      ...(up ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={!!anchor}
        onClick={() => setAnchor(anchor ? null : (button.current?.getBoundingClientRect() ?? null))}
        className={clsx(
          'inline-flex min-w-0 items-center justify-between gap-1.5 text-left',
          field &&
            'h-10 w-full rounded-lg border border-stone-200 bg-white px-3 text-fs14 outline-none focus-visible:border-accent-500 focus-visible:ring-2 focus-visible:ring-accent-500/20 aria-expanded:border-accent-500 dark:border-stone-700 dark:bg-stone-950',
          className,
        )}
      >
        <span className="truncate">{current?.label}</span>
        <ChevronDown className={clsx('size-3.5 shrink-0 opacity-60 transition-transform', anchor && 'rotate-180')} />
      </button>
      {anchor &&
        createPortal(
          <div
            ref={list}
            role="listbox"
            aria-label={label}
            style={style}
            className="z-50 overflow-y-auto overscroll-contain rounded-xl border border-stone-200 bg-white p-1 shadow-xl shadow-stone-900/10 dark:border-stone-700 dark:bg-stone-900"
          >
            {options.map((option) => (
              <Fragment key={option.id}>
              {option.section && (
                <p className="px-2.5 pt-2 pb-1 text-fs12 font-medium text-stone-400 first:pt-1">{option.section}</p>
              )}
              <button
                type="button"
                role="option"
                aria-selected={option.id === value}
                onClick={() => {
                  setAnchor(null)
                  if (option.id !== value) onChange(option.id)
                }}
                className={clsx(
                  'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-fs13 max-md:py-2.5 max-md:text-fs14',
                  option.id === value
                    ? 'bg-accent-50 font-medium text-accent-700 dark:bg-accent-500/15 dark:text-accent-100'
                    : 'text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-800',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.hint !== undefined && <span className="shrink-0 text-fs12 text-stone-400 tabular-nums">{option.hint}</span>}
                <Check className={clsx('size-3.5 shrink-0', option.id === value ? 'text-accent-600 dark:text-accent-500' : 'invisible')} />
              </button>
              </Fragment>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}

/** 下拉菜单和右键菜单共用的面板与菜单项。 */
export const menuPanelClass = 'min-w-36 rounded-lg border border-stone-200 bg-white p-1 shadow-lg shadow-stone-900/10 dark:border-stone-700 dark:bg-stone-900'
export function menuItemClass(danger?: boolean) {
  return clsx(
    'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-fs13 disabled:opacity-40',
    danger ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10' : 'text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-800',
  )
}

export function Menu({
  trigger,
  items,
  align = 'right',
}: {
  trigger: (toggle: () => void) => ReactNode
  items: ({ label: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean } | 'divider')[]
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div ref={ref} className="relative">
      {trigger(() => setOpen((value) => !value))}
      {open && (
        <div
          className={clsx(menuPanelClass, 'absolute top-full z-30 mt-1', align === 'right' ? 'right-0' : 'left-0')}
        >
          {items.map((item, index) =>
            item === 'divider' ? (
              <div key={index} className="my-1 h-px bg-stone-100 dark:bg-stone-800" />
            ) : (
              <button
                key={index}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.onClick()
                }}
                className={menuItemClass(item.danger)}
              >
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  )
}

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
  busy,
  tone = 'danger',
  cancelLabel = '取消',
}: {
  open: boolean
  title: string
  children: ReactNode
  confirmLabel: string
  onConfirm: () => void
  onClose: () => void
  busy?: boolean
  tone?: 'danger' | 'primary'
  cancelLabel?: string
}) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={busy ? () => {} : onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={tone} onClick={onConfirm} disabled={busy}>
            {busy ? '处理中…' : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-fs14 leading-relaxed text-stone-600 dark:text-stone-300">{children}</div>
    </Dialog>
  )
}
