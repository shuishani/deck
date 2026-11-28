import clsx from 'clsx'
import { Copy } from 'lucide-react'
import { api, type AiSettings, type AiSettingsInput } from '../../api'
import { ErrorBar } from '../../components/Feedback'
import { SaveBar, Section, SettingRow, numberInput } from '../../components/SettingsLayout'
import { Pill } from '../../components/Tags'
import { useCopy } from '../../components/Copy'
import { useToast } from '../../components/Toast'
import { Switch, inputClass } from '../../components/ui'
import { aiMarks, isSource } from '../../platforms'
import { href } from '../../router'
import { useActions, useData, useDraft, useLoad, useSubmit } from '../../state'

const number = new Intl.NumberFormat('zh-CN')
const APPROVE = "deck ai configure '{}' --approve-endpoint"
const keychainCommand = (item: string) => `security add-generic-password -U -s ${item} -a deck -w`
const textInput = clsx(inputClass, 'sm:w-80')

type Status = { tone: 'green' | 'amber' | 'stone'; label: string; problem?: string; command?: string }

/** 只按已保存的配置判断；不代表接口已通过连通性验证。 */
function statusOf(s: AiSettings): Status {
  if (!s.base_url || !s.model) return { tone: 'stone', label: '待配置' }
  if (!s.endpoint_approved) {
    return { tone: 'amber', label: '待批准', problem: '非本机接口须在运行 deck 的电脑上批准。', command: APPROVE }
  }
  if (!s.configured) {
    return {
      tone: 'amber',
      label: '缺少密钥',
      problem: `钥匙串条目「${s.api_key_keychain}」中未找到密钥，请在运行 deck 的电脑上添加。`,
      command: keychainCommand(s.api_key_keychain),
    }
  }
  return s.enabled ? { tone: 'green', label: '已配置' } : { tone: 'stone', label: '已关闭' }
}

/** 设置 → AI。 */
export function AiSettingsPage() {
  const { versions } = useData()
  const { bump } = useActions()
  const loaded = useLoad(() => api.aiSettings(), [versions.config])
  const settings = loaded.data?.settings
  if (loaded.error && !settings) return <ErrorBar message={loaded.error} onRetry={loaded.reload} />
  if (!settings) return <div className="h-40 animate-pulse rounded-xl bg-stone-200/70 dark:bg-stone-800" />
  return <div className="space-y-8"><AiForm settings={settings} onSaved={(data) => { loaded.setData(data); bump() }} /></div>
}

