import clsx from 'clsx'
import { Ban, CircleCheck, Laptop, LogOut, MonitorSmartphone, Plus, ShieldAlert, Smartphone, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api, UNAUTHORIZED_EVENT, type AccessAddress, type DeviceSession, type EntryPlan } from '../../api'
import { Disclosure, SectionHeader } from '../../components/SettingsLayout'
import { EmptyState, ErrorBar, Skeleton } from '../../components/Feedback'
import { Tag } from '../../components/Tags'
import { CopyIcon, CopyRow } from '../../components/Copy'
import { useToast } from '../../components/Toast'
import { Button, ConfirmDialog, Dialog } from '../../components/ui'
import { fullTime, relative } from '../../format'
import { useLoad, useSubmit } from '../../state'
import { AddDeviceDialog } from './Pairing'

export function Access() {
  const toast = useToast()
  const { data, error, loading, reload } = useLoad(() => api.access(), [])
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<DeviceSession | null>(null)
  const [disabling, setDisabling] = useState<DeviceSession | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const [viewing, setViewing] = useState<DeviceSession | null>(null)
  const { busy, run } = useSubmit((message) => toast(message, 'error'))

  async function signOut() {
    const done = await run(async () => {
      await api.logout()
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT))
    })
    if (!done) setLoggingOut(false)
  }

  const remove = (session: DeviceSession) => run(async () => {
    await api.removeSession(session.id)
    toast(`已移除 ${deviceName(session.user_agent)}`)
    setRemoving(null)
    void reload()
  })

  function toggle(session: DeviceSession) {
    const disable = !session.disabled_at
    return run(async () => {
      await api.setSessionDisabled(session.id, disable)
      toast(`已${disable ? '禁用' : '启用'} ${deviceName(session.user_agent)}`)
      setDisabling(null)
      void reload()
    })
  }

  const sessions = [...(data?.sessions ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || (b.last_seen_at ?? '').localeCompare(a.last_seen_at ?? ''),
  )
  const primary = data ? (data.addresses.find((a) => a.recommended) ?? data.addresses[0]) : undefined

  return (
    <div className="space-y-8">
      {data && primary && <Addresses addresses={data.addresses} primary={primary} plan={data.entry_plan} onSaved={reload} />}
      <section className="space-y-3">
      <SectionHeader
        title="已登录的设备"
        action={
          <Button variant="primary" onClick={() => setAdding(true)} disabled={!data}>
            <Plus className="size-3.5" />
            添加设备
          </Button>
        }
      />

      {error && <ErrorBar message={error} onRetry={reload} />}
      {loading && (
        <div className="space-y-2 rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}
      {!loading && !error && sessions.length === 0 && (
        <EmptyState icon={<MonitorSmartphone className="size-5" />} title="暂无已登录设备" />
      )}
      {sessions.length > 0 && (
        <ul className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
          {sessions.map((session) => (
            <li key={session.id} className={clsx('flex items-center gap-3 px-4 py-3', session.disabled_at && 'bg-stone-50/80 dark:bg-stone-950/40')}>
              <span
                className={clsx(
                  'flex size-9 shrink-0 items-center justify-center rounded-lg bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400',
                  session.disabled_at && 'opacity-50',
                )}
              >
                {isPhone(session.user_agent) ? <Smartphone className="size-4" /> : <Laptop className="size-4" />}
              </span>
              <button
                onClick={() => setViewing(session)}
                disabled={busy}
                className={clsx('min-h-11 min-w-0 flex-1 text-left', session.disabled_at && 'opacity-60')}
                title="查看设备详情"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate font-medium">{deviceName(session.user_agent)}</span>
                  {session.current && (
                    <span className="rounded bg-accent-50 px-1.5 text-fs12 leading-[18px] font-medium text-accent-700 dark:bg-accent-500/15 dark:text-accent-100">
                      当前设备
                    </span>
                  )}
                  {session.disabled_at && (
                    <span className="rounded bg-stone-200 px-1.5 text-fs12 leading-[18px] font-medium text-stone-600 dark:bg-stone-700 dark:text-stone-300">
                      已禁用
                    </span>
                  )}
                  {primary && offPrimary(session, primary) && (
                    <span title="通过其他地址登录，点开查看">
                      <Tag tone="amber">其他地址</Tag>
                    </span>
                  )}
                </div>
                <p className="truncate text-fs12 text-stone-500 dark:text-stone-400">
                  {session.current
                    ? '正在使用'
                    : session.disabled_at
                      ? `${relative(session.disabled_at)}禁用`
                      : `${relative(session.last_seen_at)}活跃`}
                </p>
              </button>
              <Button variant="ghost" size="sm" onClick={() => setViewing(session)} disabled={busy} aria-label={`管理 ${deviceName(session.user_agent)}`} className="max-sm:h-11">
                管理
              </Button>
            </li>
          ))}
        </ul>
      )}
      </section>

      <DeviceDialog
        session={viewing}
        primary={primary}
        busy={busy}
        onClose={() => setViewing(null)}
        onLogout={() => (setViewing(null), setLoggingOut(true))}
        onDisable={(session) => (setViewing(null), setDisabling(session))}
        onEnable={(session) => (setViewing(null), void toggle(session))}
        onRemove={(session) => (setViewing(null), setRemoving(session))}
      />
      {primary && <AddDeviceDialog open={adding} onClose={() => setAdding(false)} address={primary} />}
      <ConfirmDialog
        open={!!removing}
        title="移除设备？"
        confirmLabel="移除"
        busy={busy}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && void remove(removing)}
      >
        {`${removing ? deviceName(removing.user_agent) : ''} 的登录凭据将失效。再次访问需重新配对。`}
      </ConfirmDialog>
      <ConfirmDialog
        open={!!disabling}
        title="禁用该设备？"
        confirmLabel="禁用"
        busy={busy}
        onClose={() => setDisabling(null)}
        onConfirm={() => disabling && void toggle(disabling)}
      >
        {`${disabling ? deviceName(disabling.user_agent) : ''} 将无法访问 deck。登录状态保留，可重新启用。`}
      </ConfirmDialog>
      <ConfirmDialog
        open={loggingOut}
        title="退出登录？"
        confirmLabel="退出"
        busy={busy}
        onClose={() => setLoggingOut(false)}
        onConfirm={() => void signOut()}
      >
        退出后，当前设备需重新配对登录。
      </ConfirmDialog>
    </div>
  )
}

function Addresses({ addresses, primary, plan, onSaved }: { addresses: AccessAddress[]; primary: AccessAddress; plan: EntryPlan | null; onSaved: () => Promise<void> }) {
  const toast = useToast()
  const { busy: saving, run } = useSubmit((message) => toast(message, 'error'))
  function pin() {
    return run(async () => {
      await api.pinEntry(primary.url)
      toast('入口地址已保存，网络路由未修改', 'info')
      await onSaved()
    })
  }
  const here = window.location.origin
  const isHere = (address: AccessAddress) => originOf(address.url) === here
  const others = addresses.filter((a) => a !== primary)
  return (
    <section className="space-y-3">
      <SectionHeader title="访问地址" />
      <div className="space-y-3 rounded-xl border border-stone-200 bg-white px-4 py-3.5 dark:border-stone-800 dark:bg-stone-900">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-1.5">
              <span className="truncate font-mono text-fs15 font-medium">{displayUrl(primary.url)}</span>
              {isHere(primary) && <Tag tone="accent">当前使用</Tag>}
              {primary.pinned && <Tag tone="stone">固定入口</Tag>}
            </p>
            <div className="mt-1 flex flex-col gap-0.5 text-fs12 text-stone-500 sm:flex-row sm:flex-wrap sm:items-center sm:gap-1.5 dark:text-stone-400">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={clsx(
                    'size-2 shrink-0 rounded-full',
                    !primary.usable ? 'bg-red-500' : primary.kind === 'lan' && primary.remote !== 'active' ? 'bg-amber-500' : 'bg-emerald-500',
                  )}
                />
                {primary.label}
              </span>
              <span className="hidden text-stone-300 sm:inline dark:text-stone-600">·</span>
              <span>{primary.status}</span>
            </div>
          </div>
          <CopyIcon text={primary.url} label="复制地址" />
        </div>
        {!primary.usable && <p role="alert" className="text-fs12 text-red-600 dark:text-red-400">入口地址当前不可用，请检查服务器地址及监听配置。</p>}
        {!primary.secure && primary.kind !== 'local' && <p className="text-fs12 text-amber-700 dark:text-amber-300">此地址使用 HTTP，仅应在可信网络中访问。</p>}
        {!primary.pinned && plan && (
          <div className="space-y-1.5">
            <Button onClick={pin} disabled={saving}>{saving ? '保存中…' : '固定入口'}</Button>
            <p className="text-fs12 text-stone-500">仅保存地址，不修改网络路由。</p>
          </div>
        )}
        {primary.kind === 'lan' && primary.remote !== 'active' && plan && (
          <RemoteSetup plan={plan} />
        )}
      </div>
      {others.length > 0 && (
        <Disclosure summary="其他地址">
          <p className="mt-1 text-fs12 text-stone-500">仅用于网络诊断，日常访问请使用上方入口。</p>
          <ul className="mt-2 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
            {others.map((address) => (
              <li key={address.url} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-fs13 font-medium">
                    {address.label}
                    {isHere(address) && <Tag tone="accent">当前使用</Tag>}
                  </p>
                  <p className="truncate text-fs12 text-stone-500 dark:text-stone-400">
                    <span className="font-mono">{displayUrl(address.url)}</span>
                    <span className="mx-1.5 text-stone-300 dark:text-stone-600">·</span>
                    {address.status}
                  </p>
                </div>
                <CopyIcon text={address.url} label="复制地址" />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  )
}

function RemoteSetup({ plan }: { plan: EntryPlan }) {
  return (
    <div className="space-y-2 text-fs12 leading-relaxed text-stone-600 dark:text-stone-300">
      {!plan.running && <p role="status" className="text-amber-700 dark:text-amber-300">Tailscale 未运行，远程访问不可用。</p>}
      {!plan.routes_known
        ? <p role="alert" className="text-amber-700 dark:text-amber-300">无法读取现有路由，暂不提供配置命令。</p>
        : plan.running && <p role="status" className="text-amber-700 dark:text-amber-300">{plan.remote === 'pending' ? '远程路由待批准，暂不可远程访问。' : '远程访问尚未配置。'}</p>}
      <Disclosure summary="远程访问设置">
        <div className="space-y-2 rounded-lg bg-stone-50 px-3 py-2.5 dark:bg-stone-950">
          <p>配置完成后，可通过同一地址在局域网或 Tailscale 网络中访问。</p>
          {plan.remote === 'pending' ? (
            <p>路由 <span className="font-mono">{plan.route}</span> 待批准。请在 Tailscale 管理后台批准路由并检查访问规则。</p>
          ) : (
            <>
              <p>{plan.routes_known ? '以下命令会修改 Tailscale 路由。确认影响后在运行 deck 的电脑上执行，随后须由管理员批准。' : '为避免覆盖现有路由，须先恢复 Tailscale 状态查询。'}</p>
              {plan.command && <CopyRow label="宣告路由" value={plan.command} />}
              {plan.rollback_command && <CopyRow label="恢复原路由" value={plan.rollback_command} />}
            </>
          )}
          {plan.warnings.map((warning) => <p key={warning} className="text-stone-500 dark:text-stone-400">{warning}</p>)}
        </div>
      </Disclosure>
    </div>
  )
}

function originOf(url: string) {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

function displayUrl(url: string) {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

function offPrimary(session: DeviceSession, primary: AccessAddress) {
  if (!session.origin) return false
  const host = new URL(session.origin).hostname
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') return false
  return session.origin !== originOf(primary.url)
}

function networkOf(ip: string) {
  if (!ip) return '未知'
  if (ip === '127.0.0.1' || ip === '::1') return '服务器本机'
  const [a, b] = ip.split('.').map(Number)
  if (a === 100 && b >= 64 && b <= 127) return 'Tailscale'
  if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return '局域网'
  return '其他网络'
}

function DeviceDialog({
  session,
  primary,
  busy,
  onClose,
  onLogout,
  onDisable,
  onEnable,
  onRemove,
}: {
  session: DeviceSession | null
  primary: AccessAddress | undefined
  busy: boolean
  onClose: () => void
  onLogout: () => void
  onDisable: (session: DeviceSession) => void
  onEnable: (session: DeviceSession) => void
  onRemove: (session: DeviceSession) => void
}) {
  if (!session) return null
  const status = session.current ? '当前设备' : session.disabled_at ? `已禁用（${fullTime(session.disabled_at)}）` : '正常'
  const off = primary && offPrimary(session, primary)
  const rows: [string, ReactNode][] = [
    ['设备', deviceName(session.user_agent)],
    ['状态', status],
    ['登录地址', session.origin ? <span className="font-mono break-all">{displayUrl(session.origin)}</span> : '未记录'],
    ['来源 IP', <span className="font-mono">{session.ip || '未知'}</span>],
    ['网络', networkOf(session.ip)],
    ['登录时间', fullTime(session.created_at)],
    ['最近活跃', session.last_seen_at ? `${fullTime(session.last_seen_at)}（${relative(session.last_seen_at)}）` : '—'],
    ['登录有效期', '最近一次活跃后 30 天'],
    ['浏览器标识', <span className="font-mono text-fs12 break-all text-stone-500">{session.user_agent || '未知'}</span>],
  ]
  return (
    <Dialog
      open
      onClose={onClose}
      title="设备管理"
      width="max-w-md"
      footer={
        <>
          <Button onClick={onClose} disabled={busy} className="max-sm:h-11">关闭</Button>
          {session.current ? (
            <Button onClick={onLogout} disabled={busy} className="max-sm:h-11"><LogOut className="size-3.5" />退出登录</Button>
          ) : (
            <>
              {session.disabled_at
                ? <Button onClick={() => onEnable(session)} disabled={busy} className="max-sm:h-11"><CircleCheck className="size-3.5" />启用</Button>
                : <Button onClick={() => onDisable(session)} disabled={busy} className="max-sm:h-11"><Ban className="size-3.5" />禁用</Button>}
              <Button variant="danger" onClick={() => onRemove(session)} disabled={busy} className="max-sm:h-11"><Trash2 className="size-3.5" />移除</Button>
            </>
          )}
        </>
      }
    >
      <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2.5 text-fs13">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-stone-500 dark:text-stone-400">{label}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
      {off && primary && (
        <p className="mt-4 flex items-start gap-1.5 text-fs12 leading-relaxed text-amber-700 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          此设备使用其他地址登录。请通过 {displayUrl(primary.url)} 重新配对后，再移除旧登录。
        </p>
      )}
    </Dialog>
  )
}

function isPhone(ua: string) {
  return /iPhone|iPad|Android|Mobile/i.test(ua)
}

export function deviceName(ua: string) {
  const os = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'Mac'
          : /Windows/i.test(ua)
            ? 'Windows'
            : /Linux/i.test(ua)
              ? 'Linux'
              : '未知设备'
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /MicroMessenger/i.test(ua)
      ? '微信'
      : /DingTalk/i.test(ua)
        ? '钉钉'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /CriOS|Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : ''
  return browser ? `${os} · ${browser}` : os
}
