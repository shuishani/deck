import assert from 'node:assert/strict'

const settingsChunk = '**/assets/Settings-*.js'
const searchChunk = '**/assets/CommandPalette-*.js'
const states = new WeakMap()
const draft = '演示：尚未发送的内容，加载失败后仍须保留'

function watchWrites(page) {
  const writes = []
  page.on('request', (request) => {
    if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.url())
  })
  return writes
}

async function openSettings(page) {
  await page.evaluate(() => { window.location.hash = '#/settings' })
}

async function failSettings(page) {
  await page.route(settingsChunk, (route) => route.abort('internetdisconnected'))
}

async function failSearch(page) {
  states.set(page, { writes: watchWrites(page) })
  await page.route(searchChunk, (route) => route.abort('internetdisconnected'))
}

async function searchError(page) {
  await page.locator('textarea').fill(draft)
  await page.keyboard.press('Control+k')
  await page.getByRole('alert').getByText(/^无法加载搜索/).waitFor()
  assert.equal(await page.locator('textarea').inputValue(), draft)
}

export const BUNDLE_PAGES = [
  { name: 'bundle-initial', hash: '#/messages', setup: async (page) => {
    const scripts = []
    states.set(page, { scripts })
    page.on('request', (request) => { if (request.resourceType() === 'script') scripts.push(request.url()) })
  }, act: async (page) => {
    const { scripts } = states.get(page)
    assert.ok(scripts.length > 0)
    assert.equal(scripts.some((url) => /\/(Settings|Projects|ProjectHome|Tasks|Log|TaskDetail|TaskDialog|CommandPalette|AskAiDrawer)-/.test(url)), false)
  } },
  { name: 'bundle-page-loading', hash: '#/messages', setup: async (page) => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    states.set(page, { release })
    await page.route(settingsChunk, async (route) => { await gate; await route.continue() })
  }, act: async (page) => {
    await openSettings(page)
    await page.getByRole('status').getByText('正在加载设置…', { exact: true }).waitFor()
    assert.equal(await page.locator('nav a[href="#/messages"]').filter({ visible: true }).first().isVisible(), true)
  }, after: async (page) => {
    states.get(page).release()
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
  } },
  { name: 'bundle-page-error', hash: '#/messages', setup: failSettings, act: async (page) => {
    await openSettings(page)
    await page.getByRole('alert').getByText(/^无法加载设置/).waitFor()
    assert.equal(await page.getByRole('button', { name: '重试加载', exact: true }).isEnabled(), true)
  } },
  { name: 'bundle-page-retry', hash: '#/messages', setup: failSettings, act: async (page) => {
    await openSettings(page)
    await page.getByRole('alert').getByText(/^无法加载设置/).waitFor()
    await page.unroute(settingsChunk)
    await page.getByRole('button', { name: '重试加载', exact: true }).click()
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
  } },
  { name: 'bundle-panel-error', hash: '#/messages/3', setup: failSearch, act: searchError },
  { name: 'bundle-panel-retry', hash: '#/messages/3', setup: failSearch, act: async (page) => {
    await searchError(page)
    await page.unroute(searchChunk)
    await page.getByRole('button', { name: '重试加载', exact: true }).click()
    await page.getByPlaceholder('搜索消息、会话、项目或页面').waitFor()
    await page.getByPlaceholder('搜索消息、会话、项目或页面').press('Escape')
    assert.equal(await page.locator('textarea').inputValue(), draft)
    assert.deepEqual(states.get(page).writes, [])
  } },
  { name: 'bundle-panel-close', hash: '#/messages/3', setup: async (page) => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    states.set(page, { release, writes: watchWrites(page) })
    await page.route(searchChunk, async (route) => { await gate; await route.continue() })
  }, act: async (page) => {
    await page.locator('textarea').fill(draft)
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog', { name: '搜索', exact: true })
    await dialog.getByText('正在加载搜索…', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    const response = page.waitForResponse((response) => /\/assets\/CommandPalette-[^/]+\.js$/.test(response.url()))
    states.get(page).release()
    await response
    await page.keyboard.press('Control+k')
    await page.getByPlaceholder('搜索消息、会话、项目或页面').waitFor()
    await page.getByPlaceholder('搜索消息、会话、项目或页面').press('Escape')
    assert.equal(await page.getByPlaceholder('搜索消息、会话、项目或页面').isVisible(), false)
    assert.equal(await page.locator('textarea').inputValue(), draft)
    assert.deepEqual(states.get(page).writes, [])
  } },
  { name: 'bundle-ai-preserve', hash: '#/messages', setup: async (page) => {
    states.set(page, { writes: watchWrites(page) })
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ json: { ...await response.json(), ai_ready: true } })
    })
    await page.route(/\/api\/assistant$/, (route) => route.fulfill({ json: { turns: [], activity: [] } }))
  }, act: async (page) => {
    const open = page.getByRole('button', { name: '管家', exact: true }).filter({ visible: true })
    await open.click()
    const input = page.getByRole('textbox', { name: '向管家提问' })
    await input.fill('演示：关闭面板后保留未提交问题')
    await page.locator('aside').filter({ has: input }).getByRole('button', { name: '关闭', exact: true }).click()
    await open.click()
    assert.equal(await input.inputValue(), '演示：关闭面板后保留未提交问题')
    assert.deepEqual(states.get(page).writes, [])
  } },
]
