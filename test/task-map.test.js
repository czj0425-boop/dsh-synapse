import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const cacheSource = await readFile(new URL('../browser-cache.js', import.meta.url), 'utf8')
const start = source.indexOf('function overlapsCard')
const end = source.indexOf('function canvasConnectors')
assert.ok(start >= 0 && end > start, 'app.js must keep the canvas slice')

function harness() {
  const context = {
    globalThis: {}, CARD_WIDTH: 310, CARD_HEIGHT: 276, CARD_GAP_Y: 42, CARD_GAP_X_V: 60,
    CAMERA_INSET_X: 56, CAMERA_INSET_Y: 56,
    console: { warn() {} },
    messagesFor: thread => thread.messages,
    threadListTitle: thread => thread.dshSessionTitle ?? thread.title,
    state: { branchAnchors: new Map(), cardPositions: new Map(), liveReplies: new Map(), collapsedCardIds: new Set(),
      workspace: { id: 'workspace-a', hiddenTaskIds: [] }, mapMode: 'task', showArchivedTasks: false },
  }
  vm.createContext(context)
  vm.runInContext(cacheSource + '\n' + source.slice(start, end)
    + ';globalThis.taskMapCards = taskMapCards;globalThis.conversationCards = conversationCards', context)
  return context
}

const turn = (text, seq, at) => ({ kind: 'user', text, sourceSeq: seq, at })
const thread = (id, title, text, at) => ({ id, parentId: null, dshSessionId: 's-' + id, title, messages: [turn(text, 1, at)] })
const block = (id, body) => '<!--task:' + id + '-->' + body + '<!--/task:' + id + '-->'

test('the task map merges one task id across captain sessions into a single card', () => {
  const context = harness()
  const rotated = thread('thread-a', '队长 · 续 20261204-0205 [已轮换 20261205-1924]', block('harness-closeout', '换班前那次汇报'), '2026-12-04T02:05:00Z')
  const current = thread('thread-b', '队长 · 续 20261205-1924', block('harness-closeout', '换班后第二次汇报'), '2026-12-05T19:24:00Z')
  const other = thread('thread-c', '帮洵更换头像', block('harness-closeout', '不是队长的会话'), '2026-12-05T20:00:00Z')
  const cards = context.taskMapCards([rotated, current, other])

  const tasks = cards.filter(card => card.kind === 'task')
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].taskId, 'harness-closeout')
  assert.equal(tasks[0].blockCount, 2)
  assert.equal(tasks[0].sourceCount, 2)
  assert.equal(tasks[0].sources.length, 2)

  const members = cards.filter(card => card.kind !== 'task')
  assert.equal(members.length, 2, 'the non-captain session is excluded')
  assert.deepEqual([...members.map(card => card.parentId)], [tasks[0].id, members[0].id])
  assert.ok(members.every(card => card.dshThreadId !== 'thread-c'))
  assert.ok(cards.every(card => card.kind === 'task' || card.taskId !== undefined), 'no main-line cards in the task map')
})

test('the task map never leaves a dangling connector', () => {
  const context = harness()
  const first = thread('thread-a', '队长', block('harness-closeout', 'A'), '2026-12-05T10:00:00Z')
  const second = thread('thread-b', '队长 · 续 20261205', block('task-14', 'B'), '2026-12-05T11:00:00Z')
  const cards = context.taskMapCards([first, second])
  const ids = new Set(cards.map(card => card.id))
  for (const card of cards) {
    assert.ok(card.parentId === null || ids.has(card.parentId), 'parent must exist in the same view: ' + card.id)
    assert.ok(card.kind === 'task' || card.taskId !== undefined)
  }
})

test('archived tasks disappear from the task map and come back through the toggle', () => {
  const context = harness()
  const first = thread('thread-a', '队长', block('harness-closeout', 'A'), '2026-12-05T10:00:00Z')
  context.state.workspace.hiddenTaskIds = ['harness-closeout']
  assert.equal(context.taskMapCards([first]).length, 0)

  context.state.showArchivedTasks = true
  const cards = context.taskMapCards([first])
  assert.equal(cards.filter(card => card.kind === 'task').length, 1)
  assert.equal(cards.find(card => card.kind === 'task').archived, true)
})

test('the task map is the default view', () => {
  assert.match(source, /mapMode: 'task'/)
})
