import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply, WorkspaceStore } from '../index.js'

test('the archive endpoint writes hiddenTaskIds to the workspace file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'synapse-task-archive-'))
  const dataFile = join(directory, 'state.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new WorkspaceStore(dataFile)
  const workspace = await store.create('任务')
  let handler
  apply({
    logger: { warn() {}, error() {} },
    sessions: { list: () => [] },
    effect: fn => fn(),
    webServer: { register(route) { if (route.path === '/synapse/api') handler = route.handler; return () => {} } },
  }, { dataFile, sessionsDir: directory, autoProjection: false })

  async function post(body) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method: 'POST', headers: { host: 'localhost' }, url: '/synapse/api/workspaces/' + workspace.id + '/tasks/hide' })
    let status, payload
    await handler(req, { writeHead(code) { status = code }, end(value) { payload = JSON.parse(value) } })
    return { status, payload }
  }

  const archived = await post({ taskId: 'harness-closeout', hidden: true })
  assert.equal(archived.status, 200)
  assert.deepEqual(archived.payload.workspace.hiddenTaskIds, ['harness-closeout'])

  // A fresh store reads the same file: the state is on disk, not in memory.
  const reopened = new WorkspaceStore(dataFile)
  assert.deepEqual((await reopened.get(workspace.id)).hiddenTaskIds, ['harness-closeout'])

  const restored = await post({ taskId: 'harness-closeout', hidden: false })
  assert.deepEqual(restored.payload.workspace.hiddenTaskIds, [])
  assert.deepEqual((await new WorkspaceStore(dataFile).get(workspace.id)).hiddenTaskIds, [])
})
