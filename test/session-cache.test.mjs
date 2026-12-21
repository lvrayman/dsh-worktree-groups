import assert from 'node:assert/strict'
import test from 'node:test'

import { registerSessionActivityObserver } from '../lib/activity.js'
import { buildSessionRows, collectSnapshot, SESSION_ROWS_MAX_AGE_MS } from '../lib/routes.js'

test('valid host summary history needs no second persistence listing', async () => {
  let scans = 0
  const items = Array.from({ length: 4032 }, (_, i) => ({
    sessionId: `id-${i}`, updatedAt: i + 1, running: false, blank: false, cwd: `/gone/${i}`,
  }))
  items[0].projections = { values: { title: 'Orphan' } }
  const services = {
    sessionController: { list: async () => ({ items }) },
    sessionPersistence: { async list() { scans++; return [] } },
  }
  const { rows } = await buildSessionRows({ get: name => services[name] })
  assert.equal(rows.length, 4032)
  assert.equal(rows[0].title, 'Orphan')
  assert.equal(scans, 0)
})

function host() {
  const live = new Map()
  const history = [{ sessionId: 'root', updatedAt: 1, running: false, blank: false }]
  let scans = 0
  const services = {
    sessions: { list: () => [...live.values()] },
    sessionController: { async list() { scans++; return { items: history } } },
    sessionQuery: { getListMetadata: session => session.metadata },
    sessionProjections: { getProjections: session => ({ values: { title: session.projectedTitle } }) },
    agents: { get: id => live.get(id)?.agent },
  }
  const ledger = { read: async () => ({ version: 1, projects: {}, sessions: {} }) }
  const listeners = new Map()
  const ctx = { get: name => services[name], on(name, fn) { listeners.set(name, fn) } }
  registerSessionActivityObserver(ctx)
  return { live, history, services, get scans() { return scans },
    notify: (event, session) => listeners.get(event)?.(session),
    emit: (session, time) => listeners.get('session/event')(session, { time }),
    async read(now = 1) { return (await collectSnapshot(ctx, { ledger, reuseSessions: true, now })).sessions },
  }
}

test('events refresh changed live metadata and ancestor activity without scanning history', async () => {
  const h = host()
  const child = { id: 'child', header: { id: 'child', parentSession: 'root', createdAt: 2 } }
  h.live.set(child.id, child)
  h.history.push({ sessionId: child.id, parentSessionId: 'root', updatedAt: 2, running: false, blank: true })
  const first = await h.read()
  child.metadata = { blank: false, lastPromptAt: 20 }
  child.projectedTitle = 'Changed'
  child.agent = { status: 'running' }
  h.emit(child, 20)
  h.emit(child, 30)
  const rows = await h.read(10)
  assert.equal(h.scans, 1)
  assert.equal(rows.find(row => row.sessionId === 'root').lastActivityAt, 30)
  assert.deepEqual(rows.find(row => row.sessionId === child.id), {
    sessionId: child.id, parentSessionId: 'root', updatedAt: 20, running: true, blank: false,
    title: 'Changed', lastActivityAt: 30,
  })
  assert.equal(first[1].blank, true)
  child.agent.status = 'idle'
  assert.equal((await h.read(11))[1].running, false)
  assert.equal(rows[1].running, true)
  await h.read(1 + SESSION_ROWS_MAX_AGE_MS)
  assert.equal(h.scans, 2)
})

test('live additions respect host access and only detached nonpersistent rows disappear', async () => {
  const h = host()
  h.services.remoteAccess = { allows: ({ kind, id }) => kind === 'session' && id !== 'private' }
  const stats = []
  h.services.sessionPersistence = { async stat(id) {
    stats.push(id)
    return id === 'durable' ? { header: { id, createdAt: 3, cwd: '/gone' } } : undefined
  } }
  await h.read()
  for (const id of ['durable', 'transient', 'private']) {
    h.live.set(id, { id, header: { id, createdAt: 3, cwd: '/gone' },
      agent: { status: 'running' }, title: id, metadata: { blank: true } })
  }
  const added = await h.read()
  assert.deepEqual(added.map(row => row.sessionId).sort(), ['durable', 'root', 'transient'])
  assert.equal(added.find(row => row.sessionId === 'durable').running, true)
  h.live.clear()
  const removed = await h.read()
  assert.deepEqual(removed.map(row => row.sessionId).sort(), ['durable', 'root'])
  assert.equal(removed.find(row => row.sessionId === 'durable').running, false)
  assert.deepEqual(stats.sort(), ['durable', 'transient'])
  assert.equal(h.scans, 1)
})

test('API-only lifecycle events reconcile changed IDs on legacy hosts', async () => {
  const h = host()
  delete h.services.sessions
  const row = { sessionId: 'via-api', updatedAt: 5, blank: false, running: false, title: 'API' }
  await h.read()
  h.history.push(row)
  h.notify('api-session/added', row)
  h.notify('api-session/added', row)
  assert.equal((await h.read()).find(r => r.sessionId === row.sessionId)?.title, row.title)
  h.history.pop()
  h.notify('api-session/removed', row.sessionId)
  assert.deepEqual((await h.read()).map(r => r.sessionId), ['root'])
  assert.equal(h.scans, 3)
})

test('a session created and detached between polls is read from its own persisted header', async () => {
  const h = host()
  const id = 'brief'
  const header = { id, createdAt: 40, cwd: '/gone', parentSession: 'root' }
  h.services.sessionPersistence = { stat: async target => target === id ? { header } : undefined }
  h.services.sessionProjections.getProjectionsFromCache = () => ({
    values: { title: 'Done', sessionListMetadata: { lastPromptAt: 50, blank: false } },
  })
  await h.read()
  h.notify('session/created', { id, header })
  h.emit({ id }, 60)
  h.notify('session/disposed', { id, header })
  const rows = await h.read()
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.find(row => row.sessionId === id), {
    sessionId: id, cwd: '/gone', parentSessionId: 'root', updatedAt: 50, lastActivityAt: 60,
    title: 'Done', blank: false, running: false,
  })
  assert.equal(rows[0].lastActivityAt, 60)
  assert.equal(h.scans, 1)
})

test('failed controller falls back to accessible persistence and live rows', async () => {
  const h = host()
  h.services.remoteAccess = { allows: ({ id }) => id !== 'private' }
  h.services.sessionController.list = async () => { throw Error('offline') }
  h.services.sessionPersistence = { async list() {
    return ['private', 'durable'].map(id => ({ header: { id, createdAt: 10 } }))
  } }
  h.live.set('new', { header: { id: 'new', createdAt: 11 }, seq: 0 })
  assert.deepEqual((await h.read()).map(row => row.sessionId).sort(), ['durable', 'new'])
})

test('legacy agents still update running without an attached session list', async () => {
  const h = host()
  delete h.services.sessions
  const agent = { status: 'idle' }
  h.services.agents = { get: () => agent }
  const previous = await h.read()
  agent.status = 'running'
  assert.equal((await h.read())[0].running, true)
  assert.equal(previous[0].running, false)
  assert.equal(h.scans, 1)
})
