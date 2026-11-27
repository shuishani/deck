import assert from 'node:assert/strict'

const SHARED = '王芳'
const requestJson = async (page, path) => (await (await page.request.get(new URL(`api/${path}`, page.url()).href)).json())
const write = (page, path, data) => page.request.post(new URL(`api/${path}`, page.url()).href, { headers: { 'X-Deck': '1' }, data })
const shared = async (page) => (await requestJson(page, 'conversations')).conversations.find((conversation) => conversation.name === SHARED)
/** 把共享会话的关联项目恢复成截图前的样子。 */
const restore = async (page) => {
  const original = page.originalShared.projects
  const current = await shared(page)
  return write(page, 'conversations/settings', { ids: [current.id], link: original, unlink: current.projects.filter((key) => !original.includes(key)) })
}
/** 关联了某个项目的会话：概况里项目不再嵌会话，按会话的 projects 筛。 */
const linkedTo = (overview, key) => overview.conversations.filter((conversation) => conversation.projects.includes(key))
/** 关联弹窗里分页显示，先按名称搜到再操作。 */
const openPicker = async (page, name = SHARED) => {
  await page.getByRole('button', { name: '关联会话', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '搜索会话或项目', exact: true }).fill(name)
  return { dialog, row: dialog.getByRole('checkbox', { name, exact: true }) }
}
const noOverflow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)

