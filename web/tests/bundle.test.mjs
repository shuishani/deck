import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

test('消息首屏不加载次要页面或尚未打开的面板', async (t) => {
  const result = await build({
    root: fileURLToPath(new URL('../', import.meta.url)),
    logLevel: 'silent',
    build: { write: false },
  })
  const chunks = new Map(result.output.filter((item) => item.type === 'chunk').map((item) => [item.fileName, item]))
  const initial = new Set()
  function visit(name) {
    if (initial.has(name)) return
    initial.add(name)
    for (const dependency of chunks.get(name).imports) visit(dependency)
  }
  for (const chunk of chunks.values()) if (chunk.isEntry) visit(chunk.fileName)
  const loaded = [...initial].map((name) => chunks.get(name))
  const bytes = loaded.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.code), 0)
  const gzip = loaded.reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0)
  t.diagnostic(`消息首屏 JS：${bytes} 字节，gzip ${gzip} 字节；共 ${chunks.size} 个代码块`)
  const modules = loaded.flatMap((chunk) => Object.keys(chunk.modules))
  for (const module of [
    '/views/settings/', '/views/Projects.tsx', '/views/ProjectHome.tsx', '/views/Tasks.tsx', '/views/Log.tsx',
    '/components/TaskDetail.tsx', '/components/TaskAssist.tsx', '/components/TaskDialog.tsx',
    '/components/AskAiDrawer.tsx', '/components/CommandPalette.tsx',
  ]) {
    assert.equal(modules.some((path) => path.includes(module)), false, `${module} 不应进入首屏静态依赖`)
  }
  assert.ok(bytes < 380_000, `首屏 JS 超出体积预算：${bytes}`)
  assert.ok(gzip < 115_000, `首屏 gzip 超出体积预算：${gzip}`)
})
