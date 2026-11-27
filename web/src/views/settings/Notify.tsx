import clsx from 'clsx'
import { Send } from 'lucide-react'
import { useState } from 'react'
import { api, type NotifyInput, type NotifyRule, type NotifySettings } from '../../api'
import { ErrorBar, InlineError } from '../../components/Feedback'
import { SaveBar, Section, SettingRow } from '../../components/SettingsLayout'
import { Pill } from '../../components/Tags'
import { useToast } from '../../components/Toast'
import { Button, Select, Switch, inputClass } from '../../components/ui'
import { useData, useDraft, useLoad, useSubmit } from '../../state'

const WAITS = [null, 0, 5, 15, 30, 60, 120, 240]
const DAYS = ['一', '二', '三', '四', '五', '六', '日']
const timeInput = clsx(inputClass, '!h-8 !w-28 !py-0 tabular-nums max-md:!h-10')

function waitLabel(minutes: number | null) {
  return minutes === null ? '不推送' : minutes === 0 ? '立即推送' : minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`
}

/** 设置 → 提醒：推送等待时间、工作时间和推送目标。 */
export function NotifySection() {
  const { versions } = useData()
  const loaded = useLoad(() => api.notify(), [versions.config])
  const settings = loaded.data?.settings
  if (loaded.error && !settings) return <ErrorBar message={loaded.error} onRetry={loaded.reload} />
  if (!settings) return <div className="h-40 animate-pulse rounded-xl bg-stone-200/70 dark:bg-stone-800" />
  return <NotifyForm settings={settings} onSaved={loaded.setData} />
}

function NotifyForm({ settings, onSaved }: { settings: NotifySettings; onSaved: (data: { settings: NotifySettings }) => void }) {
  const toast = useToast()
  const { changes, draft, set, changed, reset } = useDraft<NotifySettings, Partial<NotifyInput>>(settings)
  const { busy, error, setError, run } = useSubmit()
  const setWait = (rule: Partial<NotifyRule>) => set({ wait: { ...draft.wait, ...rule } })
  const quiet = draft.quiet_start !== null || draft.quiet_end !== null
  const problem = draft.work_start >= draft.work_end
    ? '下班时间须晚于上班时间'
    : !draft.work_days.length
      ? '至少选一个工作日'
      : quiet && (!draft.quiet_start || !draft.quiet_end)
        ? '请填写免打扰的开始和结束时间'
        : null

  const save = () => run(async () => {
    onSaved(await api.updateNotify(changes))
    reset()
    toast('本页提醒设置已保存')
  })

  return (
    <>
      <fieldset disabled={busy} className="min-w-0 space-y-8" aria-label="提醒设置">
        <Section title="提醒" description="需回复的消息未读未回，按以下等待时间推送。">
          <SettingRow label="推送等待" hint="按各会话的需回复范围计算；在平台上读过、回复过或标为已处理的不推送。超过等待时间仍未处理的标为超时，「不推送」和「立即推送」不标超时。">
              <div className="grid grid-cols-2 gap-2 sm:w-80">
                {(['work', 'off'] as const).map((when) => {
                  const value = draft.wait[when]
                  const waits = WAITS.includes(value) ? WAITS : [...WAITS, value].sort((a, b) => (a ?? -1) - (b ?? -1))
                  return (
                    <label key={when} className="space-y-1">
                      <span className="block text-fs12 text-stone-400">{when === 'work' ? '上班时' : '下班后'}</span>
                      <Select
                        field
                        value={String(value)}
                        options={waits.map((w) => ({ id: String(w), label: waitLabel(w) }))}
                        onChange={(id) => setWait({ [when]: id === 'null' ? null : Number(id) })}
                        label={when === 'work' ? '上班时间推送等待' : '下班后推送等待'}
                        className="!h-8 w-full !text-fs13"
                      />
                    </label>
                  )
                })}
              </div>
          </SettingRow>
          <SettingRow label="工作时间" hint="按运行 deck 的电脑所在时区区分上班和下班。">
            <div className="flex flex-col gap-2 sm:items-end">
              <div className="flex gap-1" role="group" aria-label="工作日">
                {DAYS.map((name, i) => {
                  const day = i + 1
                  const on = draft.work_days.includes(day)
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set({ work_days: on ? draft.work_days.filter((d) => d !== day) : [...draft.work_days, day].sort() })}
                      className={clsx(
                        'size-8 rounded-lg text-fs12 font-medium transition-colors',
                        on ? 'bg-accent-600 text-white' : 'bg-stone-100 text-stone-500 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700',
                      )}
                    >
                      {name}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-2 text-fs13 text-stone-500">
                <input type="time" value={draft.work_start} onChange={(e) => set({ work_start: e.target.value })} aria-label="上班时间" className={timeInput} />
                至
                <input type="time" value={draft.work_end} onChange={(e) => set({ work_end: e.target.value })} aria-label="下班时间" className={timeInput} />
              </div>
            </div>
          </SettingRow>
          <SettingRow label="免打扰" hint="这段时间不推送提醒，结束后仍未处理的照常推送；不影响需回复。可跨午夜。">
            <div className="flex flex-wrap items-center gap-2 text-fs13 text-stone-500 sm:justify-end">
              {quiet && (
                <>
                  <input type="time" value={draft.quiet_start ?? ''} onChange={(e) => set({ quiet_start: e.target.value || null })} aria-label="免打扰开始" className={timeInput} />
                  至
                  <input type="time" value={draft.quiet_end ?? ''} onChange={(e) => set({ quiet_end: e.target.value || null })} aria-label="免打扰结束" className={timeInput} />
                </>
              )}
              <Switch
                checked={quiet}
                onChange={(on) => set(on ? { quiet_start: '22:00', quiet_end: '08:00' } : { quiet_start: null, quiet_end: null })}
                label={<span className="sr-only">免打扰</span>}
              />
            </div>
          </SettingRow>
        </Section>
        <Section title="推送" description="需回复超时、管家建了任务、agent 跑完都会推送到已配置的目标。">
          <SettingRow label="自动推送" hint="关闭后不再推送需回复提醒和管家、agent 的通知；发送测试不受影响。" className="!flex-row items-center">
            <Switch checked={draft.enabled} onChange={(enabled) => set({ enabled })} label={<span className="sr-only">自动推送</span>} />
          </SettingRow>
          <PushTargets settings={settings} onSaved={onSaved} />
        </Section>
      </fieldset>
      {changed && (
        <SaveBar
          floating
          busy={busy}
          disabled={!!problem}
          error={problem ?? error}
          message="本页有未保存的修改"
          saveLabel="保存本页修改"
          onCancel={() => (reset(), setError(null))}
          onSave={() => void save()}
        />
      )}
    </>
  )
}

function PushTargets({ settings, onSaved }: { settings: NotifySettings; onSaved: (data: { settings: NotifySettings }) => void }) {
  const toast = useToast()
  const [editing, setEditing] = useState<'robot' | 'hook' | null>(null)
  const { busy: testing, run } = useSubmit((message) => toast(message, 'error'))
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
  const saved = (message: string) => (data: { settings: NotifySettings }) => (onSaved(data), setEditing(null), toast(message))
  const toggle = (target: 'robot' | 'hook') => setEditing(editing === target ? null : target)

  function test() {
    return run(async () => {
      await api.testNotify()
      toast('测试消息已发送到所有推送目标')
    })
  }

  return (
    <>
      <SettingRow
        label="钉钉机器人"
        badge={<Pill dot tone={settings.webhook ? 'green' : 'stone'}>{settings.webhook ? '已配置' : '未配置'}</Pill>}
        hint={
          <>
            {settings.webhook
              ? `「deck管家」机器人，Webhook${settings.signed ? ' 和加签密钥' : ''}保存在本机钥匙串中${settings.signed ? '' : '，尚未配置加签密钥'}。`
              : '添加钉钉自定义机器人，安全设置选「加签」。'}
          </>
        }
      >
        {local && (
          <Button size="sm" variant="ghost" onClick={() => toggle('robot')} aria-expanded={editing === 'robot'}>
            {editing === 'robot' ? '收起' : settings.webhook ? '更换' : '配置'}
          </Button>
        )}
      </SettingRow>
      {editing === 'robot' && <WebhookForm onDone={saved('钉钉机器人已保存')} />}
      <SettingRow
        label="通用 Webhook"
        badge={<Pill dot tone={settings.hook ? 'green' : 'stone'}>{settings.hook ? '已配置' : '未配置'}</Pill>}
        hint="同一份通知按 JSON（kind、title、text）POST 到这个地址，Bot 或其他服务都能接收。地址保存在本机钥匙串中。"
      >
        {local && (
          <Button size="sm" variant="ghost" onClick={() => toggle('hook')} aria-expanded={editing === 'hook'}>
            {editing === 'hook' ? '收起' : settings.hook ? '更换' : '配置'}
          </Button>
        )}
      </SettingRow>
      {editing === 'hook' && <HookForm configured={settings.hook} onDone={saved} />}
      {!local && (
        <SettingRow
          label="修改推送目标"
          hint={
            <>
              需在运行 deck 的电脑上打开{' '}
              <a href={`${settings.local_url}#/settings/reminders`} className="font-mono text-accent-600 hover:underline">
                {settings.local_url.replace(/\/$/, '')}
              </a>
              {' '}修改。
            </>
          }
        />
      )}
      {(settings.webhook || settings.hook) && (
        <SettingRow label="发送测试" hint="向所有已配置的目标实际发一条测试消息，不受自动推送开关影响。" className="!flex-row items-center">
          <Button size="sm" onClick={() => void test()} disabled={testing}>
            <Send className="size-3.5" />
            {testing ? '发送中…' : '发送测试'}
          </Button>
        </SettingRow>
      )}
    </>
  )
}

