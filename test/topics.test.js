import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const cacheSource = await readFile(new URL('../browser-cache.js', import.meta.url), 'utf8')
const start = source.indexOf('function overlapsCard')
const end = source.indexOf('function canvasConnectors')
assert.ok(start >= 0 && end > start, 'app.js must keep the canvas slice')

function harness() {
  const warnings = []
  const context = {
    globalThis: {}, CARD_WIDTH: 310, CARD_HEIGHT: 276, CARD_GAP_Y: 42, CARD_GAP_X_V: 60,
    CAMERA_INSET_X: 56, CAMERA_INSET_Y: 56,
    console: { warn: (...args) => warnings.push(args.join(' ')) },
    messagesFor: thread => thread.messages,
    state: { branchAnchors: new Map(), cardPositions: new Map(), liveReplies: new Map(), collapsedCardIds: new Set() },
  }
  vm.createContext(context)
  vm.runInContext(cacheSource + '\n' + source.slice(start, end)
    + ';globalThis.conversationCards = conversationCards;globalThis.taskBlocks = taskBlocks;'
    + 'globalThis.stripTaskComments = stripTaskComments;globalThis.taskColor = taskColor', context)
  return { context, warnings }
}

const thread = (messages, id = 'thread-a') => ({ id, parentId: null, dshSessionId: 's-' + id, title: id, messages })
const turn = (text, seq, at, kind = 'user') => ({ kind, text, sourceSeq: seq, at })

test('one message with two paired blocks becomes one member per task card', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('汇报一下', 1, '2026-12-05T10:00:00Z'),
    turn('<!--task:harness-closeout-->\n收尾报告\n<!--/task:harness-closeout-->\n<!--task:task-14-->\n任务卡改动\n<!--/task:task-14-->', 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  const ids = cards.filter(card => card.kind === 'task').map(card => card.taskId).sort()
  assert.deepEqual([...ids], ['harness-closeout', 'task-14'])
  for (const task of cards.filter(card => card.kind === 'task')) {
    const members = cards.filter(card => card.taskId === task.taskId && card.kind !== 'task')
    assert.equal(members.length, 1)
    assert.equal(members[0].parentId, task.id)
  }
  assert.equal(cards.some(card => card.id === 'thread-a:turn:1'), false, 'the raw turn card is replaced by its members')
})

test('an unclosed block still attributes the tail and warns once', () => {
  const { context, warnings } = harness()
  const cards = context.conversationCards([thread([
    turn('<!--task:task-7-->\n写到一半忘了闭合', 1, '2026-12-05T10:00:00Z'),
  ])])
  const task = cards.find(card => card.kind === 'task')
  assert.ok(task, 'an unclosed block still creates the task card')
  assert.equal(task.taskId, 'task-7')
  assert.ok(warnings.some(line => line.includes('not closed')), 'the missing closer must be reported')
})

test('an id outside the whitelist stays an ordinary comment', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('<!--task:Bad_ID-->\n不该归集\n<!--/task:Bad_ID-->', 1, '2026-12-05T10:00:00Z'),
    turn('<!--task:-->\n空 id\n<!--/task:-->', 2, '2026-12-05T10:01:00Z'),
  ])])
  assert.equal(cards.some(card => card.kind === 'task'), false)
  assert.equal(cards[1].parentId, cards[0].id)
})

test('the same id in a later turn merges into the existing task card', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('<!--task:harness-1-->\n第一段', 1, '2026-12-05T10:00:00Z'),
    turn('中间插一句主线', 2, '2026-12-05T10:01:00Z'),
    turn('<!--task:harness-1-->\n第二段', 3, '2026-12-05T10:02:00Z'),
  ])])
  const tasks = cards.filter(card => card.kind === 'task')
  assert.equal(tasks.length, 1)
  const members = cards.filter(card => card.taskId === 'harness-1' && card.kind !== 'task')
  assert.equal(members.length, 2)
  assert.deepEqual([...members.map(card => card.parentId)], [tasks[0].id, members[0].id])
  const main = cards.find(card => card.question === '中间插一句主线')
  assert.equal(main.dimmed, true)
})

test('displayed text drops the comment markers', () => {
  const { context } = harness()
  assert.equal(context.stripTaskComments('前 <!--task:task-1--> 中 <!--/task:task-1--> 后'), '前  中  后')
  const parsed = context.taskBlocks('主线 <!--task:task-2-->块内容<!--/task:task-2--> 尾巴')
  assert.equal(parsed.entries.length, 1)
  assert.equal(parsed.entries[0].id, 'task-2')
  assert.equal(parsed.entries[0].text, '块内容')
  assert.match(parsed.main, /主线[\s\S]*尾巴/)
  assert.equal(parsed.main.includes('<!--'), false)
})
