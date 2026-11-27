import assert from 'node:assert/strict'
import test from 'node:test'
import { api, newRequestId } from '../src/api.ts'

test('局域网 HTTP 入口不依赖仅限安全上下文的 randomUUID', (t) => {
  t.mock.method(globalThis.crypto, 'randomUUID', () => { throw new Error('HTTP 入口不可用') })
  const first = newRequestId()
  const second = newRequestId()
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(first, second)
})

test('连接探测有超时，不会因挂起请求永远停止重连', async (t) => {
  const original = globalThis.fetch
  let observed
  let fail
  globalThis.fetch = (_url, options) => {
    observed = options.signal
    return new Promise((_resolve, reject) => {
      fail = reject
      options.signal?.addEventListener('abort', () => reject(new Error('中断')), { once: true })
    })
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const pending = api.version().catch((e) => e)
    assert.ok(observed instanceof AbortSignal)
    t.mock.timers.tick(8000)
    const result = await pending
    assert.ok(result instanceof Error)
    assert.equal(result.status, 0)
  } finally {
    fail?.(new Error('结束测试'))
    globalThis.fetch = original
  }
})

test('网络恢复不会自动重放发送请求', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('网络中断') }
  try {
    await assert.rejects(() => api.send('local-operation'), /连接暂时中断/)
    assert.equal(calls, 1)
    await assert.rejects(() => api.discussAssistant({ question: 'q', request_id: 'r', after: null }), /连接暂时中断/)
    assert.equal(calls, 2)
  } finally {
    globalThis.fetch = original
  }
})

function stubFetch(t, payload = {}) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify(payload), { status: 200 })
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

test('上传以原始二进制发送，带 X-Deck，文件名与群编码进查询', async (t) => {
  const calls = stubFetch(t, { attachment: { id: 'a1', name: 'a b.png', size: 3, mime: 'image/png', kind: 'image' } })
  const file = new File([new Uint8Array([1, 2, 3])], 'a b.png', { type: 'image/png' })
  const result = await api.upload(7, file)
  assert.equal(result.attachment.id, 'a1')
  assert.equal(calls[0].url, 'api/uploads?conversation=7&name=a+b.png')
  assert.equal(calls[0].options.body, file)
  assert.equal(calls[0].options.headers['X-Deck'], '1')
  assert.equal(calls[0].options.headers['Content-Type'], 'image/png')
})

test('搜索带游标与范围，空参数不进查询', async (t) => {
  const calls = stubFetch(t, { hits: [], next_cursor: null })
  await api.search({ q: '登录 失败', project: 'mx', cursor: 'c1' })
  assert.equal(calls[0].url, 'api/search?q=%E7%99%BB%E5%BD%95+%E5%A4%B1%E8%B4%A5&project=mx&cursor=c1&limit=30')
})

test('时间线支持 around 定位', async (t) => {
  const calls = stubFetch(t, { messages: [], has_more: false })
  await api.timeline({ conversation: 2, around: 99 })
  assert.match(calls[0].url, /around=99/)
})

test('AI 设置只提交开关和钥匙串引用，不含明文密钥或启用时间', async (t) => {
  const calls = stubFetch(t, { settings: {} })
  await api.updateAiSettings({ enabled: true, api_key_keychain: 'deck-ai' })
  assert.deepEqual(JSON.parse(calls[0].options.body), { enabled: true, api_key_keychain: 'deck-ai' })
})

test('助理只有一个对话：读取不带范围，确认操作提交轮次、序号和是否执行', async (t) => {
  const calls = stubFetch(t, { turns: [] })
  await api.assistant()
  await api.discussAssistant({ question: 'q', request_id: 'r', after: 3 })
  await api.actAssistant(3, 1, false)
  assert.deepEqual(calls.map((call) => [call.options.method, call.url]), [
    ['GET', 'api/assistant'], ['POST', 'api/assistant'], ['POST', 'api/assistant/actions']])
  assert.deepEqual(JSON.parse(calls[1].options.body), { question: 'q', request_id: 'r', after: 3 })
  assert.deepEqual(JSON.parse(calls[2].options.body), { turn: 3, index: 1, confirm: false })
})

test('项目背景只提交本次修改，会话设置一次提交档位、需回复范围和项目增减', async (t) => {
  const calls = stubFetch(t, { conversations: [{ id: 7, mode: 'draft' }] })
  await api.updateProject('客户 A', { background: '内部审批系统' })
  assert.equal(calls[0].url, 'api/projects/%E5%AE%A2%E6%88%B7%20A')
  assert.deepEqual(JSON.parse(calls[0].options.body), { background: '内部审批系统' })
  const body = { mode: 'draft', rules: { scope: 'mentions', keywords: [] }, link: ['mx'], unlink: ['ops'] }
  const result = await api.updateConversations([7], body)
  assert.equal(calls[1].url, 'api/conversations/settings')
  assert.equal(calls[1].options.method, 'POST')
  assert.deepEqual(JSON.parse(calls[1].options.body), { ids: [7], ...body })
  assert.equal(result.conversations[0].mode, 'draft')
})

test('AI 起草与预览携带附件 ID，确认发送仍只带 operation_id', async (t) => {
  const calls = stubFetch(t, {})
  await api.preview({ conversation: 1, text: 'x', ai: false, attachments: ['a1'] })
  assert.deepEqual(JSON.parse(calls[0].options.body).attachments, ['a1'])
  await api.send('op')
  assert.deepEqual(JSON.parse(calls[1].options.body), { operation_id: 'op', confirm: true })
})

test('项目侧整体替换关联会话，会话可一次移除多个', async (t) => {
  const calls = stubFetch(t, {})
  await api.setProjectConversations('my/project', [3, 4])
  await api.removeConversations([1, 2])
  assert.deepEqual(calls.map((c) => [c.url, c.options.method, JSON.parse(c.options.body)]), [
    ['api/projects/my%2Fproject/conversations', 'POST', { conversation_ids: [3, 4] }],
    ['api/conversations/remove', 'POST', { ids: [1, 2] }],
  ])
})