function AiForm({ settings, onSaved }: { settings: AiSettings; onSaved: (data: { settings: AiSettings }) => void }) {
  const toast = useToast()
  const copy = useCopy()
  const { changes, draft, set, changed, reset } = useDraft<AiSettings, Partial<AiSettingsInput>>(settings)
  const { busy, error, setError, run } = useSubmit()
  const status = statusOf(settings)
  const problem = !Number.isInteger(draft.max_output_tokens) || draft.max_output_tokens < 128 || draft.max_output_tokens > 32768
    ? '单次输出上限须为 128～32768 的整数'
    : null

  const save = () => run(async () => {
    onSaved(await api.updateAiSettings(changes))
    reset()
    toast('AI 设置已保存')
  })

  return (
    <>
      <fieldset disabled={busy} className="min-w-0 space-y-8" aria-label="AI 设置">
        <Section
          title="AI 模型"
          description="管家和起草共用模型；仅「AI 回复」档会话支持超时自动代答或追问。"
          action={<Pill dot tone={status.tone}>{status.label}</Pill>}
        >
          <SettingRow label="启用 AI" className="!flex-row items-center">
            <Switch checked={draft.enabled} onChange={(enabled) => set({ enabled })} label={<span className="sr-only">启用 AI</span>} />
          </SettingRow>
          {status.problem && (
            <div role="alert" className="bg-amber-50/60 px-4 py-3 dark:bg-amber-500/5">
              <p className="text-fs12 text-amber-800 dark:text-amber-200">{status.problem}</p>
              <div className="mt-2 flex items-center gap-2 rounded-md border border-amber-200/70 bg-white px-2.5 py-1.5 dark:border-amber-500/20 dark:bg-stone-950">
                <code className="min-w-0 flex-1 break-all font-mono text-fs12 text-stone-700 dark:text-stone-200">{status.command}</code>
                <button
                  type="button"
                  disabled={changed}
                  onClick={() => void copy(status.command!, '命令已复制')}
                  className="flex size-11 shrink-0 items-center justify-center rounded text-stone-500 hover:bg-stone-100 disabled:opacity-50 dark:hover:bg-stone-800"
                  aria-label="复制配置命令"
                >
                  <Copy className="size-4" />
                </button>
              </div>
              {changed && <p className="mt-2 text-fs12 text-amber-800 dark:text-amber-200">请先保存修改，再执行配置命令。</p>}
            </div>
          )}
          <SettingRow label="接口地址" hint="OpenAI 兼容接口，以 /v1 结尾。所选消息和任务内容会发送至此接口。">
            <input value={draft.base_url} onChange={(e) => set({ base_url: e.target.value })} placeholder="https://api.example.com/v1" aria-label="接口地址" inputMode="url" autoComplete="off" spellCheck={false} className={textInput} />
          </SettingRow>
          <SettingRow label="模型名称">
            <input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="gpt-5.5" aria-label="模型名称" autoComplete="off" spellCheck={false} className={textInput} />
          </SettingRow>
          <SettingRow label="钥匙串条目" hint="仅填写条目名，不填写密钥。无需密钥的本机服务可留空。">
            <input value={draft.api_key_keychain} onChange={(e) => set({ api_key_keychain: e.target.value })} placeholder="deck-ai" aria-label="钥匙串条目" autoComplete="off" spellCheck={false} className={textInput} />
          </SettingRow>
          <SettingRow label="单次输出上限" hint="包含推理消耗的 token；上限过低可能导致回答截断。">
            <label className="flex items-center gap-2 text-fs13 text-stone-500">
              <input
                type="number"
                inputMode="numeric"
                min="128"
                max="32768"
                step="1024"
                value={draft.max_output_tokens}
                onChange={(e) => set({ max_output_tokens: Number(e.target.value) })}
                aria-label="单次输出上限"
                className={clsx(numberInput, '!w-24')}
              />
              token
            </label>
          </SettingRow>
        </Section>
        <Section
          title="管家"
          description="控制后台自动研判、派发 agent 与管家偏好；修改后即时生效。"
        >
          <SettingRow
            label="后台自动研判"
            hint="AI 可读会话超过提醒等待时间后，自动判断代答、追问或建任务。"
            className="!flex-row items-center"
          >
            <Switch
              checked={draft.butler_auto_triage}
              onChange={(butler_auto_triage) => set({ butler_auto_triage })}
              label={<span className="sr-only">后台自动研判</span>}
            />
          </SettingRow>
          <SettingRow
            label="自动派发 agent"
            hint="管家新建或跟进需改代码的任务时，自动交给 agent 在独立分支处理。"
            className="!flex-row items-center"
          >
            <Switch
              checked={draft.butler_auto_agent}
              onChange={(butler_auto_agent) => set({ butler_auto_agent })}
              label={<span className="sr-only">自动派发 agent</span>}
            />
          </SettingRow>
          <SettingRow
            label="管家偏好说明"
            hint="补充回复风格、建任务标准或常用约定；对话与后台研判共用，不可放宽确认与安全规则。"
            stacked
          >
            <textarea
              value={draft.butler_prompt}
              onChange={(e) => set({ butler_prompt: e.target.value })}
              rows={3}
              maxLength={4000}
              aria-label="管家偏好说明"
              placeholder="例如：回复尽量简短直接；线上报错优先建为高优先级任务"
              className={clsx(inputClass, 'resize-y leading-[1.6]')}
            />
          </SettingRow>
        </Section>
      </fieldset>
      <Usage settings={settings} />
      {changed && (
        <SaveBar floating busy={busy} disabled={!!problem} error={problem ?? error} message="本页有未保存的修改" saveLabel="保存本页修改" onCancel={() => (reset(), setError(null))} onSave={() => void save()} />
      )}
    </>
  )
}

/** 会话档位只在会话设置里改；这里只汇总，避免两处修改同一项。 */
function Usage({ settings }: { settings: AiSettings }) {
  const { config, conversations } = useData()
  const analyzed = conversations.filter((c) => c.mode === 'ai' || c.mode === 'draft').length
  const drafting = conversations.filter((c) => c.mode === 'draft').length
  const ready = settings.enabled && settings.configured
  const unmarked = config?.sources.some((source) => !config.marks_ai.includes(source))
  const prefix = unmarked ? `；不支持标注的平台添加${config?.ai_prefix ? `「${config.ai_prefix}」` : '文字前缀'}，可通过 deck config set 修改` : ''
  return (
    <Section title="使用情况" description="按本地记录统计，不设上限，每月 1 日重置。">
      <SettingRow label="本月用量" className="!flex-row items-center">
        <span className="text-right text-fs13 text-stone-600 tabular-nums dark:text-stone-300">
          {number.format(settings.usage.total_tokens)} token · {number.format(settings.usage.requests)} 次
        </span>
      </SettingRow>
      <SettingRow
        label={`AI 可读 ${analyzed} 个会话${drafting ? `，其中 AI 回复 ${drafting} 个` : ''}`}
        hint={ready ? '「AI 可读」与「AI 回复」供管家读取；「AI 回复」支持超时自动代答。' : '全局 AI 未启用，会话的 AI 档位暂不生效。'}
        className="!flex-row items-start"
      >
        <a href={href({ name: 'settings', tab: 'connections' })} className="inline-flex min-h-8 shrink-0 items-center text-fs13 text-accent-600 hover:underline">
          调整会话
        </a>
      </SettingRow>
      <SettingRow label="发送标识" hint={`${aiMarks(config?.marks_ai.filter(isSource))}${prefix}；deck 中显示「AI 发送」。`} />
    </Section>
  )
}
