import assert from 'node:assert/strict'
import test from 'node:test'
import { href, parse } from '../src/router.ts'

test('消息链接带 anchor 可往返解析', () => {
  assert.deepEqual(parse('#/messages/5?anchor=12'), { name: 'messages', conversation: 5, anchor: 12 })
  assert.equal(href({ name: 'messages', conversation: 5, anchor: 12 }), '#/messages/5?anchor=12')
  assert.equal(href({ name: 'messages', conversation: 5 }), '#/messages/5')
  assert.equal(parse('#/messages/5?anchor=abc').anchor, undefined)
})

test('设置链接可带平台筛选', () => {
  assert.equal(href({ name: 'settings', tab: 'connections', source: 'channel' }), '#/settings?source=channel')
  assert.deepEqual(parse('#/settings?source=channel'), { name: 'settings', tab: 'connections', source: 'channel' })
  assert.equal(parse('#/settings?source=x').source, undefined)
  assert.equal(href({ name: 'settings', tab: 'connections' }), '#/settings')
})

test('项目概况和独立设置可往返解析，旧模块副本地址不再识别', () => {
  for (const key of ['mx', '客户 A']) {
    for (const name of ['project', 'project-settings']) {
      const route = { name, key }
      assert.deepEqual(parse(href(route)), route)
    }
  }
  assert.equal(href({ name: 'project-settings', key: 'mx' }), '#/projects/mx/settings')
  for (const old of ['#/projects/mx/tasks', '#/projects/mx/settings/extra', '#/inbox', '#/overview']) assert.deepEqual(parse(old), { name: 'messages' })
  assert.equal(parse('#/settings/log').name, 'settings')
})

test('消息和任务使用同一项目筛选链接，设置页不按项目筛选', () => {
  for (const name of ['messages', 'tasks']) {
    for (const project of ['mx', '客户 A']) {
      const route = { name, project }
      const parsed = parse(href(route))
      assert.equal(parsed.name, name)
      assert.equal(parsed.project, project)
    }
  }
  assert.deepEqual(parse('#/tasks'), { name: 'tasks' })
  assert.equal(href({ name: 'tasks', project: 'mx' }), '#/tasks?project=mx')
  assert.deepEqual(parse('#/settings/ai?project=mx'), { name: 'settings', tab: 'ai', source: undefined })
})
