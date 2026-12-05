import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-tasks-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const warnings = []
  let handler
  apply({
    logger: { warn: error => warnings.push(String(error?.message ?? error)), error() {} },
    sessions: { list: () => [] },
    effect: fn => fn(),
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile: join(directory, 'state.json'), sessionsDir: directory, autoProjection: false })
  // The store initialises its file asynchronously; let that finish so cleanup
  // cannot race a save that is still running.
  const stateFile = join(directory, 'state.json')
  for (let attempt = 0; attempt < 100; attempt++) {
    try { await stat(stateFile); break } catch { await new Promise(resolve => setTimeout(resolve, 10)) }
  }
  const get = async () => {
    let status, body
    await handler(
      { method: 'GET', headers: { host: 'localhost' }, url: '/synapse/api/tasks' },
      { writeHead(code) { status = code }, end(value) { body = JSON.parse(value) } },
    )
    return { status, body }
  }
  return { directory, tasksFile: join(directory, 'tasks.json'), warnings, get }
}

const payload = tasks => JSON.stringify({ version: 1, tasks })

test('a missing tasks.json is an empty map, not an error', async t => {
  const f = await fixture(t)
  const result = await f.get()
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.tasks, [])
  assert.deepEqual(f.warnings, [])
})

test('broken JSON returns an empty map and warns once', async t => {
  const f = await fixture(t)
  await writeFile(f.tasksFile, '{"version":1,', 'utf8')
  assert.deepEqual((await f.get()).body.tasks, [])
  assert.deepEqual((await f.get()).body.tasks, [])
  assert.equal(f.warnings.length, 1)
  assert.match(f.warnings[0], /tasks\.json/)
})

test('editing the file shows up on the next request without restarting', async t => {
  const f = await fixture(t)
  const first = { id: 'synapse-map', title: '任务地图改造', status: 'doing', blocks: [{ at: '2026-12-06T00:50:00+08:00', text: '第一版' }] }
  await writeFile(f.tasksFile, payload([first]), 'utf8')
  assert.deepEqual((await f.get()).body.tasks.map(task => task.id), ['synapse-map'])

  const second = { id: 'douyin-read', title: '抖音读取', status: 'stuck', blocks: [{ at: '2026-12-06T01:00:00+08:00', text: '卡在登录' }] }
  await new Promise(resolve => setTimeout(resolve, 20))
  await writeFile(f.tasksFile, payload([first, second]), 'utf8')
  const after = (await f.get()).body.tasks
  assert.deepEqual(after.map(task => task.id), ['synapse-map', 'douyin-read'])
  assert.equal(after[1].status, 'stuck')
})

test('malformed entries are dropped and unknown statuses default to doing', async t => {
  const f = await fixture(t)
  await writeFile(f.tasksFile, payload([
    { id: 'ok', title: '正常', blocks: [{ at: '2026-12-06T00:00:00+08:00', text: '块' }] },
    { id: '', title: '没有 id' },
    { title: '没有 id 字段' },
    null,
  ]), 'utf8')
  const tasks = (await f.get()).body.tasks
  assert.deepEqual(tasks.map(task => task.id), ['ok'])
  assert.equal(tasks[0].status, 'doing')
  assert.deepEqual(tasks[0].blocks.map(block => block.text), ['块'])
})
