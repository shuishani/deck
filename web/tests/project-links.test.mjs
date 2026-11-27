import assert from 'node:assert/strict'
import test from 'node:test'
import { taskProject } from '../src/projectLinks.ts'

test('转任务只在明确筛选项目或唯一关联时预填项目', () => {
  const shared = { projects: ['mx', 'ops'] }
  assert.equal(taskProject(shared), null)
  assert.equal(taskProject(shared, 'ops'), 'ops')
  assert.equal(taskProject(shared, 'other'), null)
  assert.equal(taskProject({ projects: ['mx'] }), 'mx')
  assert.equal(taskProject({ projects: [] }, 'mx'), null)
  assert.equal(taskProject(undefined), null)
})
