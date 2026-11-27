import assert from 'node:assert/strict'

const NAME = 'management-x-dev-TEST'
const projectResponse = async (page) => (await (await page.request.get(new URL('api/projects', page.url()).href)).json()).projects.find((project) => project.key === 'mx')
const conversationResponse = async (page) => (await (await page.request.get(new URL('api/conversations', page.url()).href)).json()).conversations.find((conversation) => conversation.name === NAME)
const post = (page, path, data) => page.request.post(new URL(`api/${path}`, page.url()).href, { headers: { 'X-Deck': '1' }, data })

async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, '页面不应横向溢出')
}
async function taskFilter(page) {
  const filter = page.getByRole('button', { name: '按项目筛选', exact: true })
  await filter.waitFor()
  assert.equal(await filter.innerText(), 'Management-X')
  const { tasks } = await (await page.request.get(new URL('api/tasks', page.url()).href)).json()
  for (const title of await page.locator('article h4').allTextContents()) {
    assert.ok(tasks.some((task) => task.project === 'mx' && task.title === title))
  }
  await noOverflow(page)
}

export const ARCHITECTURE_PAGES = [
  { name: 'architecture-project', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('heading', { name: '工作概况', exact: true }).waitFor()
    await page.getByText('面向团队的项目与工时管理系统。MX 指 Management-X。', { exact: false }).waitFor()
    assert.equal(await page.locator('article').count(), 0)
    assert.equal(await page.getByRole('group', { name: '处理这一项' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '新建任务', exact: true }).count(), 0)
    assert.equal(await page.getByRole('link', { name: '管理任务', exact: true }).getAttribute('href'), '#/tasks?project=mx')
    await noOverflow(page)
  } },
  { name: 'architecture-project-empty', hash: '#/projects/delivery', act: async (page) => {
    await page.getByText('尚未填写项目背景。', { exact: true }).waitFor()
    await noOverflow(page)
  } },
  { name: 'architecture-project-tasks', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('link', { name: '管理任务', exact: true }).click()
    await page.waitForURL(/#\/tasks\?project=mx/)
    await taskFilter(page)
    // 项目筛选在手机上同样可用，切换与浏览器返回都由 URL 驱动。
    await page.getByRole('button', { name: '按项目筛选', exact: true }).click()
    await page.getByRole('option', { name: '运维平台', exact: true }).click()
    await page.waitForURL(/#\/tasks\?project=ops/)
    await page.goBack()
    await taskFilter(page)
  } },
  { name: 'architecture-project-settings', hash: '#/projects/mx', act: async (page) => {
    await page.getByRole('link', { name: '项目设置', exact: true }).click()
    await page.waitForURL(/#\/projects\/mx\/settings/)
    await page.getByRole('textbox', { name: '业务背景', exact: false }).waitFor()
    assert.equal(await page.getByRole('switch').count(), 0)
    await noOverflow(page)
  } },
  { name: 'architecture-background-save', hash: '#/projects/mx/settings', act: async (page) => {
    const original = await projectResponse(page)
    page.architectureOriginal = original
    const background = '演示：业务背景已更新，MX 为项目与工时管理系统。'
    await page.getByRole('textbox', { name: '业务背景', exact: false }).fill(background)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByText('项目设置已保存', { exact: true }).waitFor()
    assert.equal((await projectResponse(page)).background, background)
    await page.getByRole('link', { name: 'Management-X', exact: true }).click()
    await page.getByText(background, { exact: true }).waitFor()
    await page.getByRole('link', { name: '项目设置', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '业务背景', exact: false }).inputValue(), background)
    await noOverflow(page)
  }, after: async (page) => {
    const response = await post(page, 'projects/mx', { background: page.architectureOriginal.background })
    assert.equal(response.ok(), true)
  } },
  { name: 'architecture-background-error', hash: '#/projects/mx/settings', setup: async (page) => {
    await page.route('**/api/projects/mx', (route) => route.fulfill({ status: 400, json: { error: '演示：项目保存失败' } }))
  }, act: async (page) => {
    const field = page.getByRole('textbox', { name: '业务背景', exact: false })
    await field.fill('失败时保留未保存的项目背景')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '演示：项目保存失败' }).waitFor()
    assert.equal(await field.inputValue(), '失败时保留未保存的项目背景')
    await noOverflow(page)
  } },
  { name: 'architecture-conversation-save', hash: '#/settings', act: async (page) => {
    const original = await conversationResponse(page)
    page.architectureConversation = original
    await page.locator('#chats').getByRole('button').filter({ hasText: NAME }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('radio', { name: '自动起草', exact: true }).click()
    await dialog.getByRole('radio', { name: '全部', exact: true }).click()
    // 档位和需回复范围一次提交，不分开保存。
    const response = page.waitForResponse((response) => response.url().endsWith('/api/conversations/settings') && response.request().method() === 'POST')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    const sent = await response
    assert.equal(sent.ok(), true)
    assert.deepEqual(Object.keys(sent.request().postDataJSON()).sort(), ['ids', 'mode', 'rules'])
    assert.deepEqual(sent.request().postDataJSON().ids, [original.id])
    await dialog.waitFor({ state: 'detached' })
    const saved = await conversationResponse(page)
    assert.equal(saved.mode, 'draft')
    assert.equal(saved.rules.scope, 'all')
    // 聊天界面顶部打开的是同一个弹窗。
    await page.goto(`${page.url().split('#')[0]}#/messages/${original.id}`)
    await page.getByRole('button', { name: '会话设置', exact: true }).click()
    assert.equal(await page.getByRole('dialog').getByRole('radio', { name: '自动起草', exact: true }).getAttribute('aria-checked'), 'true')
    await noOverflow(page)
  }, after: async (page) => {
    const { mode, rules } = page.architectureConversation
    const response = await post(page, 'conversations/settings', { ids: [page.architectureConversation.id], mode, rules })
    assert.equal(response.ok(), true)
  } },
  { name: 'architecture-conversation-error', hash: '#/settings', setup: async (page) => {
    await page.route('**/api/conversations/settings', (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 400, json: { error: '演示：会话设置保存失败' } })
      : route.fallback())
  }, act: async (page) => {
    await page.locator('#chats').getByRole('button').filter({ hasText: NAME }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('radio', { name: '仅监听', exact: true }).click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.getByRole('alert').filter({ hasText: '演示：会话设置保存失败' }).waitFor()
    assert.equal(await dialog.getByRole('radio', { name: '仅监听', exact: true }).getAttribute('aria-checked'), 'true')
    assert.equal((await conversationResponse(page)).mode, 'ai')
    await noOverflow(page)
  } },
  { name: 'architecture-ai-summary-320', hash: '#/settings/ai', phoneWidth: 320, setup: async (page) => {
    await page.route('**/api/ai/settings', async (route) => {
      const response = await route.fetch()
      const data = await response.json()
      await route.fulfill({ json: { settings: { ...data.settings, enabled: false } } })
    })
  }, act: async (page) => {
    // AI 页只汇总会话档位，不再逐个修改。
    await page.getByText('全局 AI 未启用，会话的 AI 档位暂不生效。', { exact: true }).waitFor()
    assert.equal(await page.getByRole('radiogroup').count(), 0)
    assert.equal(await page.getByRole('link', { name: '调整会话', exact: true }).getAttribute('href'), '#/settings')
    await page.getByRole('link', { name: '调整会话', exact: true }).scrollIntoViewIfNeeded()
    await noOverflow(page)
  } },
]
