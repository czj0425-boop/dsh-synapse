import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

// Normalise line endings: a CRLF checkout must not break source slicing.
const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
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
    + 'globalThis.stripTaskComments = stripTaskComments;globalThis.taskColor = taskColor;'
    + 'globalThis.assignGuessedTopics = assignGuessedTopics', context)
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
  assert.equal(cards.find(card => card.taskId === 'harness-closeout' && card.kind !== 'task').taskBody, '收尾报告')
  assert.equal(cards.find(card => card.taskId === 'task-14' && card.kind !== 'task').taskBody, '任务卡改动')
  // The user's question lives outside both blocks, so it stays on the main card.
  const main = cards.find(card => card.id.endsWith(':main'))
  assert.ok(main)
  assert.equal(main.question, '汇报一下')
  assert.equal(main.answer.text, '')
})

test('a block-free remainder stays on the main card and never leaks into a task body', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('帮我收尾', 1, '2026-12-05T10:00:00Z'),
    turn('开场白 <!--task:task-1-->甲任务的进展<!--/task:task-1--> 中间的话 <!--task:task-2-->乙任务的进展<!--/task:task-2--> 结尾', 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  const first = cards.find(card => card.taskId === 'task-1' && card.kind !== 'task')
  const second = cards.find(card => card.taskId === 'task-2' && card.kind !== 'task')
  assert.equal(first.taskBody, '甲任务的进展')
  assert.equal(second.taskBody, '乙任务的进展')
  const main = cards.find(card => card.id.endsWith(':main'))
  assert.match(main.answer.text, /开场白[\s\S]*中间的话[\s\S]*结尾/)
  assert.equal(main.answer.text.includes('甲任务的进展'), false)
  assert.equal(main.answer.text.includes('乙任务的进展'), false)
})

test('the same id twice in one message merges into one member card', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('继续收尾', 1, '2026-12-05T10:00:00Z'),
    turn('<!--task:task-9-->第一段<!--/task:task-9--> 中间 <!--task:task-9-->第二段<!--/task:task-9-->', 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  const members = cards.filter(card => card.taskId === 'task-9' && card.kind !== 'task')
  assert.equal(members.length, 1)
  assert.equal(members[0].blockCount, 2)
  assert.equal(members[0].taskBody, '第一段\n\n第二段')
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

test('the guessed fallback is off by default, and the splitter itself still works', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('第一个话题，讨论画布布局', 1, '2026-12-05T10:00:00Z'),
    turn('完全不同的另一个话题，间隔一小时', 2, '2026-12-05T11:00:00Z'),
  ])])
  assert.equal(cards.some(card => card.topicGuessed === true), false, 'nothing is guessed unless the switch is on')
  const manual = [{ question: '第一个话题，讨论画布布局', at: '2026-12-05T10:00:00Z' },
    { question: '完全不同的另一个话题，间隔一小时', at: '2026-12-05T11:00:00Z', answer: null }]
  context.assignGuessedTopics(manual)
  assert.equal(manual[1].topicIndex, 1)
  assert.ok(manual[1].topicTitle.startsWith('≈ '))
})

test('a truncated message that only kept the opener still attributes its tail', () => {
  const { context, warnings } = harness()
  const truncated = '<!--task:synapse-map-->\n' + '任务汇报内容'.repeat(50)
  const cards = context.conversationCards([thread([
    turn('汇报一下', 1, '2026-12-05T10:00:00Z'),
    turn(truncated, 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  const task = cards.find(card => card.kind === 'task')
  assert.ok(task, 'an opener without its closer must still create the task card')
  assert.equal(task.taskId, 'synapse-map')
  assert.ok(warnings.some(line => line.includes('synapse-map')), 'the missing closer is still reported')
  const member = cards.find(card => card.taskId === 'synapse-map' && card.kind !== 'task')
  assert.ok(member.taskBody.startsWith('任务汇报内容'), 'the tail after the opener is the block body')
})

test('a dragged member and task card keep their saved position across rebuilds', () => {
  const { context } = harness()
  const messages = [
    turn('<!--task:task-1-->A 的正文<!--/task:task-1-->', 1, '2026-12-05T10:00:00Z'),
  ]
  const first = context.conversationCards([thread(messages)])
  const member = first.find(card => card.taskId === 'task-1' && card.kind !== 'task')
  const task = first.find(card => card.kind === 'task')
  context.state.cardPositions.set(member.id, { x: 900, y: 700 })
  context.state.cardPositions.set(task.positionKey, { x: 950, y: 600 })

  const again = context.conversationCards([thread(messages)])
  const restoredMember = again.find(card => card.id === member.id)
  const restoredTask = again.find(card => card.kind === 'task')
  assert.deepEqual({ ...restoredMember.position }, { x: 900, y: 700 })
  assert.equal(restoredMember.positionLocked, true)
  assert.deepEqual({ ...restoredTask.position }, { x: 950, y: 600 })
  assert.equal(restoredTask.positionLocked, true)
})

test('a block written in an intermediate assistant message still joins its task', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('汇报一下', 1, '2026-12-05T10:00:00Z'),
    turn('开场白 <!--task:task-3-->中间消息里的块<!--/task:task-3-->', 2, '2026-12-05T10:01:00Z', 'assistant'),
    turn('最后一句话', 3, '2026-12-05T10:02:00Z', 'assistant'),
  ])])
  const member = cards.find(card => card.taskId === 'task-3' && card.kind !== 'task')
  assert.ok(member, 'the task card must exist even when the block is not the final answer')
  assert.equal(member.taskBody, '中间消息里的块')
})

test('markers inside fenced or inline code never open a task block', () => {
  const { context } = harness()
  const fenced = '示例：\n\`\`\`\n<!--task:task-9-->\n示例内容\n<!--/task:task-9-->\n\`\`\`\n结束'
  const cards = context.conversationCards([thread([
    turn('看这个示例 \`<!--task:task-inline-->\`', 1, '2026-12-05T10:00:00Z'),
    turn(fenced, 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  assert.equal(cards.some(card => card.kind === 'task'), false)
  // The example stays visible: only real markers are stripped from a body.
  assert.ok(context.stripTaskComments(fenced).includes('<!--task:task-9-->'))
})

test('an unclosed fence swallows every marker up to the end of the message', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('示例开始：\n\`\`\`json\n<!--task:task-8-->\n{"示例": true}', 1, '2026-12-05T10:00:00Z'),
  ])])
  assert.equal(cards.some(card => card.kind === 'task'), false)
})

test('a real block right after a fence is still collected', () => {
  const { context } = harness()
  const cards = context.conversationCards([thread([
    turn('看格式', 1, '2026-12-05T10:00:00Z'),
    turn('示例：\n\`\`\`\n<!--task:wrong-id-->\n<!--/task:wrong-id-->\n\`\`\`\n<!--task:right-id-->\n真的汇报\n<!--/task:right-id-->', 2, '2026-12-05T10:01:00Z', 'assistant'),
  ])])
  const tasks = cards.filter(card => card.kind === 'task')
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].taskId, 'right-id')
  assert.equal(cards.find(card => card.taskId === 'right-id' && card.kind !== 'task').taskBody, '真的汇报')
})
