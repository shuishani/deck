import { useState } from 'react'
import { api } from '../api'
import { navigate } from '../router'
import { useActions, useSubmit } from '../state'
import { InlineError } from './Feedback'
import { useToast } from './Toast'
import { Button, Dialog, Field, inputClass } from './ui'

export function ProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { bump } = useActions()
  const toast = useToast()
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [repo, setRepo] = useState('')
  const { busy, error, run } = useSubmit()
  const ready = key.trim() && name.trim()

  const submit = () => ready && run(async () => {
    await api.addProject({ key: key.trim(), name: name.trim(), repo: repo.trim() || undefined })
    toast(`项目「${name.trim()}」已创建`)
    bump()
    onClose()
    navigate({ name: 'project', key: key.trim() })
    setKey('')
    setName('')
    setRepo('')
  })

  return (
    <Dialog
      open={open}
      onClose={() => { if (!busy) onClose() }}
      title="新建项目"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" onClick={submit} disabled={busy || !ready}>{busy ? '创建中…' : '创建'}</Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-[1fr_2fr] gap-3">
          <Field label="简称" hint="用于命令行，例如 mx">
            <input autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="mx" className={inputClass} />
          </Field>
          <Field label="名称">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Management-X" className={inputClass} />
          </Field>
        </div>
        <Field label="代码仓库（可选）">
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="/Users/you/project/repo" className={`${inputClass} font-mono text-fs13`} />
        </Field>
        <InlineError message={error} />
      </div>
    </Dialog>
  )
}
