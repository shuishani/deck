import clsx from 'clsx'
import { RefreshCw, ShieldAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api, type AccessAddress } from '../../api'
import { CopyRow } from '../../components/Copy'
import { InlineError, Skeleton } from '../../components/Feedback'
import { Button, Dialog } from '../../components/ui'
import { useSubmit } from '../../state'

/** 添加设备：生成一次性登录码和二维码，过期后可重新生成。 */
export function AddDeviceDialog({
  open,
  onClose,
  address,
}: {
  open: boolean
  onClose: () => void
  address: AccessAddress
}) {
  const [pairing, setPairing] = useState<{ code: string; expires_at: string } | null>(null)
  const { busy, error, run } = useSubmit()
  const generate = useCallback(() => run(async () => setPairing(await api.pair())), [run])

  useEffect(() => {
    if (!open) return
    setPairing(null)
    void generate()
  }, [open, generate])

  return (
    <Dialog
      open={open}
      title="添加设备"
      onClose={onClose}
      width="max-w-md"
      footer={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-4">
        {pairing ? (
          <PairingView pairing={pairing} address={address} onRegenerate={() => void generate()} busy={busy} />
        ) : busy ? (
          <div className="flex justify-center">
            <Skeleton className="size-[216px]" />
          </div>
        ) : null}
        {error && (
          <div className="space-y-3">
            <InlineError message={error} />
            <Button onClick={() => void generate()} disabled={busy}>重试</Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function PairingView({
  pairing,
  address,
  onRegenerate,
  busy,
}: {
  pairing: { code: string; expires_at: string }
  address: AccessAddress
  onRegenerate: () => void
  busy: boolean
}) {
  const link = `${address.url}#/login?code=${pairing.code}`
  const [qr, setQr] = useState<string | null>(null)
  const left = useCountdown(pairing.expires_at)
  const expired = left <= 0

  useEffect(() => {
    let alive = true
    import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(link, { margin: 1, width: 440, errorCorrectionLevel: 'M' }))
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null))
    return () => {
      alive = false
    }
  }, [link])

  return (
    <div className="space-y-3">
      <div className="flex flex-col items-center">
        <div className={clsx('relative rounded-xl border border-stone-200 bg-white p-2 dark:border-stone-700', expired && 'opacity-30')}>
          {qr ? <img src={qr} alt="登录二维码" className="size-[200px]" /> : <Skeleton className="size-[200px]" />}
        </div>
        <p className={clsx('mt-2 text-fs12 tabular-nums', expired ? 'text-red-600' : 'text-stone-500 dark:text-stone-400')}>
          {expired ? '已过期' : `扫码登录 · ${formatLeft(left)} 后过期`}
        </p>
        {expired && (
          <Button size="sm" className="mt-2" onClick={onRegenerate} disabled={busy}>
            <RefreshCw className={clsx('size-3.5', busy && 'animate-spin')} />
            重新生成
          </Button>
        )}
      </div>
      <CopyRow label="登录码" value={pairing.code} big />
      {!address.secure && address.kind !== 'local' && (
        <p className="flex items-start gap-1.5 text-fs12 leading-relaxed text-amber-700 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          同一 Wi-Fi 下为明文传输，请仅在可信网络中使用；外网经 Tailscale 访问时链路加密。
        </p>
      )}
    </div>
  )
}

function useCountdown(expiresAt: string) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000))
}

function formatLeft(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}
