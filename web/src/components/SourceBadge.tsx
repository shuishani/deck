import clsx from 'clsx'
import type { OverviewConversation, Source, WatchState } from '../api'
import { relative } from '../format'
import { PLATFORMS } from '../platforms'

export function SourceBadge({ source, className }: { source: Source; className?: string }) {
  return (
    <span
      title={PLATFORMS[source].name}
      className={clsx(
        'inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] text-fs10 leading-none font-semibold',
        PLATFORMS[source].tone,
        className,
      )}
    >
      {PLATFORMS[source].mark}
    </span>
  )
}

export function watchTone(watch: WatchState) {
  if (watch.state === 'off') return 'off'
  if (watch.state === 'paused') return 'paused'
  if (watch.error) return 'error'
  return watch.state === 'realtime' ? 'realtime' : 'poll'
}

export function watchShort(watch: WatchState) {
  return { off: '已禁用', paused: '已暂停', error: '异常', realtime: '实时', poll: '轮询' }[watchTone(watch)]
}

export function watchLabel(watch: WatchState) {
  if (watch.state === 'off') return '会话已禁用：不再拉取新消息，已有消息保留'
  if (watch.state === 'paused') return '已暂停监听，可在「设置 → 连接」中恢复'
  if (watch.error) return `异常：${watch.error}`
  const mode = watch.state === 'realtime' ? '实时监听' : '定时轮询'
  return `${mode} · 上次同步 ${relative(watch.last_sync_at)}`
}

export interface Problem {
  /** 简称：会话列表和卡片标题用 */
  short: string
  /** 处理办法；认不出的错误为 null，直接显示原文 */
  hint: string | null
  /** 整个平台的问题（版本、登录、工具缺失），只在平台卡片上列一次 */
  platform: boolean
}

export function problemOf(text: string, cli: string): Problem {
  const where = '（路径见 config.toml 的 [tools]）'
  if (/upgrade required|cli_upgrade_required|upgrade to cli version/i.test(text))
    return { short: `${cli} 版本过低`, platform: true, hint: `${cli} 版本过低，平台要求升级。请在运行 deck 的电脑上执行「${cli} update --confirm」${where}，然后点击「立即同步」。` }
  if (/reauthentication_required|not logged in|unauthori[sz]ed|\b401\b|token.*expired|未登录|重新登录/i.test(text))
    return { short: `${cli} 需重新登录`, platform: true, hint: `${cli} 需要重新登录。请在运行 deck 的电脑上执行「${cli} auth login」${where}。` }
  if (/找不到 CLI|No such file or directory|command not found/i.test(text))
    return { short: `未找到 ${cli}`, platform: true, hint: `未找到 ${cli}，请检查 config.toml 中的工具路径。` }
  if (/timed? ?out|超时/i.test(text)) return { short: '平台响应超时', platform: false, hint: '平台响应超时，deck 将自动重试；如持续出现，请检查网络。' }
  if (/监听断开/.test(text)) return { short: '实时推送中断', platform: false, hint: '实时推送已中断，deck 将自动重连；期间改为定时拉取，消息不会丢失。' }
  return { short: text, hint: null, platform: false }
}

export function StatusDot({ watch, className }: { watch: WatchState; className?: string }) {
  const tone = watchTone(watch)
  return (
    <span title={watchLabel(watch)} className={clsx('relative inline-flex size-2 shrink-0', className)}>
      {tone === 'realtime' && (
        <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400 opacity-50" />
      )}
      <span
        className={clsx(
          'relative inline-flex size-2 rounded-full',
          (tone === 'realtime' || tone === 'poll') && 'bg-emerald-500',
          (tone === 'paused' || tone === 'off') && 'border border-stone-400 dark:border-stone-500',
          tone === 'error' && 'bg-red-500',
        )}
      />
    </span>
  )
}

/** more：实际可能更多，显示为「N+」。 */
export function CountBadge({ count, more, label, muted, className }: { count: number; more?: boolean; label?: string; muted?: boolean; className?: string }) {
  if (!count) return null
  return (
    <span
      role={label && 'img'}
      aria-label={label}
      title={label}
      className={clsx(
        'inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-fs12 leading-none font-semibold tabular-nums',
        muted ? 'bg-stone-200 text-stone-600 dark:bg-stone-700 dark:text-stone-300' : 'bg-red-500 text-white',
        className,
      )}
    >
      {count > 99 ? '99+' : more ? `${count}+` : count}
    </span>
  )
}

/** 会话的未读条数：有需回复的为红色，其余灰色。 */
export function UnreadBadge({ conversation }: { conversation: OverviewConversation }) {
  const { unread_count: count, unread_more: more, unread_awaiting: awaiting } = conversation
  return <CountBadge count={count} more={more} muted={!awaiting} label={`${more ? '至少 ' : ''}${count} 条未读${awaiting ? '，有需回复' : ''}`} />
}
