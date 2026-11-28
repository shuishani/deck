// 用本机 Chrome 把各页面按电脑和手机两种宽度截图，供改 UI 后整体检查。
// 由 scripts/ui-shots.sh 调用：node scripts/shots.mjs <登录链接> <输出目录> [页面名过滤]
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { AI_ACCESS_PAGES, mockAiAccess } from './ai-access-shots.mjs'
import { BUNDLE_PAGES } from './bundle-shots.mjs'
import { ARCHITECTURE_PAGES } from './architecture-shots.mjs'
import { MULTI_PROJECT_PAGES } from './multi-project-shots.mjs'


const ASSISTANT = /\/api\/assistant$/
const ACTIONS = /\/api\/assistant\/actions$/
const PENDING = [
  { type: 'update_conversations', summary: '刘洋：档位 仅监听 → AI 回复', status: 'pending' },
  { type: 'send_message', summary: '发到「测试群」：收到，马上看', status: 'pending' },
]
const assistantTurn = (id, patch = {}) => ({
  id, request_id: `demo-${id}`, question: `演示问题 ${id}`, status: 'done', error: null, created_at: '2026-11-16T10:00:00+08:00',
  new_round: false,
  result: { answer: `演示答复 ${id}`, references: [], usage: { input_tokens: 10, output_tokens: 5 }, context: { messages: 3, tasks: 2, limited: false }, actions: [] },
  ...patch,
})

/** 管家接口全部假响应：第一轮带两个待确认操作，确认或取消只改假记录，绝不调用真实模型或执行操作。 */
async function mockAssistant(page, turns = []) {
  const state = { gets: 0, posts: [], acts: [], turns, activity: [] }
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ json: { ...await response.json(), ai_ready: true } })
  })
  await page.route(ASSISTANT, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') {
      state.gets += 1
      return route.fulfill({ json: { turns: state.turns, activity: state.activity } })
    }
    const body = request.postDataJSON()
    state.posts.push(body)
    await state.hold
    // 新一轮提问后，之前没确认的操作作废。
    state.turns = state.turns.map((turn) => ({ ...turn, result: turn.result && { ...turn.result, actions: turn.result.actions.map((a) => (a.status === 'pending' ? { ...a, status: 'expired' } : a)) } }))
    const turn = assistantTurn(state.turns.length + 1, { request_id: body.request_id, question: body.question })
    if (state.posts.length === 1) turn.result.actions = structuredClone(PENDING)
    state.turns = [...state.turns, turn]
    await route.fulfill({ json: { turns: state.turns, activity: state.activity } })
  })
  await page.route(ACTIONS, async (route) => {
    const body = route.request().postDataJSON()
    state.acts.push(body)
    const action = state.turns.find((turn) => turn.id === body.turn).result.actions[body.index]
    Object.assign(action, body.confirm ? { status: 'done', receipt: { text: '已保存 1 个会话的设置' } } : { status: 'cancelled' })
    await route.fulfill({ json: { turns: state.turns, activity: state.activity } })
  })
  return state
}

async function openAssistant(page) {
  await page.getByRole('button', { name: '管家', exact: true }).filter({ visible: true }).click()
  return page.locator('aside').filter({ has: page.getByRole('heading', { name: '管家', exact: true }) })
}

const [login, out, only] = process.argv.slice(2)
const filters = only ? only.split(',') : []
if (!login || !out) {
  console.error('用法：node scripts/shots.mjs <登录链接> <输出目录> [页面名过滤]')
  process.exit(1)
}
const base = login.split('#')[0]

const VIEWPORTS = {
  // 页面在内部滚动，整页截图截不到下方：电脑端用较高的窗口。
  desktop: { viewport: { width: 1440, height: 1500 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
}

const noOverflow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)

const NOTIFY = {
  enabled: true,
  wait: { work: 15, off: 30 },
  work_days: [1, 2, 3, 4, 5], work_start: '09:30', work_end: '18:30',
  quiet_start: '22:00', quiet_end: '08:00', webhook: true, signed: true, hook: false, local_url: 'http://127.0.0.1:8765/',
}

async function openChatSettings(page) {
  const chats = page.locator('#chats')
  await chats.getByRole('textbox', { name: '搜索会话或项目', exact: true }).fill('客户A')
  await chats.getByRole('button', { name: /客户A 项目群/ }).first().click()
}

async function changeReminders(page) {
  await page.getByRole('button', { name: '上班时间推送等待', exact: true }).click()
  await page.getByRole('option', { name: '5 分钟', exact: true }).click()
  await page.getByRole('switch', { name: '自动推送', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '保存本页修改', exact: true }).count(), 1)
}

async function openRetention(page) {
  const input = page.getByRole('spinbutton', { name: '保留天数', exact: true })
  await input.scrollIntoViewIfNeeded()
  return input
}

