import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, 'missing source boundary: ' + from)
  return source.slice(start, end)
}
const escapeHtml = value => String(value).replace(/[&<>"]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
})[character])

function harness() {
  const context = vm.createContext({
    state: { activeId: null, selectedCardId: null, collapsedCardIds: new Set() },
    MAP_FACE_TEXT: 4000, escapeHtml,
    hydratedCard: card => card,
    renderMarkdown: text => '<p>' + escapeHtml(text) + '</p>',
    connectorPath: () => 'M 0 0 L 1 1',
    draftPlacement: () => null,
    taskColor: () => '#3478f6',
  })
  vm.runInContext(snippet('function canvasConnectors(', 'function draftActions('), context)
  return context
}

const card = (id, fields = {}) => ({
  id, positionKey: id, dshThreadId: 'thread-a', parentId: null, turnIndex: 0,
  position: { x: 86, y: 82 }, question: '问题', answer: { text: '回答', sourceSeq: 2 },
  error: null, processCount: 0, ...fields,
})

const task = fields => ({
  id: 'thread-a:task:task-1', positionKey: 'thread-a:task-index:0', kind: 'task', taskId: 'task-1',
  taskTitle: '任务 task-1', dshThreadId: 'thread-a', position: { x: 456, y: 400 },
  turnCount: 2, blockCount: 2, lastAt: '2026-12-05T10:00:00Z', status: 'active', ...fields,
})

test('every card type keeps the drag handle the gesture starts from', () => {
  const context = harness()
  const graph = { childCounts: new Map() }

  const turn = context.conversationCard(card('turn'), graph)
  assert.match(turn, /class="node-handle" data-drag-card="turn"/)

  const member = context.conversationCard(card('turn:task:task-1', { taskId: 'task-1', taskBody: '块正文' }), graph)
  assert.match(member, /class="node-handle" data-drag-card="turn:task:task-1"/)

  const html = context.taskCard(task())
  assert.match(html, /class="node-handle" data-drag-card="thread-a:task:task-1"/)
  assert.match(html, /data-position-key="thread-a:task-index:0"/)
  assert.match(html, /class="task-card-row"/)
})

test('the task card handle sits after the row so it paints above it', () => {
  const context = harness()
  const html = context.taskCard(task())
  assert.ok(html.indexOf('task-card-row') < html.indexOf('node-handle'))
})
