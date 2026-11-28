import { useState } from 'react'
import { api, type Project } from '../api'
import { InlineError } from '../components/Feedback'
import { ProjectLinkDialog } from '../components/ProjectLinkDialog'
import { ProjectPage } from '../components/ProjectPage'
import { SaveBar, Section, SettingRow } from '../components/SettingsLayout'
import { useToast } from '../components/Toast'
import { Button, ConfirmDialog, Field, inputClass } from '../components/ui'
import { navigate } from '../router'
import { useActions, useDraft, useSubmit } from '../state'

export function ProjectSettings({ projectKey }: { projectKey: string }) {
  return <ProjectPage projectKey={projectKey} settings>{(project) => <ProjectForm project={project} />}</ProjectPage>
}

type Fields = Pick<Project, 'name' | 'repo' | 'background' | 'agent_commands'>

function ProjectForm({ project }: { project: Project }) {
  const { bump } = useActions()
  const toast = useToast()
  const { changes, draft, set, changed, reset } = useDraft<Fields>(project)
  const { busy, error, setError, run } = useSubmit()
  const [removing, setRemoving] = useState(false)
  const [linking, setLinking] = useState(false)
  const problem = !draft.name.trim() ? '请填写项目名称' : null
  const link = 'inline-flex min-h-11 items-center text-fs13 text-accent-600 hover:underline sm:min-h-8'

  const save = () => !problem && run(async () => {
    const body = { ...changes }
    if ('name' in body) body.name = body.name!.trim()
    if ('repo' in body) body.repo = body.repo?.trim() || null
    await api.updateProject(project.key, body)
    reset()
    bump()
    toast('项目设置已保存')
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
    <div className="max-w-4xl space-y-8">
      <fieldset disabled={busy} className="min-w-0 space-y-8">
        <Section title="基本信息">
          <SettingRow label="简称" hint="创建后不可修改。"><span className="font-mono text-fs13 text-stone-500">{project.key}</span></SettingRow>
          <div className="space-y-4 px-4 py-4">
            <Field label="项目名称"><input value={draft.name} onChange={(e) => set({ name: e.target.value })} className={inputClass} /></Field>
            <Field label="代码仓库" hint="本机路径。交给 agent 时会在这个仓库里建独立 worktree。">
              <input value={draft.repo ?? ''} onChange={(e) => set({ repo: e.target.value })} placeholder="/Users/you/project/repo" className={`${inputClass} font-mono`} />
            </Field>
            <Field label="agent 预授权命令" hint="每行一条命令前缀（如测试、类型检查）；agent 运行这些命令无需弹窗确认，留空则每次运行非 git 命令都会向你请示。">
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
        <Section title="项目背景" description="AI 在关联了本项目的会话里问答、起草时参考。请勿填写密钥。">
          <div className="px-4 py-4">
            <Field label="业务背景" hint="项目用途、业务术语和判断规则，最多 8000 字。">
              <textarea rows={7} maxLength={8000} value={draft.background} onChange={(e) => set({ background: e.target.value })} className={inputClass} />
            </Field>
          </div>
        </Section>
      </fieldset>
      <Section title="关联会话">
        <SettingRow label="会话" hint="选择与本项目关联的会话。"><button onClick={() => setLinking(true)} className={link}>关联会话</button></SettingRow>
      </Section>
      <Section title="删除项目">
        <SettingRow label="删除项目" hint="仅可删除无关联会话、无任务的项目。">
          <Button variant="ghost" disabled={busy} onClick={() => setRemoving(true)} className="text-red-600 dark:text-red-400">删除项目</Button>
        </SettingRow>
      </Section>
      {changed ? (
        <SaveBar floating busy={busy} disabled={!!problem} error={problem ?? error} onCancel={() => (reset(), setError(null))} onSave={() => void save()} />
      ) : <InlineError message={error} />}
      {linking && <ProjectLinkDialog project={project.key} name={project.name} onClose={() => setLinking(false)} />}
      <ConfirmDialog open={removing} title={`删除项目「${project.name}」？`} confirmLabel="删除" busy={busy} onClose={() => { if (!busy) setRemoving(false) }} onConfirm={remove}>
        请先取消会话关联，并调整任务的所属项目。删除不影响消息与任务数据。
      </ConfirmDialog>
    </div>
  )
}
