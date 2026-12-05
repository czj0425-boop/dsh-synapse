import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const slice = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, 'missing source boundary: ' + from)
  return source.slice(start, end)
}

const allTasks = [
  {
    id: 'alpha', title: 'Alpha', status: 'doing', updatedAt: '2026-12-06T00:20:00+08:00',
    blocks: [
      { at: '2026-12-06T00:20:00+08:00', text: '第三块', source: 'lead' },
      { at: '2026-12-05T23:40:00+08:00', text: '第一块', source: 'lead' },
      { at: '2026-12-06T00:00:00+08:00', text: '第二块', source: 'lead' },
    ],
  },
  {
    id: 'beta', title: 'Beta', status: 'done', updatedAt: '2026-12-05T22:00:00+08:00',
    blocks: [{ at: '2026-12-05T22:00:00+08:00', text: '唯一一块', source: 'lead' }],
  },
]

function harness(tasks = allTasks, { hidden = [], showArchived = false, collapsed = [] } = {}) {
  const context = vm.createContext({
    CARD_WIDTH: 310, CARD_GAP_X_V: 60,
    state: {
      tasks, cardPositions: new Map(), collapsedCardIds: new Set(collapsed), showArchivedTasks: showArchived,
      workspace: { id: 'workspace-a', hiddenTaskIds: hidden },
    },
  })
  vm.runInContext(slice('const TASK_CARD_WIDTH', 'function conversationThreadScope(')
    + ';globalThis.taskMapCards = taskMapCards', context)
  return context
}

test('one card per task, blocks sorted by time, file order kept', () => {
  const context = harness()
  const cards = context.taskMapCards()
  assert.equal(cards.length, 2)
  assert.deepEqual(Array.from(cards, card => card.taskId), ['alpha', 'beta'])
  assert.deepEqual(Array.from(cards, card => card.blockCount), [3, 1])
  assert.deepEqual(Array.from(cards[0].blocks, block => block.text), ['第一块', '第二块', '第三块'])
  assert.equal(cards[0].kind, 'task')
  assert.equal(cards[0].status, 'doing')
  assert.equal(cards[0].lastAt, '2026-12-06T00:20:00+08:00')
  assert.equal(cards[1].status, 'done')
})

test('archived tasks stay hidden until the archived toggle is on', () => {
  const context = harness(allTasks, { hidden: ['beta'] })
  assert.deepEqual(Array.from(context.taskMapCards(), card => card.taskId), ['alpha'])
  context.state.showArchivedTasks = true
  const shown = context.taskMapCards()
  assert.deepEqual(Array.from(shown, card => card.taskId), ['alpha', 'beta'])
  assert.equal(shown[1].archived, true)
})

test('a dragged card keeps its saved position across rebuilds', () => {
  const context = harness()
  context.state.cardPositions.set('taskmap:task:alpha', { x: 1280, y: 640 })
  const alpha = context.taskMapCards().find(card => card.taskId === 'alpha')
  assert.deepEqual({ x: alpha.position.x, y: alpha.position.y }, { x: 1280, y: 640 })
  assert.equal(alpha.positionLocked, true)
})

test('the card body lists blocks in time order and folds from the header', () => {
  const escapeHtml = value => String(value).replace(/[&<>"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  })[character])
  const context = vm.createContext({
    state: { collapsedCardIds: new Set() },
    escapeHtml,
    renderMarkdown: text => '<p>' + escapeHtml(text) + '</p>',
    taskColor: () => '#3478f6',
  })
  vm.runInContext(slice('function taskCard(', 'function conversationCard(') + ';globalThis.taskCard = taskCard', context)
  const [alpha, beta] = harness().taskMapCards()
  const html = context.taskCard(alpha)
  assert.match(html, /3 块 · 最后 00:20/)
  assert.match(html, /data-action="toggle-card-children"/)
  const order = ['第一块', '第二块', '第三块'].map(text => html.indexOf(text))
  assert.ok(order.every(index => index >= 0) && order[0] < order[1] && order[1] < order[2])

  context.state.collapsedCardIds.add(alpha.id)
  assert.doesNotMatch(context.taskCard(alpha), /第一块/)
  assert.match(context.taskCard(beta), /唯一一块/)
})

test('the client reloads /synapse/api/tasks so a file edit reaches the map without restarting', async () => {
  const replies = [
    [{ id: 'alpha', title: 'Alpha', status: 'doing', blocks: [{ at: '2026-12-05T23:40:00+08:00', text: '第一块' }] }],
    [{ id: 'alpha', title: 'Alpha', status: 'doing', blocks: [{ at: '2026-12-05T23:40:00+08:00', text: '第一块' }, { at: '2026-12-06T00:20:00+08:00', text: '第二块' }] }],
  ]
  let latest = replies[0]
  const paths = []
  const context = vm.createContext({
    state: { tasks: [], tasksSignature: '' },
    api: async path => { paths.push(path); if (replies.length > 0) latest = replies.shift(); return { tasks: latest } },
    invalidateCanvasGraph() {},
    canReplaceView: () => false,
    render() {},
  })
  vm.runInContext(slice('async function loadTasks(', 'async function refreshProjection(') + ';globalThis.loadTasks = loadTasks', context)
  assert.equal(await context.loadTasks({ renderAfter: false }), true)
  assert.equal(context.state.tasks[0].blocks.length, 1)
  assert.equal(await context.loadTasks({ renderAfter: false }), true)
  assert.equal(context.state.tasks[0].blocks.length, 2)
  assert.equal(await context.loadTasks({ renderAfter: false }), false)
  assert.deepEqual(paths, ['/synapse/api/tasks', '/synapse/api/tasks', '/synapse/api/tasks'])
})
