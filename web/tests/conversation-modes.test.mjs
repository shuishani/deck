import assert from 'node:assert/strict'
import test from 'node:test'
import { CONVERSATION_MODES, inactiveNote, modeLabel } from '../src/conversationModes.ts'

test('会话四档顺序与名称固定，listen AI 不读取，draft 为 AI 回复', () => {
  assert.deepEqual(CONVERSATION_MODES.map((m) => m.id), ['off', 'listen', 'ai', 'draft'])
  assert.equal(modeLabel('draft'), 'AI 回复')
  assert.match(CONVERSATION_MODES[1].hint, /AI 不读取/)
  assert.match(CONVERSATION_MODES[3].hint, /直接代答或追问/)
})

test('全局 AI 未就绪时只对 AI 档位提示暂不生效', () => {
  for (const mode of ['off', 'listen']) assert.equal(inactiveNote(mode, false), null)
  for (const mode of ['ai', 'draft']) {
    assert.match(inactiveNote(mode, false), /暂不生效/)
    assert.equal(inactiveNote(mode, true), null)
  }
})