/** 页面名 → 地址；act 在截图前操作页面，也检查展开状态。 */
const PAGES = [
  { name: 'messages', hash: '#/messages' },
  { name: 'messages-group', hash: '#/messages/3', act: async (page) => {
    await page.getByRole('heading', { level: 2 }).first().waitFor()
    // 手机上打开会话时让出底栏。
    if (page.viewportSize().width < 768) assert.equal(await page.locator('nav.fixed').isVisible(), false)
  } },
  { name: 'messages-long-name', hash: '#/messages/10' },
  { name: 'messages-unread-position', hash: '#/messages/5', setup: async (page) => {
    // 两种宽度、各个截图共用演示库：不真的标为看过，并固定把倒数第 3 条作为第一条未读。
    await page.route('**/api/messages/*/viewed', (route) => route.fulfill({ json: {} }))
    await page.route('**/api/overview', async (route) => {
      const overview = await (await route.fetch()).json()
      const timeline = await (await page.request.get(new URL('api/timeline?conversation=5&limit=50', route.request().url().replace(/api\/overview.*$/, '')).href)).json()
      const target = overview.conversations.find((c) => c.id === 5)
      Object.assign(target, { unread_count: 3, unread_from: timeline.messages.at(-3).id })
      await route.fulfill({ json: overview })
    })
  }, act: async (page) => {
    // 打开有未读的会话：停在第一条未读，上方是分隔线，不直接跳到最新。
    const line = page.getByRole('separator').filter({ hasText: '以下为新消息' })
    await line.waitFor()
    const [box, view] = await Promise.all([line.boundingBox(), page.locator('[data-conversation] .overflow-y-auto').first().boundingBox()])
    assert.ok(box.y >= view.y && box.y + box.height <= view.y + view.height, '分隔线应在可视区域内')
    // 滚走后点「N 条新消息」跳回分隔线：窗口调矮，让分隔线能滚出视野。
    const size = page.viewportSize()
    if (size.width >= 768) return
    await page.setViewportSize({ width: size.width, height: 480 })
    await page.locator('[data-conversation] .overflow-y-auto').first().evaluate((el) => { el.scrollTop = el.scrollHeight })
    const button = page.getByRole('button', { name: '3 条新消息', exact: true })
    await button.click()
    await page.waitForFunction(() => {
      const line = [...document.querySelectorAll('[role=separator]')].find((el) => el.textContent.includes('以下为新消息'))
      const root = document.querySelector('[data-conversation] .overflow-y-auto').getBoundingClientRect()
      const rect = line.getBoundingClientRect()
      return rect.top >= root.top && rect.bottom <= root.bottom
    })
    await button.waitFor({ state: 'detached' })
    await page.setViewportSize(size)
  } },
  { name: 'messages-long-url', hash: '#/messages/26', act: async (page) => {
    await page.locator('article').getByText(/swagger/).waitFor()
    // 时间只在连续消息的最后一条下方；改过、AI 发送的那条单独标出，不带时间。
    const metas = await page.locator('article').evaluateAll((els) => els.map((el) => [el.querySelectorAll('time').length, el.textContent.includes('已编辑'), el.textContent.includes('AI 发送')]))
    assert.deepEqual(metas, [[1, false, false], [0, true, true], [1, false, false]])
    // 自己发的长网址不能把气泡撑出屏幕。
    const width = page.viewportSize().width
    for (const box of await page.locator('article').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
      assert.ok(box.left >= 0 && box.right <= width, `消息超出屏幕：${JSON.stringify(box)}`)
    }
    for (const left of await page.locator('article p').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))) {
      assert.ok(left >= 0, `正文超出屏幕左侧：${left}`)
    }
  } },
  { name: 'messages-menu', hash: '#/messages/3', act: async (page) => {
    const messages = page.locator('article')
    await messages.last().waitFor()
    // 需回复只在列表里看，消息上不带标签；会话行显示未读数。
    for (const label of ['需回复', '已处理']) assert.equal(await messages.getByText(label, { exact: true }).count(), 0)
    if (page.viewportSize().width >= 768) {
      const rows = page.locator('aside li')
      assert.equal(await rows.getByText('需回复', { exact: true }).count(), 0)
      await rows.getByRole('img', { name: /条未读/ }).first().waitFor()
    }
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
    const panel = page.getByLabel('消息操作', { exact: true })
    await messages.last().hover()
    assert.equal(await page.getByRole('button', { name: '转为任务', exact: true }).count(), 0)
    const open = () => messages.last().locator('p').first().click(touch ? {} : { button: 'right' })
    await open()
    await panel.waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    await open()
    for (const name of ['回复', '转为任务', '复制']) await panel.getByRole('button', { name, exact: true }).waitFor()
    const box = await panel.boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `菜单超出屏幕：${JSON.stringify(box)}`)
  } },
  { name: 'messages-viewed', hash: '#/messages', act: async (page) => {
    if (page.viewportSize().width < 768) return
    // 自己点开看过就不再算未读，切走也不回来；需回复不变。
    const row = (name) => page.locator('aside li').filter({ has: page.getByTitle(name, { exact: true }) })
    const badge = (name) => row(name).getByRole('img', { name: /条未读/ })
    const mentions = await page.getByRole('tab', { name: /需回复/ }).textContent()
    // 平台上更早的未读没拉到本地：显示为「N+」。
    assert.match(await badge('MX 测试与验收').textContent(), /^\d+\+$/)
    await badge('周婷').waitFor()
    await row('周婷').click()
    await badge('周婷').waitFor({ state: 'detached' })
    await row('刘洋').click()
    await page.waitForTimeout(500)
    assert.equal(await badge('周婷').count(), 0)
    assert.equal(await page.getByRole('tab', { name: /需回复/ }).textContent(), mentions)
  } },
  { name: 'messages-mentions', hash: '#/messages', act: async (page) => {
    await page.getByRole('tab', { name: /需回复/ }).click()
    // 连发几条合成一项，显示最新一句。
    // 单聊标题就是对方，最新一句前不再写对方名字。
    const zhou = page.getByRole('listitem').filter({ hasText: '3 条' }).filter({ has: page.getByTitle('周婷', { exact: true }) })
    await zhou.getByText('1', { exact: true }).waitFor()
    assert.equal(await zhou.getByText('周婷：', { exact: false }).count(), 0)
    const row = page.getByRole('group', { name: '处理这一项' }).first()
    for (const name of ['转任务', '已处理']) assert.equal(await row.getByRole('button', { name, exact: true }).isVisible(), true)
  } },
  { name: 'messages-thread-task', hash: '#/messages', act: async (page) => {
    // 消息页只有会话和需回复两个页签；一项的几条一起转任务，可去掉不相关的。
    assert.equal(await page.getByRole('tab').count(), 2)
    await page.getByRole('tab', { name: /需回复/ }).click()
    const item = page.getByRole('listitem').filter({ hasText: '3 条' }).filter({ has: page.getByTitle('周婷', { exact: true }) })
    await item.getByRole('group', { name: '处理这一项' }).getByRole('button', { name: '转任务', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const list = dialog.getByRole('list', { name: '带入任务的消息' })
    await list.waitFor()
    assert.equal(await list.getByRole('checkbox').count(), 3)
    await list.getByRole('checkbox', { name: /合同发你了/ }).uncheck()
    await dialog.getByText('已选 2 条', { exact: false }).waitFor()
    assert.equal((await dialog.getByRole('textbox').last().inputValue()).includes('合同发你了'), false)
  } },
  { name: 'messages-attention-task', hash: '#/messages', act: async (page) => {
    await page.getByRole('tab', { name: /需回复/ }).click()
    await page.getByRole('group', { name: '处理这一项' }).first().getByRole('button', { name: '转任务', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '创建', exact: true }).waitFor()
  } },
  { name: 'messages-markdown', hash: '#/messages', act: async (page) => {
    await page.getByText('MX 测试与验收', { exact: true }).first().click()
    // Markdown 消息渲染加粗、保留换行，不露出星号；普通消息照纯文本。
    const bold = page.locator('strong', { hasText: '文字草稿保留 7 天' })
    await bold.waitFor()
    assert.equal(await page.getByText('**', { exact: false }).count(), 0)
    assert.equal(await page.locator('strong', { hasText: '输入框：7 天。' }).count(), 1)
    await page.getByText('不跨设备保留', { exact: false }).last().waitFor()
    await noOverflow(page)
  } },
  { name: 'messages-project-filter', hash: '#/messages', act: (page) => page.getByLabel('按项目筛选').first().click() },
  { name: 'tasks', hash: '#/tasks' },
  { name: 'task-detail', hash: '#/tasks', act: async (page) => {
    await page.getByText('登录页白屏排查').first().click()
    const dialog = page.getByRole('dialog')
    assert.equal(await dialog.getByRole('button', { name: '任务状态', exact: true }).innerText(), '待处理')
    // 项目填了本地仓库：可以交给 agent；上次没跑完的记录和原因可见。
    await dialog.getByText('运行超过 60 分钟，已结束', { exact: true }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: '交给 agent', exact: true }).isEnabled(), true)
  } },
  { name: 'task-detail-agent', hash: '#/tasks', act: async (page) => {
    // 手机上看板一次一列：先切到「进行中」。
    if (page.viewportSize().width < 768) await page.getByRole('button', { name: /^进行中/ }).click()
    await page.getByText('修复上传附件失败').first().click()
    const dialog = page.getByRole('dialog')
    // 已有一次在运行：不能再派；跑完的一次显示分支、提交数和 agent 的说明。
    assert.equal(await dialog.getByRole('button', { name: '运行中', exact: true }).isDisabled(), true)
    await dialog.getByText('2 个提交', { exact: true }).waitFor()
    await dialog.getByText('管家派出', { exact: false }).first().waitFor()
    await dialog.getByText('agent 的说明', { exact: true }).click()
    // 说明按 Markdown 显示：加粗不露出星号。
    await dialog.locator('strong', { hasText: '验证' }).waitFor()
    await noOverflow(page)
  } },
  { name: 'projects', hash: '#/projects' },
  { name: 'project-overview', hash: '#/projects/mx', act: async (page) => {
    // 项目提供背景与概况，不重复消息操作列表或任务看板。
    for (const name of ['项目背景', '工作概况']) await page.getByRole('heading', { name, exact: true }).waitFor()
    assert.equal(await page.getByRole('group', { name: '处理这一项' }).count(), 0)
    assert.equal(await page.locator('article').count(), 0)
    await page.getByRole('link', { name: '管理任务', exact: true }).waitFor()
    await page.getByRole('list', { name: '关联会话', exact: true }).getByRole('link', { name: /management-x-dev-TEST/ }).waitFor()
  } },
  { name: 'project-conversation-settings', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('button', { name: 'management-x-dev-TEST 的会话设置', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('radiogroup', { name: '需回复范围', exact: true }).waitFor()
    assert.equal(await dialog.getByRole('checkbox', { name: 'Management-X', exact: true }).isChecked(), true)
  } },
  { name: 'project-delivery', hash: '#/projects/delivery' },
  { name: 'project-messages-open', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('link', { name: '查看消息', exact: true }).click()
    await page.waitForURL(/#\/messages\?project=mx/)
    await page.getByRole('button', { name: '按项目筛选', exact: true }).waitFor()
  } },
  ...['#/projects/mx', '#/projects/mx/settings'].map((hash) => ({ name: `project-associations-${hash.endsWith('settings') ? 'settings' : 'overview'}`, hash, act: async (page) => {
    await page.getByRole('button', { name: '关联会话', exact: true }).click()
    const dialog = page.getByRole('dialog')
    // 分页每页 7 个：先搜索再找。
    await dialog.getByRole('textbox', { name: '搜索会话或项目', exact: true }).fill('王芳')
    await dialog.getByRole('checkbox', { name: '王芳', exact: true }).waitFor()
    assert.equal(await dialog.getByRole('checkbox', { name: '王芳', exact: true }).isChecked(), true)
    assert.equal(await dialog.getByRole('tab', { name: '钉钉', exact: true }).count(), 0)
    await dialog.getByRole('button', { name: '保存', exact: true }).waitFor()
  } })),
  { name: 'project-settings-delete', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('link', { name: '项目设置' }).click()
    await page.waitForURL(/#\/projects\/mx\/settings/)
    await page.getByRole('button', { name: '删除项目', exact: true }).click()
    await page.getByRole('dialog').getByText('请先取消会话关联', { exact: false }).waitFor()
  } },
  { name: 'log', hash: '#/log' },
  { name: 'settings-connections', hash: '#/settings', act: async (page) => {
    assert.equal(await page.getByText('命令行工具', { exact: true }).first().isVisible(), false)
    // 平台卡片只列平台级问题，且只列一次；单个会话的异常原因在会话列表的行里。
    const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'channel', exact: true }) })
    assert.equal(await card.getByText('drlee 需重新登录', { exact: true }).count(), 1)
    assert.equal(await page.getByText('平台响应超时，deck 将自动重试；如持续出现，请检查网络。', { exact: true }).count(), 0)
    assert.equal(await page.getByText('16 个会话', { exact: false }).count(), 0)
    assert.equal(await page.locator('#chats').getByText('个会话监听异常').count(), 0)
    await page.getByRole('button', { name: '2 个会话监听异常' }).click()
    const chats = page.locator('#chats')
    await chats.getByText('平台响应超时', { exact: true }).waitFor()
    assert.equal(await chats.getByText('drlee 需重新登录', { exact: true }).isVisible(), true)
  } },
  { name: 'settings-connections-details', hash: '#/settings', act: async (page) => {
    await page.locator('summary').filter({ hasText: '连接详情' }).first().click()
    assert.equal(await page.getByText('命令行工具', { exact: true }).first().isVisible(), true)
    assert.equal(await page.getByText('登录状态读取自本机，未联网验证。').first().isVisible(), true)
  } },
  { name: 'settings-connections-list', hash: '#/settings', act: async (page) => {
    await page.locator('#chats').evaluate((element) => element.scrollIntoView({ block: 'start' }))
    assert.equal(await page.getByPlaceholder('搜索会话').isVisible(), true)
  } },
  { name: 'settings-chats-bulk', hash: '#/settings', act: async (page) => {
    // 多选打开的是同一个设置弹窗。
    const chats = page.locator('#chats')
    await chats.evaluate((element) => element.scrollIntoView({ block: 'start' }))
    await chats.getByRole('checkbox', { name: '选择 MX 发布通知' }).check()
    await chats.getByRole('checkbox', { name: '选择 MX 后端研发' }).check()
    await chats.getByText('已选 2 个', { exact: true }).waitFor()
    assert.equal(await chats.getByRole('checkbox', { name: '全选本页' }).evaluate((el) => el.indeterminate), true)
    await chats.getByRole('button', { name: '设置所选', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('设置 2 个会话', { exact: true }).waitFor()
    // 两个会话需回复范围不同：一项都不选中，表示不改。
    assert.equal(await dialog.getByRole('radiogroup', { name: '需回复范围' }).getByRole('radio', { checked: true }).count(), 0)
    assert.equal(await dialog.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
    assert.equal(await dialog.getByRole('button', { name: '移除', exact: true }).isVisible(), true)
    await dialog.getByRole('radio', { name: '停止监听', exact: true }).click()
  } },
  { name: 'settings-chats-pages', hash: '#/settings', act: async (page) => {
    // 消息保留在会话列表上面；会话多了分页，全选只选当前页，勾选可跨页累计。
    const chats = page.locator('#chats')
    const retention = await page.getByText('消息保留', { exact: true }).boundingBox()
    assert.ok(retention.y < (await chats.boundingBox()).y)
    const pager = chats.getByRole('navigation', { name: '会话分页' })
    await pager.getByText('第 1 / 5 页 · 共 29 个').waitFor()
    assert.equal(await chats.getByRole('checkbox', { name: /^选择 / }).count(), 7)
    await chats.getByRole('checkbox', { name: '全选本页' }).check()
    await chats.getByText('已选 7 个', { exact: true }).waitFor()
    for (const _ of [1, 2, 3, 4]) await pager.getByRole('button', { name: '下一页' }).click()
    await pager.getByText('第 5 / 5 页 · 共 29 个').waitFor()
    assert.equal(await chats.getByRole('checkbox', { name: /^选择 / }).count(), 1)
    await chats.getByRole('checkbox', { name: '全选本页' }).check()
    await chats.getByText('已选 8 个', { exact: true }).waitFor()
    assert.equal(await pager.getByRole('button', { name: '下一页' }).isDisabled(), true)
  } },
  { name: 'settings-chats-bulk-save', hash: '#/settings', act: async (page) => {
    // 保存与移除请求被拦截，不改动演示库。
    const posts = []
    await page.route(/\/api\/conversations\/(settings|remove)$/, (route) => {
      posts.push([new URL(route.request().url()).pathname.split('/').pop(), route.request().postDataJSON()])
      return route.fulfill({ json: { conversations: [], removed: [] } })
    })
    const chats = page.locator('#chats')
    await chats.getByRole('checkbox', { name: '选择 MX 发布通知' }).check()
    await chats.getByRole('checkbox', { name: '选择 MX 后端研发' }).check()
    await chats.getByRole('button', { name: '设置所选', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '设置 2 个会话' })
    await dialog.getByRole('radio', { name: '停止监听', exact: true }).click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(posts.length, 1)
    assert.equal(posts[0][0], 'settings')
    assert.deepEqual(Object.keys(posts[0][1]).sort(), ['ids', 'mode'])
    assert.equal(posts[0][1].ids.length, 2)
    // 多选移除：确认框写明数量。
    await chats.getByRole('button', { name: '设置所选', exact: true }).click()
    await page.getByRole('dialog', { name: '设置 2 个会话' }).getByRole('button', { name: '移除', exact: true }).click()
    await page.getByText('移除 2 个会话？', { exact: true }).waitFor()
  } },
  { name: 'settings-connections-retention', hash: '#/settings', act: async (page) => {
    // 不折叠：天数和复制命令直接可见。
    await openRetention(page)
    assert.equal(await page.getByRole('button', { name: '复制命令', exact: true }).isVisible(), true)
  } },
  { name: 'settings-connections-retention-edit', hash: '#/settings', act: async (page) => {
    const input = await openRetention(page)
    const original = await input.inputValue()
    const copy = page.getByRole('button', { name: '复制命令', exact: true })
    for (const value of ['0', '7.5', '3651', '45']) {
      await input.fill(value)
      assert.equal(await copy.isDisabled(), true)
      assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), value !== '45')
    }
    await page.getByRole('button', { name: '还原', exact: true }).click()
    assert.equal(await input.inputValue(), original)
    assert.equal(await copy.isEnabled(), true)
    await input.fill('45')
    await page.getByRole('button', { name: '保存', exact: true }).scrollIntoViewIfNeeded()
  } },
  { name: 'settings-connections-retention-save', hash: '#/settings', act: async (page) => {
    const input = await openRetention(page)
    const original = await input.inputValue()
    const next = String(Number(original) + 1)
    await input.fill(next)
    const fail = (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 400, json: { error: '演示：天数保存失败' } })
      : route.continue()
    await page.route('**/api/config', fail)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '演示：天数保存失败' }).waitFor()
    assert.equal(await page.getByRole('button', { name: '复制命令', exact: true }).isDisabled(), true)
    await page.unroute('**/api/config', fail)
    // 只写入隔离的演示库，保存后恢复原值；不执行清理命令。
    for (const value of [next, original]) {
      await input.fill(value)
      await page.getByRole('button', { name: '保存', exact: true }).click()
      // 保存完成后复制命令才恢复可用。
      await page.locator('button:enabled', { hasText: '复制命令' }).waitFor()
      assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0)
      assert.equal(await input.inputValue(), value)
    }
  } },
  { name: 'settings-reminders', hash: '#/settings/reminders', act: async (page) => {
    // 推送已实际发送：不再有预演标记；推送目标是钉钉机器人和通用 Webhook。
    assert.equal(await page.getByText('仅预演', { exact: false }).count(), 0)
    for (const label of ['钉钉机器人', '通用 Webhook']) await page.getByText(label, { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '上班时间推送等待', exact: true }).innerText(), '15 分钟')
  } },
  { name: 'settings-reminders-help', hash: '#/settings/reminders', act: async (page) => {
    assert.equal(await page.locator('summary').count(), 0)
    assert.equal(await page.getByText('超过等待时间仍未处理', { exact: false }).isVisible(), true)
    // 手机上免打扰的开关和时间在同一行。
    const start = await page.locator('input[aria-label="免打扰开始"]').boundingBox()
    const toggle = await page.getByRole('switch', { name: '免打扰', exact: true }).boundingBox()
    assert.ok(Math.abs(start.y + start.height / 2 - (toggle.y + toggle.height / 2)) < 4)
  } },
  { name: 'log-reminders', hash: '#/log', act: async (page) => {
    // 提醒没有单独的记录页：在日志的「提醒」分类里看。
    if (page.viewportSize().width < 768) await page.getByRole('button', { name: /筛选/ }).click()
    await page.getByRole('button', { name: '提醒', exact: true }).click()
    for (const text of ['消息提醒', '状态已变化，取消提醒']) await page.getByText(text, { exact: true }).first().waitFor()
    await page.getByText('发送消息', { exact: true }).first().waitFor({ state: 'detached' })
  } },
  { name: 'settings-reminders-delivery', hash: '#/settings/reminders', setup: (page) => page.route('**/api/notify', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { settings: NOTIFY } }) : route.fallback()), act: async (page) => {
    // 每个推送目标一行，测试一次发到全部目标；没有折叠的配置详情。
    await page.getByRole('switch', { name: '自动推送', exact: true }).scrollIntoViewIfNeeded()
    await page.getByText(/「deck管家」机器人.*保存在本机钥匙串中/).waitFor()
    assert.equal(await page.locator('summary').filter({ hasText: '配置详情' }).count(), 0)
    await page.getByText('向所有已配置的目标实际发一条测试消息', { exact: false }).waitFor()
    for (const name of ['更换', '配置']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1)
  } },
  { name: 'settings-reminders-hook', hash: '#/settings/reminders', setup: (page) => page.route('**/api/notify', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { settings: { ...NOTIFY, hook: true } } }) : route.fallback()), act: async (page) => {
    await page.getByRole('button', { name: '更换', exact: true }).nth(1).click()
    assert.equal(await page.getByRole('textbox', { name: '通用 Webhook 地址', exact: true }).isVisible(), true)
    assert.equal(await page.getByRole('button', { name: '保存 Webhook', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: '移除', exact: true }).isEnabled(), true)
    await noOverflow(page)
  } },
  { name: 'settings-reminders-configure', hash: '#/settings/reminders', act: async (page) => {
    await page.getByRole('button', { name: /^(更换|配置)$/ }).first().click()
    assert.equal(await page.getByRole('textbox', { name: 'Webhook', exact: true }).isVisible(), true)
    assert.equal(await page.getByRole('button', { name: '保存机器人', exact: true }).isDisabled(), true)
  } },
  { name: 'settings-reminders-unconfigured', hash: '#/settings/reminders', act: async (page) => {
    await page.route('**/api/notify', (route) => route.fulfill({ json: { settings: { ...NOTIFY, webhook: false, signed: false } } }))
    await page.reload()
    await page.getByRole('button', { name: '配置', exact: true }).first().click()
    assert.equal(await page.getByRole('textbox', { name: 'Webhook', exact: true }).isVisible(), true)
    assert.equal(await page.getByRole('button', { name: '发送测试', exact: true }).count(), 0)
  } },
  { name: 'settings-reminders-remote', hash: '#/settings/reminders', act: async (page) => {
    // 虚拟远程地址的全部请求在浏览器内转到演示服务，不访问外网。
    const remote = 'http://deck.demo.test'
    await page.route(`${remote}/**`, async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/notify') return route.fulfill({ json: { settings: NOTIFY } })
      if (route.request().method() !== 'GET') return route.abort()
      const response = await page.request.get(new URL(url.pathname + url.search, base).href)
      await route.fulfill({ response })
    })
    await page.goto(`${remote}/#/settings/reminders`)
    // 不在本机：没有「更换」按钮，说明里直接写在哪里能改；发送测试照常可用。
    const link = page.getByRole('link', { name: 'http://127.0.0.1:8765', exact: true })
    assert.equal(await link.getAttribute('href'), 'http://127.0.0.1:8765/#/settings/reminders')
    assert.equal(await page.getByRole('button', { name: '更换', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '发送测试', exact: true }).isVisible(), true)
  } },
  { name: 'settings-reminders-pending', hash: '#/settings/reminders', act: async (page) => {
    const documentFits = () => page.evaluate(() => document.documentElement.scrollHeight === innerHeight && scrollY === 0)
    assert.equal(await documentFits(), true)
    await changeReminders(page)
    const save = page.getByRole('button', { name: '保存本页修改', exact: true })
    assert.equal(await save.isVisible(), true)
    const viewport = page.viewportSize()
    const box = await save.boundingBox()
    assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height)
    await page.getByRole('button', { name: '还原', exact: true }).click()
    assert.equal(await page.getByRole('switch', { name: '自动推送', exact: true }).getAttribute('aria-checked'), 'true')
    assert.equal(await documentFits(), true)
    await changeReminders(page)
    assert.equal(await documentFits(), true)
    const select = page.getByRole('button', { name: '上班时间推送等待', exact: true })
    await select.click()
    const scrolled = await page.locator('main .scroll-thin').evaluate((element) => {
      const before = element.scrollTop
      element.scrollTop += 40
      return element.scrollTop !== before
    })
    if (scrolled) await page.getByRole('listbox', { name: '上班时间推送等待', exact: true }).waitFor({ state: 'hidden' })
    else await select.click()
    await page.getByRole('switch', { name: '自动推送', exact: true }).scrollIntoViewIfNeeded()
  } },
  { name: 'settings-reminders-save', hash: '#/settings/reminders', act: async (page) => {
    let submitted
    await page.route('**/api/notify', async (route) => {
      submitted = route.request().postDataJSON()
      await route.fulfill({ json: { settings: { ...NOTIFY, ...submitted } } })
    })
    await changeReminders(page)
    await page.getByRole('button', { name: '保存本页修改', exact: true }).click()
    await page.getByText('本页有未保存的修改', { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(submitted.enabled, false)
    assert.deepEqual(submitted.wait, { work: 5, off: 30 })
    assert.equal(await page.getByRole('switch', { name: '自动推送', exact: true }).getAttribute('aria-checked'), 'false')
  } },
  { name: 'settings-reminders-save-error', hash: '#/settings/reminders', act: async (page) => {
    await page.route('**/api/notify', (route) => route.fulfill({ status: 400, json: { error: '演示：保存失败，请重试' } }))
    await changeReminders(page)
    await page.getByRole('button', { name: '保存本页修改', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '演示：保存失败，请重试' }).waitFor()
    assert.equal(await page.getByRole('button', { name: '保存本页修改', exact: true }).isEnabled(), true)
    assert.equal(await page.getByRole('switch', { name: '自动推送', exact: true }).getAttribute('aria-checked'), 'false')
  } },
  { name: 'settings-reminders-test', hash: '#/settings/reminders', act: async (page) => {
    let finish
    const pending = new Promise((resolve) => { finish = resolve })
    await page.route('**/api/notify/test', async (route) => {
      await pending
      await route.fulfill({ status: 400, json: { error: '演示：测试发送失败，未实际发消息' } })
    })
    await page.getByRole('switch', { name: '自动推送', exact: true }).click()
    await page.getByRole('button', { name: '发送测试', exact: true }).click()
    try {
      const sending = page.getByRole('button', { name: '发送中…', exact: true })
      await sending.waitFor()
      assert.equal(await sending.isDisabled(), true)
    } finally {
      finish()
    }
    await page.getByText('演示：测试发送失败，未实际发消息', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '发送测试', exact: true }).isEnabled(), true)
  } },
  { name: 'settings-chats', hash: '#/settings', act: async (page) => {
    await page.locator('#chats').getByRole('textbox', { name: '搜索会话或项目', exact: true }).fill('王芳')
    await page.locator('#chats').getByRole('button').filter({ hasText: '王芳' }).first().scrollIntoViewIfNeeded()
    // 只有一页时分页栏也在，翻页按钮不可点。
    await page.getByText('第 1 / 1 页', { exact: false }).waitFor()
  } },
  { name: 'settings-chat-dialog', hash: '#/settings', act: async (page) => {
    await openChatSettings(page)
    const dialog = page.getByRole('dialog')
    assert.equal(await page.getByText('AI 可读取消息，用于管家和起草。', { exact: true }).isVisible(), true)
    // 安静时段已移到全局推送设置；整个弹窗只有一个保存按钮，未修改时不可保存。
    assert.equal(await dialog.locator('input[type="time"]').count(), 0)
    assert.equal(await dialog.getByRole('button', { name: /^保存/ }).count(), 1)
    assert.equal(await dialog.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
    await dialog.getByText('推送时间与免打扰在「设置 → 提醒」统一设置。', { exact: true }).waitFor()
  } },
  { name: 'settings-chat-dialog-off', hash: '#/settings', act: async (page) => {
    await openChatSettings(page)
    await page.getByRole('radio', { name: '不计入', exact: true }).click()
    assert.equal(await page.getByText('消息照常保存，不计入需回复。').isVisible(), true)
  } },
  { name: 'settings-chat-dialog-keywords', hash: '#/settings', act: async (page) => {
    await openChatSettings(page)
    await page.getByRole('radio', { name: '关键词', exact: true }).click()
    assert.equal(await page.getByRole('dialog').getByRole('textbox').isVisible(), true)
    assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
  } },
  { name: 'settings-reminders-quiet', hash: '#/settings/reminders', act: async (page) => {
    await page.getByText('这段时间不推送提醒，结束后仍未处理的照常推送；不影响需回复。可跨午夜。', { exact: true }).waitFor()
    assert.equal(await page.locator('input[aria-label="免打扰开始"]').inputValue(), '22:00')
    assert.equal(await page.locator('input[aria-label="免打扰结束"]').inputValue(), '08:00')
    await page.getByRole('switch', { name: '免打扰', exact: true }).click()
    assert.equal(await page.locator('input[aria-label="免打扰开始"]').count(), 0)
    await page.getByRole('button', { name: '保存本页修改', exact: true }).waitFor()
  } },
  { name: 'settings-chat-dialog-project', hash: '#/settings', act: async (page) => {
    await openChatSettings(page)
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('checkbox', { name: 'Management-X', exact: true }).check()
    assert.equal(await dialog.getByRole('checkbox', { name: '客户交付-华东区域二期项目', exact: true }).isChecked(), true)
    await dialog.getByText('取消关联不删除消息，也不停止监听', { exact: false }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: '保存', exact: true }).isEnabled(), true)
  } },
  { name: 'align-modes', hash: '#/settings', act: async (page) => {
    await openChatSettings(page)
    const modes = page.getByRole('radiogroup', { name: '接收与 AI' })
    assert.equal(await modes.getByRole('radio', { name: 'AI 可读', exact: true }).getAttribute('aria-checked'), 'true')
    await modes.getByRole('radio', { name: '仅监听', exact: true }).click()
    await page.getByText('接收消息并提醒，AI 不读取。', { exact: true }).waitFor()
    await modes.getByRole('radio', { name: 'AI 回复', exact: true }).click()
    await page.getByText('确认后才发送', { exact: false }).waitFor()
  } },
  { name: 'messages-reply-draft', hash: '#/messages', act: async (page) => {
    await page.getByRole('tab', { name: /需回复/ }).click()
    const draft = page.getByText('AI 草稿，尚未发送', { exact: true }).filter({ visible: true }).first()
    await draft.waitFor()
    await page.getByText('AI 起草失败：模型连接失败或超时', { exact: false }).filter({ visible: true }).first().waitFor()
    await page.getByRole('button', { name: '使用草稿', exact: true }).filter({ visible: true }).first().click()
    await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((el) => el.value.includes('登录页白屏我这边先看一下')))
  } },
  { name: 'assistant-chat', hash: '#/messages', setup: async (page) => {
    page.demo = await mockAssistant(page)
  }, act: async (page) => {
    const state = page.demo
    const drawer = await openAssistant(page)
    await drawer.getByText('你确认后才执行', { exact: false }).waitFor()
    await drawer.getByRole('button', { name: '昨天有谁找我？', exact: true }).click()
    const cards = drawer.getByRole('list', { name: '待确认操作' })
    await cards.getByText('刘洋：档位 仅监听 → AI 回复', { exact: true }).waitFor()
    assert.deepEqual(state.posts[0], { question: '昨天有谁找我？', request_id: state.posts[0].request_id, after: null })
    // 确认才执行；执行后刷新数据。
    const refreshed = page.waitForResponse((r) => r.url().endsWith('/api/overview') && r.request().method() === 'GET')
    await cards.getByRole('button', { name: '确认执行', exact: true }).click()
    await cards.getByText('已保存 1 个会话的设置', { exact: true }).waitFor()
    await refreshed
    await cards.getByRole('button', { name: '取消', exact: true }).click()
    await cards.getByText('已取消', { exact: true }).waitFor()
    assert.deepEqual(state.acts.map(({ turn, index, confirm }) => [turn, index, confirm]), [[1, 0, true], [1, 1, false]])
    assert.equal(await cards.getByRole('button', { name: '确认发送', exact: true }).count(), 0)
    // 持续对话：带上一轮 id；关闭再打开不丢输入，也不重复读取记录。
    const box = drawer.getByRole('textbox', { name: '向管家提问' })
    // 发出后立刻显示问题和「正在回复」，输入框清空；Enter 发送。
    let release
    state.hold = new Promise((resolve) => { release = resolve })
    await box.fill('谢谢，先这样')
    // 手机上 Enter 换行，用按钮发送。
    if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) await drawer.getByRole('button', { name: '提问', exact: true }).click()
    else await box.press('Enter')
    await drawer.getByRole('status').getByText('正在查询并回复…', { exact: true }).waitFor()
    await drawer.getByText('谢谢，先这样', { exact: true }).waitFor()
    assert.equal(await box.inputValue(), '')
    release()
    await drawer.getByText('演示答复 2', { exact: false }).waitFor()
    assert.equal(await drawer.getByText('正在查询并回复…', { exact: true }).count(), 0)
    assert.equal(state.posts[1].after, 1)
    await box.fill('尚未提交的问题')
    await drawer.getByRole('button', { name: '关闭', exact: true }).click()
    await page.getByRole('button', { name: '管家', exact: true }).filter({ visible: true }).click()
    assert.equal(await box.inputValue(), '尚未提交的问题')
    assert.equal(state.gets, 1)
  } },
  { name: 'assistant-expired', hash: '#/messages', setup: async (page) => {
    const expired = assistantTurn(1, { result: { ...assistantTurn(1).result, actions: [{ ...PENDING[1], status: 'expired' }] } })
    await mockAssistant(page, [expired, assistantTurn(2, { request_id: 'dingtalk-9' })])
  }, act: async (page) => {
    const drawer = await openAssistant(page)
    // 之前没确认的操作作废，不能再确认。
    await drawer.getByText('已过期', { exact: false }).waitFor()
    assert.equal(await drawer.getByRole('button', { name: '确认发送', exact: true }).count(), 0)
    // 在钉钉管家群里问的，也在同一个对话里，标明来处。
    assert.equal(await drawer.getByText('来自钉钉群', { exact: true }).count(), 1)
  } },
  { name: 'assistant-demo', hash: '#/messages', setup: async (page) => {
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ json: { ...await response.json(), ai_ready: true } })
    })
  }, act: async (page) => {
    // 演示库里的一轮：待确认操作只列出来，不点确认。
    const drawer = await openAssistant(page)
    const cards = drawer.getByRole('list', { name: '待确认操作' })
    await cards.getByText('刘洋：档位 仅监听 → AI 回复', { exact: true }).waitFor()
    assert.equal(await cards.getByRole('button', { name: '确认执行', exact: true }).isVisible(), true)
    // 后台建的任务和 agent 的结果也在同一个对话里，能直接打开任务。
    await drawer.getByText('用户反馈登录页白屏，属于需要排查的故障。', { exact: true }).waitFor()
    await drawer.getByText('大附件改为分片上传，并补充了失败提示。', { exact: true }).waitFor()
    await drawer.getByText('运行超过 60 分钟，已结束', { exact: true }).waitFor()
  } },
  { name: 'task-ask-assistant', hash: '#/tasks', setup: async (page) => {
    await mockAssistant(page)
  }, act: async (page) => {
    // 任务里不再单独有管家：「问管家」打开管家并带上任务。
    await page.getByText('登录页白屏排查', { exact: true }).filter({ visible: true }).first().click()
    await page.getByRole('button', { name: '问管家', exact: true }).click()
    const box = page.getByRole('textbox', { name: '向管家提问' })
    await box.waitFor({ state: 'visible' })
    assert.match(await box.inputValue(), /^关于任务 #\d+「登录页白屏排查」：$/)
  } },
  { name: 'align-task-source', hash: '#/messages/3', act: async (page) => {
    const message = page.locator('article').last()
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
    await message.click(touch ? {} : { button: 'right' })
    const actions = page.getByLabel('消息操作', { exact: true })
    await actions.getByRole('button', { name: '转为任务', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const title = `来源对齐验证 ${page.viewportSize().width}`
    await dialog.getByRole('textbox').first().fill(title)
    const pending = page.waitForResponse((response) => response.url().endsWith('/api/tasks') && response.request().method() === 'POST')
    await dialog.getByRole('button', { name: '创建', exact: true }).click()
    const response = await pending
    assert.equal(response.status(), 200)
    const submitted = response.request().postDataJSON()
    const { task } = await response.json()
    assert.equal(task.source.message_id, submitted.source_message_id)
    assert.equal('source' in submitted, false)
    await page.goto(`${base}#/tasks`)
    await page.getByText(title, { exact: true }).first().click()
    await page.getByRole('button', { name: '回群说明进展', exact: true }).waitFor({ state: 'visible' })
  } },
  ...AI_ACCESS_PAGES,
  ...BUNDLE_PAGES,
  ...ARCHITECTURE_PAGES,
  ...MULTI_PROJECT_PAGES,
]

mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
// 登录码只能用一次：登录一次后各设备共用登录状态。
const first = await browser.newContext()
const entry = await first.newPage()
await entry.goto(login)
await entry.waitForURL(/#\/messages/)
const storageState = await first.storageState()
await first.close()

const failures = []
for (const [device, options] of Object.entries(VIEWPORTS)) {
  const context = await browser.newContext({ ...options, storageState, locale: 'zh-CN', colorScheme: 'light' })
  // 推送使用固定演示响应，禁止实际发送消息或修改钥匙串。
  await context.route('**/api/notify', (route) => route.fulfill({ json: { settings: NOTIFY } }))
  await context.route('**/api/notify/**', (route) => route.fulfill({ status: 403, json: { error: '演示环境禁止实际发送或修改机器人' } }))
  await mockAiAccess(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(`${device}: ${error.message}`))
  page.on('response', (response) => {
    if (response.url().includes('/api/') && response.status() >= 500) failures.push(`${device}: ${response.status()} ${response.url()}`)
  })
  for (const item of PAGES) {
    if (filters.length && !filters.some((filter) => item.name.includes(filter))) continue
    if (device === 'phone') await page.setViewportSize({ ...options.viewport, width: item.phoneWidth ?? options.viewport.width })
    // 带不同的查询参数：每张都重新加载，不继承上一张切换的页签等状态。
    await page.unrouteAll({ behavior: 'wait' })
    if (item.setup) await item.setup(page)
    await page.goto(`${base}?shot=${item.name}${item.hash}`)
    await page.waitForLoadState('networkidle')
    try {
      if (item.act) await item.act(page)
    } catch (error) {
      failures.push(`${device} ${item.name}: 操作失败 ${error.message}`)
    }
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${item.name}-${device}.png`) })
    if (item.after) {
      try { await item.after(page) }
      catch (error) { failures.push(`${device} ${item.name}: 清理失败 ${error.message}`) }
    }
  }
  await context.close()
}
await browser.close()
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log(`截图已保存到 ${out}`)