function HookForm({ configured, onDone }: {
  configured: boolean
  onDone: (message: string) => (data: { settings: NotifySettings }) => void
}) {
  const [url, setUrl] = useState('')
  const { busy, error, run } = useSubmit()
  const save = (value: string) => run(async () => onDone(value ? '通用 Webhook 已保存' : '通用 Webhook 已移除')(await api.setHook(value)))
  return (
    <div className="space-y-2 bg-stone-50 px-4 py-3 dark:bg-stone-800/40">
      <input value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} placeholder="https://…" autoComplete="off" spellCheck={false} aria-label="通用 Webhook 地址" className={inputClass} />
      <InlineError message={error} />
      <div className="flex justify-end gap-2">
        {configured && (
          <Button size="sm" variant="ghost" onClick={() => void save('')} disabled={busy}>
            移除
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={() => void save(url.trim())} disabled={busy || !url.trim()}>
          {busy ? '保存中…' : '保存 Webhook'}
        </Button>
      </div>
    </div>
  )
}

function WebhookForm({ onDone }: { onDone: (data: { settings: NotifySettings }) => void }) {
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const { busy, error, run } = useSubmit()
  const save = () => run(async () => onDone(await api.setWebhook(url, secret)))
  return (
    <div className="space-y-2 bg-stone-50 px-4 py-3 dark:bg-stone-800/40">
      <p className="text-fs12 text-stone-500">机器人配置单独保存，立即生效；地址和密钥保存在本机钥匙串中。</p>
      <input value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} placeholder="https://oapi.dingtalk.com/robot/send?access_token=…" autoComplete="off" spellCheck={false} aria-label="Webhook" className={inputClass} />
      <input value={secret} onChange={(e) => setSecret(e.target.value)} disabled={busy} type="password" placeholder="加签密钥 SEC…" autoComplete="off" spellCheck={false} aria-label="加签密钥" className={inputClass} />
      <InlineError message={error} />
      <div className="flex justify-end">
        <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy || !url.trim()}>
          {busy ? '保存中…' : '保存机器人'}
        </Button>
      </div>
    </div>
  )
}