export const MULTI_PROJECT_PAGES = [
  { name: 'multi-project-link', hash: '#/projects/trial', act: async (page) => {
    page.originalShared = await shared(page)
    assert.deepEqual(page.originalShared.projects, ['mx', 'ops'])
    page.originalTimeline = await requestJson(page, `timeline?conversation=${page.originalShared.id}`)
    const { dialog, row } = await openPicker(page)
    await row.waitFor()
    assert.equal(await row.isChecked(), false)
    await row.click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const current = await shared(page)
    assert.deepEqual(current.projects, ['mx', 'ops', 'trial'])
    assert.equal((await requestJson(page, 'conversations')).conversations.filter((conversation) => conversation.id === current.id).length, 1)
    const overview = await requestJson(page, 'overview')
    for (const key of ['mx', 'ops', 'trial']) assert.ok(linkedTo(overview, key).some((conversation) => conversation.id === current.id))
    // 按项目看时关联即算：共享会话的需回复也计入 trial。
    const relatedAwaiting = linkedTo(overview, 'trial').filter((conversation) => conversation.awaiting).length
    assert.ok(relatedAwaiting > 0)
    await page.getByText(`${relatedAwaiting} 个会话需回复`, { exact: false }).waitFor()
    // 项目页的关联会话只有一个时也显示分页栏。
    await page.getByRole('navigation', { name: '关联会话分页' }).getByText('第 1 / 1 页 · 共 1 个').waitFor()
    const timeline = await requestJson(page, `timeline?conversation=${current.id}`)
    assert.deepEqual(timeline.messages.map((message) => message.id), page.originalTimeline.messages.map((message) => message.id))
    await noOverflow(page)
  }, after: async (page) => {
    const response = await restore(page)
    assert.equal(response.ok(), true)
  } },
  { name: 'multi-project-picker', hash: '#/projects/mx', phoneWidth: 320, act: async (page) => {
    const { dialog, row } = await openPicker(page)
    assert.equal(await row.isChecked(), true)
    assert.equal(await dialog.getByText('运维平台', { exact: false }).count() > 0, true)
    const search = dialog.getByRole('textbox', { name: '搜索会话或项目', exact: true })
    await search.fill('')
    // 与消息页、会话列表同一套筛选：搜索、项目（含未关联）、平台。
    await dialog.getByRole('button', { name: '按项目筛选', exact: true }).click()
    await page.getByRole('option', { name: /^未关联/ }).click()
    await dialog.getByRole('checkbox', { name: '待归类沟通', exact: true }).check()
    assert.equal(await dialog.getByRole('checkbox', { name: SHARED, exact: true }).count(), 0)
    await dialog.getByRole('button', { name: '按项目筛选', exact: true }).click()
    await page.getByRole('option', { name: /^全部项目/ }).click()
    await search.fill('运维平台')
    assert.equal(await row.isChecked(), true)
    // 换了筛选，已勾选项保留。
    await search.fill('待归类沟通')
    assert.equal(await dialog.getByRole('checkbox', { name: '待归类沟通', exact: true }).isChecked(), true)
    await search.fill('management-x-dev-TEST')
    assert.equal(await dialog.getByRole('checkbox', { name: 'management-x-dev-TEST', exact: true }).isChecked(), true)
    await search.fill('')
    // 与会话列表同一个分页：每页 7 个，默认就显示分页栏。
    await dialog.getByRole('navigation', { name: '会话分页' }).getByText(/^第 1 \/ \d+ 页 · 共 \d+ 个$/).waitFor()
    assert.equal(await dialog.getByRole('checkbox').count(), 7)
    await noOverflow(page)
  } },
  { name: 'multi-project-unlink', hash: '#/projects/mx', act: async (page) => {
    page.originalShared = await shared(page)
    page.originalTimeline = await requestJson(page, `timeline?conversation=${page.originalShared.id}`)
    const { dialog, row } = await openPicker(page)
    await row.uncheck()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const current = await shared(page)
    assert.deepEqual(current.projects, ['ops'])
    assert.equal(current.mode, page.originalShared.mode)
    const timeline = await requestJson(page, `timeline?conversation=${current.id}`)
    assert.deepEqual(timeline.messages.map((message) => message.id), page.originalTimeline.messages.map((message) => message.id))
    const overview = await requestJson(page, 'overview')
    assert.equal(linkedTo(overview, 'mx').some((conversation) => conversation.id === current.id), false)
    assert.equal(linkedTo(overview, 'ops').some((conversation) => conversation.id === current.id), true)
    await noOverflow(page)
  }, after: async (page) => {
    const response = await restore(page)
    assert.equal(response.ok(), true)
  } },
  { name: 'multi-project-save-error', hash: '#/projects/trial', setup: async (page) => {
    await page.route('**/api/projects/trial/conversations', (route) => route.fulfill({ status: 400, json: { error: '演示：关联保存失败' } }))
  }, act: async (page) => {
    const { dialog, row } = await openPicker(page)
    await row.check()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.getByRole('alert').filter({ hasText: '演示：关联保存失败' }).waitFor()
    assert.equal(await row.isChecked(), true)
    assert.deepEqual((await shared(page)).projects, ['mx', 'ops'])
    await noOverflow(page)
  } },
  { name: 'multi-project-unlinked', hash: '#/messages', act: async (page) => {
    const overview = await requestJson(page, 'overview')
    const unlinked = overview.conversations.find((conversation) => conversation.name === '待归类沟通')
    assert.deepEqual(unlinked.projects, [])
    assert.equal(unlinked.last_message.text, '下周一起确认需求清单')
    await page.getByRole('button').filter({ hasText: '待归类沟通' }).first().waitFor()
    await noOverflow(page)
  } },
  { name: 'multi-project-unlinked-filter', hash: '#/settings', act: async (page) => {
    await page.locator('#chats').getByRole('button', { name: '按项目筛选', exact: true }).click()
    await page.getByRole('option', { name: /^未关联/ }).click()
    const row = page.locator('#chats').getByRole('button').filter({ hasText: '待归类沟通' })
    await row.waitFor()
    assert.equal(await row.getByText('· 未关联项目', { exact: true }).isVisible(), true)
    assert.equal(await page.locator('#chats').getByRole('button').filter({ hasText: SHARED }).count(), 0)
    await row.scrollIntoViewIfNeeded()
    await noOverflow(page)
  } },
  ...[1, 14].map((id) => ({ name: `multi-project-send-preview-${id}`, hash: `#/messages/${id}`, setup: async (page) => {
    page.previews = []
    await page.route('**/api/send', async (route) => {
      const body = route.request().postDataJSON()
      page.previews.push(body)
      if (body.confirm) return route.fulfill({ status: 403, json: { error: '演示禁止实际发送' } })
      const { conversations } = await requestJson(page, 'conversations')
      const conversation = conversations.find((conversation) => conversation.id === body.conversation)
      await route.fulfill({ json: { preview: { operation_id: 'demo-preview-only', conversation: conversation.name, source: conversation.source, notice: null, text: body.text } } })
    })
  }, act: async (page) => {
    await page.locator('textarea').first().fill('演示预览，不实际发送。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await page.getByRole('button', { name: '确认发送', exact: true }).waitFor()
    assert.equal(page.previews.length, 1)
    assert.equal(page.previews[0].confirm, false)
    await noOverflow(page)
  } })),
]
