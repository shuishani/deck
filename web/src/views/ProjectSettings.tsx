import { useState } from 'react'
import { api, type Project } from '../api'
import { InlineError } from '../components/Feedback'
import { SaveBar, Section } from '../components/SettingsLayout'
import { useToast } from '../components/Toast'
import { Button, ConfirmDialog, Field, inputClass } from '../components/ui'
import { navigate } from '../router'
import { useActions, useDraft, useSubmit } from '../state'

type Fields = Pick<Project, 'name' | 'repo' | 'background' | 'agent_commands'>

export function ProjectForm({ project }: { project: Project }) {
  const { bump } = useActions()
  const toast = useToast()
  const { changes, draft, set, changed, reset } = useDraft<Fields>(project)
  const { busy, error, setError, run } = useSubmit()
  const [removing, setRemoving] = useState(false)
  const problem = !draft.name.trim() ? '请填写项目名称' : null

  const save = () => !problem && run(async () => {
    const body = { ...changes }
    if ('name' in body) body.name = body.name!.trim()
    if ('repo' in body) body.repo = body.repo?.trim() || null
    await api.updateProject(project.key, body)
    reset()
    bump()
    toast('已保存')
  })

  async function remove() {
    const done = await run(async () => {
      await api.removeProject(project.key)
      bump()
      toast(`已删除项目「${project.name}」`)
      navigate({ name: 'projects' })
    })
    if (!done) setRemoving(false)
  }

  return (
    <div className="max-w-3xl space-y-6">
      <fieldset disabled={busy} className="min-w-0 space-y-6">
        <Section title="基本信息">
          <div className="flex items-center justify-between gap-4 px-4 py-3 text-fs13">
            <span className="text-stone-500 dark:text-stone-400">简称</span>
            <span className="font-mono text-stone-700 dark:text-stone-200">{project.key}</span>
          </div>
          <div className="space-y-4 px-4 py-4">
            <Field label="项目名称"><input value={draft.name} onChange={(e) => set({ name: e.target.value })} className={inputClass} /></Field>
            <Field label="代码仓库" hint="本机路径，用于创建独立 worktree。">
              <input value={draft.repo ?? ''} onChange={(e) => set({ repo: e.target.value })} placeholder="/Users/you/project/repo" className={`${inputClass} font-mono`} />
            </Field>
            <Field label="agent 预授权命令" hint="每行一条命令前缀，匹配时自动执行。">
              <textarea
                rows={3}
                value={draft.agent_commands}
                onChange={(e) => set({ agent_commands: e.target.value })}
                placeholder={'uv run pytest\npnpm run typecheck'}
                className={`${inputClass} font-mono`}
              />
            </Field>
          </div>
        </Section>
        <Section title="项目背景" description="供 AI 问答与起草参考，请勿填写密钥。">
          <div className="px-4 py-4">
            <textarea
              aria-label="项目背景"
              rows={7}
              maxLength={8000}
              value={draft.background}
              onChange={(e) => set({ background: e.target.value })}
              placeholder="项目用途、业务术语与规则（最多 8000 字）"
              className={inputClass}
            />
          </div>
        </Section>
      </fieldset>
      <div className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-white px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-stone-800 dark:bg-stone-900">
        <p className="text-fs13 text-stone-500 dark:text-stone-400">删除后仅解除关联，不删除消息与任务。</p>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => setRemoving(true)}
          className="shrink-0 !border-red-200 !text-red-600 hover:!bg-red-50 dark:!border-red-500/30 dark:!text-red-400 dark:hover:!bg-red-500/10"
        >
          删除项目
        </Button>
      </div>
      {changed ? (
        <SaveBar floating busy={busy} disabled={!!problem} error={problem ?? error} onCancel={() => (reset(), setError(null))} onSave={() => void save()} />
      ) : <InlineError message={error} />}
      <ConfirmDialog open={removing} title={`删除项目「${project.name}」？`} confirmLabel="删除" busy={busy} onClose={() => { if (!busy) setRemoving(false) }} onConfirm={remove}>
        将自动解除所有会话关联，相关任务转为无所属项目，消息与任务数据均会保留。
      </ConfirmDialog>
    </div>
  )
}
