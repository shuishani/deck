import { useState } from 'react'
import { api, type Conversation, type ConversationInput, type ConversationMode, type ReplyScope } from '../api'
import { REPLY_SCOPES } from '../conversationModes'
import { useActions, useData, useSubmit } from '../state'
import { ConversationModeNote, ConversationModePicker, useAiReady } from './ConversationMode'
import { InlineError } from './Feedback'
import { useToast } from './Toast'
import { Button, ConfirmDialog, Dialog, Field, inputClass } from './ui'

type Linked = 'all' | 'some' | 'none'

const sectionClass = 'space-y-2 border-t border-stone-200 pt-4 dark:border-stone-800'
/** 所选会话都相同时取这个值，不同时为 null（表示不改）。 */
const same = <T,>(values: T[]) => (values.every((v) => v === values[0]) ? values[0] : null)

/**
 * 一个或多个会话的设置：档位、需回复范围、关联项目一次保存，只提交改动过的项；移除在底栏。
 * 所选会话取值不同的项不选中，表示不改。消息页、项目页和设置页都打开这一个弹窗。
 */
export function ConversationSettingsDialog({ conversations, onClose }: { conversations: Conversation[]; onClose: () => void }) {
  const { overview } = useData()
  const { bump } = useActions()
  const toast = useToast()
  const ready = useAiReady()
  const many = conversations.length > 1
  const initialMode = same(conversations.map((c) => c.mode))
  const initialScope = same(conversations.map((c) => c.rules.scope))
  const initialWords = same(conversations.map((c) => c.rules.keywords.join('\n'))) ?? ''
  const initialLinked = (key: string): Linked => {
    const count = conversations.filter((c) => c.projects.includes(key)).length
    return count === 0 ? 'none' : count === conversations.length ? 'all' : 'some'
  }
  const [mode, setMode] = useState<ConversationMode | null>(initialMode)
  const [scope, setScope] = useState<ReplyScope['scope'] | null>(initialScope)
  const [words, setWords] = useState(initialWords)
  const [linked, setLinked] = useState<Record<string, Linked>>({})
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useSubmit()

  const projects = overview ?? []
  const stateOf = (key: string) => linked[key] ?? initialLinked(key)
  const keywords = words.split('\n').map((w) => w.trim()).filter(Boolean)
  const rulesChanged = scope !== null && (scope !== initialScope || (scope === 'keywords' && words !== initialWords))
  const link = projects.filter((p) => stateOf(p.key) === 'all' && initialLinked(p.key) !== 'all').map((p) => p.key)
  const unlink = projects.filter((p) => stateOf(p.key) === 'none' && initialLinked(p.key) !== 'none').map((p) => p.key)
  const changes: ConversationInput = {
    ...(mode !== null && mode !== initialMode && { mode }),
    ...(rulesChanged && { rules: { scope: scope!, keywords: scope === 'keywords' ? keywords : [] } }),
    ...(link.length > 0 && { link }),
    ...(unlink.length > 0 && { unlink }),
  }
  const changed = Object.keys(changes).length > 0
  const problem = scope === 'keywords' && !keywords.length ? '请至少填写一个关键词' : null
  const direct = conversations.every((c) => c.chat === 'direct')
  const ids = conversations.map((c) => c.id)
  const name = many ? ` ${conversations.length} 个会话` : `「${conversations[0].name}」`

  async function submit(action: () => Promise<unknown>, done: string) {
    if (await run(action)) {
      toast(done)
      bump()
      onClose()
    } else setRemoving(false)
  }

  const save = () => submit(() => api.updateConversations(ids, changes), '已保存')
  const remove = () => submit(() => api.removeConversations(ids), `已移除${name}`)

  return (
    <Dialog
      open
      fullScreenMobile
      onClose={busy ? () => {} : onClose}
      title={many ? `设置 ${conversations.length} 个会话` : `会话设置 · ${conversations[0].name}`}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => setRemoving(true)}
            disabled={busy}
            className="mr-auto !text-red-600 hover:!bg-red-50 dark:!text-red-400 dark:hover:!bg-red-500/10"
          >
            移除
          </Button>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !changed || !!problem}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {many && <p className="text-fs12 text-stone-500">所选会话设置不同的项不选中，表示不改；只保存你改动的项。</p>}
        <section className="space-y-2">
          <p className="text-fs13 font-medium">接收与 AI</p>
          <ConversationModePicker value={mode} onChange={setMode} disabled={busy} />
          {mode ? <ConversationModeNote mode={mode} ready={ready} /> : <p className="text-fs12 text-stone-500">档位不同，不改。</p>}
        </section>

        <section className={sectionClass}>
          <p className="text-fs13 font-medium">需回复范围</p>
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-stone-100 p-1 dark:bg-stone-800/70" role="radiogroup" aria-label="需回复范围">
            {REPLY_SCOPES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={scope === item.id}
                disabled={busy}
                onClick={() => setScope(item.id)}
                className={
                  scope === item.id
                    ? 'min-h-11 rounded-md bg-white py-1 text-fs12 font-medium shadow-sm sm:min-h-8 dark:bg-stone-900'
                    : 'min-h-11 rounded-md py-1 text-fs12 text-stone-500 hover:text-stone-700 sm:min-h-8 dark:hover:text-stone-300'
                }
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="text-fs12 text-stone-500">
            {scope === null
              ? '需回复范围不同，不改。'
              : direct && (scope === 'all' || scope === 'mentions')
                ? '私聊消息都计入需回复。'
                : REPLY_SCOPES.find((s) => s.id === scope)?.hint}
          </p>
          {scope === 'keywords' && (
            <Field label="关键词" hint="每行一个，命中任意一个即计入，不区分大小写。">
              <textarea rows={3} value={words} disabled={busy} onChange={(e) => setWords(e.target.value)} className={inputClass} />
            </Field>
          )}
          {problem && <p className="text-fs12 text-amber-700 dark:text-amber-400">{problem}</p>}
        </section>

        <section className={sectionClass}>
          <p className="text-fs13 font-medium">关联项目</p>
          {projects.length === 0 ? (
            <p className="text-fs12 text-stone-500">暂无项目。</p>
          ) : (
            <ul aria-label="关联项目" className="divide-y divide-stone-100 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-700">
              {projects.map((p) => {
                const state = stateOf(p.key)
                return (
                  <li key={p.key}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 sm:min-h-9">
                      <input
                        type="checkbox"
                        checked={state === 'all'}
                        ref={(el) => {
                          if (el) el.indeterminate = state === 'some'
                        }}
                        disabled={busy}
                        aria-label={p.name}
                        onChange={() => setLinked({ ...linked, [p.key]: state === 'all' ? 'none' : 'all' })}
                        className="size-4 shrink-0 accent-accent-600"
                      />
                      <span className="min-w-0 flex-1 truncate text-fs14">{p.name}</span>
                      {state === 'some' && <span className="shrink-0 text-fs12 text-stone-400">部分会话</span>}
                    </label>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="text-fs12 text-stone-500">取消关联不删除消息，也不停止监听；已有任务不变。</p>
        </section>
        <p className="text-fs12 text-stone-500">推送时间与免打扰在「设置 → 提醒」统一设置。</p>
        <InlineError message={error} />
      </div>
      <ConfirmDialog
        open={removing}
        title={`移除${name}？`}
        confirmLabel="移除"
        onConfirm={() => void remove()}
        onClose={() => setRemoving(false)}
        busy={busy}
      >
        移除后删除本地消息，挂在任务上的消息会显示为已清理；之后平台上再有新消息会重新加入。不想再接收，请选「停止监听」。
      </ConfirmDialog>
    </Dialog>
  )
}
