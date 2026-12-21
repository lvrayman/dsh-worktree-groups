import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { buildSync } from 'esbuild'
import React from 'react'
import jsxRuntime from 'react/jsx-runtime'
import { registerRoutes } from '../lib/routes.js'
import { createRemoteSessionProjector } from '../lib/ds-remote-model.js'

const prefix = '/dsh-worktree-groups/ds-remote'
const hostId = 'mbp'
const currentRoutes = ['/session/create', '/session/rename', '/session/pin', '/session/fork', '/session/archive', '/session/unarchive', '/workspace/rename', '/workspace/archive', '/workspace/unarchive', '/worktree/branches', '/worktree/create', '/worktree/remove']
  .map(route => prefix + route)
const workspace = { backend: 'harness', workspaceId: 'any', title: 'AnyWork', path: '/remote/AnyWork' }
const session = { sessionId: 's1', title: 'Remote conversation', blank: false, running: false, updatedAt: 10 }
const project = { key: 'ws:any', title: workspace.title, isGit: false, mainPath: workspace.path, worktrees: [], history: [], flatSessions: [session] }
const connected = {
  phase: 'connected', connected: true, tier: 1, treeMode: 'tier1', workspaces: [workspace], projects: [project],
  actions: { sessionCreate: true, workspaceRename: true, workspaceArchive: true, sessionRename: true, sessionArchive: true },
}
const source = buildSync({
  entryPoints: ['src/ds-remote-section.tsx'], bundle: true, write: false, platform: 'node',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
}).outputFiles[0].text

// Drive component props and callbacks with a small hook renderer. Host controls are leaf nodes
// so the tests can observe exactly what is sent to the host Menu and Modal.
function setup({ hostStates = { [hostId]: connected }, props = {}, respond = () => ({ ok: true }), savedUi, routes = currentRoutes, respondHosts = response => response, sharedStorage, onStorageWrite, pinnedHosts = [{ hostId, name: 'MBP', collapsed: false }] } = {}) {
  const storage = sharedStorage ?? new Map()
  storage.set('dsh-worktree-groups:ds-remote-hosts:v1', JSON.stringify(pinnedHosts))
  const browser = new EventTarget()
  if (savedUi) storage.set('dsh-worktree-groups:ds-remote-ui:v1', JSON.stringify(savedUi))
  const requests = []
  const nativeOpens = []
  const clipboard = []
  const components = new Map()
  let hooks, cursor, effects, nodes
  let disposed = false
  let writesAfterDispose = 0
  let stateWrites = 0
  const remember = (init) => {
    const index = cursor++
    if (!(index in hooks)) hooks[index] = init()
    return hooks[index]
  }
  const react = {
    ...React,
    useState(initial) {
      const slot = remember(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      return [slot.value, (next) => { stateWrites += 1; if (disposed) writesAfterDispose += 1; slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useRef: (current) => remember(() => ({ current })),
    useMemo(factory, deps) {
      const slot = remember(() => ({ deps: undefined }))
      if (!slot.deps || deps.length !== slot.deps.length || deps.some((item, index) => !Object.is(item, slot.deps[index]))) {
        slot.deps = deps
        slot.value = factory()
      }
      return slot.value
    },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps) },
    useEffect(callback, deps) {
      const slot = remember(() => ({ deps: undefined }))
      if (deps && slot.deps && deps.length === slot.deps.length && deps.every((item, index) => Object.is(item, slot.deps[index]))) return
      slot.deps = deps
      effects.push(() => { slot.cleanup?.(); slot.cleanup = callback() })
    },
  }
  const iconStub = name => props => React.createElement('host-icon', { ...props, name })
  const primitives = { Menu: 'host-menu', Modal: 'host-modal', Button: 'host-button', StateDot: props => React.createElement('host-state-dot', props), IconFolderOpenOutlineRegular: iconStub('folderOpen'), IconFolderCloseRegular: iconStub('folderClose'), IconBranchOutlineRegular: iconStub('branch'), IconClockOutlineRegular: iconStub('clock'), writeClipboard: async (text) => { clipboard.push(text) } }
  const module = { exports: {} }
  const require = (id) => id === 'react' ? react : id === 'react/jsx-runtime' ? jsxRuntime : primitives
  const fetch = async (url, init) => {
    const route = url.slice(prefix.length)
    const body = init.body ? JSON.parse(init.body) : undefined
    requests.push({ route, body })
    const value = await (route === '/hosts' ? respondHosts({
      ok: true, hosts: pinnedHosts.map(host => ({ ...host, online: true })), states: hostStates,
      ...(routes ? { supportedRoutes: routes } : {}),
    }) : respond(route, body))
    return value instanceof Response ? value : new Response(JSON.stringify(value))
  }
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      const oldValue = storage.get(key) ?? null
      storage.set(key, value)
      if (oldValue !== value) onStorageWrite?.(key)
    },
  }
  new Function('require', 'module', 'exports', 'localStorage', 'fetch', 'window', source)(require, module, module.exports, localStorage, fetch, browser)
  const storageChanged = key => browser.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: localStorage }))
  const root = React.createElement(module.exports.DsRemoteSections, {
    searchQuery: '', t: (key) => key, onOpenNativeRemoteSession: (target) => nativeOpens.push(target), onOpenRemoteSession() {}, ...props,
  })
  const walk = (node, path = 'root') => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, path + '/' + (child?.key ?? index)))
      return
    }
    if (!React.isValidElement(node)) return
    if (typeof node.type === 'function') {
      const key = path + '/' + node.type.name
      if (!components.has(key)) components.set(key, [])
      hooks = components.get(key)
      cursor = 0
      return walk(node.type(node.props), key)
    }
    nodes.push(node)
    walk(node.props.children, path + '/children')
  }
  const render = () => { effects = []; nodes = []; walk(React.cloneElement(root, props)); effects.forEach(effect => effect()); return nodes }
  const settle = async () => { render(); await new Promise(setImmediate); return render() }
  const getHosts = async () => (await fetch(prefix + '/hosts', { method: 'GET' })).json()
  const dispose = () => {
    disposed = true
    for (const slots of components.values()) for (const slot of slots) slot.cleanup?.()
  }
  return { render, settle, requests, storage, storageChanged, nativeOpens, clipboard, getHosts, browser, dispose, get writesAfterDispose() { return writesAfterDispose }, get stateWrites() { return stateWrites } }
}

test('P2: idle remote sections skip live history enumeration until a pinned host connects', async t => {
  for (const mode of ['unpinned', 'disconnected', 'connected']) {
    let scans = 0
    const liveSessionsById = new Proxy({}, { ownKeys() { scans++; return [] } })
    const ui = setup({
      props: { liveSessionsById },
      ...(mode === 'unpinned' ? { pinnedHosts: [] } : {}),
      ...(mode === 'disconnected' ? { hostStates: { [hostId]: { phase: 'disconnected', connected: false } },
        savedUi: { hosts: { [hostId]: { connectionIntent: 'disconnect' } } } } : {}),
    })
    t.after(ui.dispose)
    await ui.settle()
    assert.equal(scans > 0, mode === 'connected', mode)
  }
})

function inputEvent(extra = {}) {
  const element = { focus() {}, getBoundingClientRect: () => ({ left: 10, right: 29, bottom: 31 }) }
  return {
    clientX: 72, clientY: 85, currentTarget: element, target: element,
    preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true }, ...extra,
  }
}

const find = (nodes, predicate) => {
  const node = nodes.find(predicate)
  assert.ok(node, 'expected rendered control')
  return node
}
const row = (nodes, title) => find(nodes, node => node.props.role === 'treeitem' && node.props.title === title)
const menu = (nodes) => find(nodes, node => node.type === 'host-menu').props

test('hydrated fixed workspace opens the same portal menu from pointer, keyboard and hover controls', async () => {
  let closedOtherMenus = 0
  const app = setup({ props: { onRemoteMenuOpen: () => { closedOtherMenus += 1 } } })
  let nodes = await app.settle()
  assert.equal(app.requests.filter(({ route }) => route === '/connect').length, 0)
  const workspaceRow = row(nodes, workspace.path)
  const mouse = inputEvent()
  workspaceRow.props.onContextMenu(mouse)
  assert.ok(mouse.prevented && mouse.stopped)
  nodes = app.render()
  assert.equal(menu(nodes).portal, true)
  assert.equal(menu(nodes).anchor, null)
  assert.deepEqual(menu(nodes).anchorPoint, { x: 72, y: 85 })
  assert.deepEqual(menu(nodes).items.map(item => item.id), ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'])
  menu(nodes).onClose()
  assert.equal(app.render().some(node => node.type === 'host-menu'), false)
  for (const keys of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
    const keyboard = inputEvent(keys)
    workspaceRow.props.onKeyDown(keyboard)
    assert.ok(keyboard.prevented && keyboard.stopped)
    assert.deepEqual(menu(app.render()).anchorPoint, { x: 10, y: 31 })
  }
  workspaceRow.props.onMouseEnter()
  nodes = app.render()
  const ellipsis = find(nodes, node => node.type === 'button' && node.props['aria-label'] === 'dsRemote.rowMenu')
  assert.equal(ellipsis.props.style.opacity, 1)
  ellipsis.props.onClick(inputEvent())
  assert.deepEqual(menu(app.render()).anchorPoint, { x: 10, y: 31 })
  assert.equal(closedOtherMenus, 4)
})

function select(nodes, action) { menu(nodes).onSelect(action) }

test('workspace rename opens the shared form and sends the edited title to its host', async () => {
  const app = setup({ respond: route => route === '/connect' ? { ok: true, state: connected } : { ok: true } })
  const nodes = await app.settle()
  row(nodes, workspace.path).props.onContextMenu(inputEvent())
  select(app.render(), 'workspaceRename')
  let editing = await app.settle()
  assert.equal(find(editing, node => node.type === 'host-modal').props.title, 'dialog.renameWorkspace')
  const title = find(editing, node => node.type === 'input' && node.props['aria-label'] === 'dialog.renameWorkspace')
  assert.equal(title.props.value, 'AnyWork')
  title.props.onChange({ target: { value: ' Localized title ' } })
  editing = app.render()
  find(editing, node => node.type === 'host-button' && node.props.children === 'dialog.confirm').props.onClick()
  await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/workspace/rename')?.body, { hostId, workspaceId: 'any', title: 'Localized title' })
})

function openSessionMenu(app, nodes) {
  row(nodes, workspace.path).props.onClick()
  row(app.render(), session.title).props.onContextMenu(inputEvent())
}

test('remote active session archive confirms once and undoes on the same host', async () => {
  const app = setup({ respond: (route, body) => {
    if (route === '/session/archive' && !body.stopActivity) return { ok: false, sessionActive: true, error: 'Active session' }
    if (route === '/connect') return { ok: true, state: connected }
    return { ok: true }
  } })
  openSessionMenu(app, await app.settle())
  select(app.render(), 'sessionArchive')
  let nodes = await app.settle()
  assert.equal(find(nodes, node => node.type === 'host-modal').props.title, 'dsRemote.archiveActiveTitle')
  assert.deepEqual(app.requests.filter(({ route }) => route === '/session/archive').map(({ body }) => body), [{ hostId, sessionId: 's1' }])
  find(nodes, node => node.type === 'host-button' && node.props.children === 'dsRemote.archiveActiveConfirm').props.onClick()
  nodes = await app.settle()
  assert.deepEqual(app.requests.filter(({ route }) => route === '/session/archive').map(({ body }) => body), [{ hostId, sessionId: 's1' }, { hostId, sessionId: 's1', stopActivity: true }])
  find(nodes, node => node.type === 'button' && node.props.children === 'dsRemote.undo').props.onClick()
  await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/session/unarchive')?.body, { hostId, sessionId: 's1' })
})

const gitProject = {
  key: '/remote/repo/.git', isGit: true, title: 'Repo', mainPath: '/remote/repo', history: [], flatSessions: [],
  worktrees: [{ path: '/remote/repo-feature', workspaceId: 'feature', title: 'Feature', branch: 'feature', isMain: false, exists: true, sessions: [] }],
}
const gitState = { ...connected, projects: [gitProject], actions: { ...connected.actions, worktreeBranches: true, worktreeCreate: true, worktreeRemove: true } }
const button = (nodes, label) => find(nodes, node => node.type === 'host-button' && node.props.children === label)

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants)
  if (!React.isValidElement(node)) return []
  if (typeof node.type === 'function') return descendants(node.type(node.props))
  return [node, ...descendants(node.props.children)]
}

function assertFolderBadge(container, iconName) {
  const children = descendants(container)
  assert.ok(children.some(node => node.type === 'host-icon' && node.props.name === iconName), iconName)
  const badge = find(children, node => node.props['data-remote-badge'] === 'true')
  const iconAncestor = container.props.children[0]
  const wrapper = iconAncestor.props.children
  assert.notEqual(container.props.style?.overflow, 'hidden')
  assert.notEqual(iconAncestor.props.style?.overflow, 'hidden')
  assert.notEqual(wrapper.props.style?.overflow, 'hidden')
  assert.equal(badge.props['aria-hidden'], 'true')
  assert.equal(badge.props.style.width, 12)
  assert.equal(badge.props.style.height, 12)
  const shapes = descendants(badge)
  assert.ok(shapes.some(node => node.type === 'circle' && node.props.fill === '#fff' && node.props.stroke === 'currentColor'))
  assert.ok(shapes.some(node => node.type === 'ellipse' && node.props.stroke === 'currentColor'))
  assert.ok(shapes.some(node => node.type === 'line' && node.props.stroke === 'currentColor'))
}

test('fixed remote folder rows retain globe badges through toggles and filtering', async t => {
  const acp = { backend: 'acp', workspaceId: 'acp1', title: 'Remote ACP', path: '/remote/acp' }
  const git = { ...gitProject, history: [{ ...session, sessionId: 'history' }] }
  const state = { ...connected, projects: [git, project], workspaces: [workspace, acp], ungrouped: [{ ...session, sessionId: 'ungrouped', title: 'Loose' }] }
  const app = setup({ hostStates: { [hostId]: state }, pinnedHosts: [{ hostId, name: 'MBP', collapsed: false, includeNonHarness: true }] })
  t.after(() => app.dispose())
  let nodes = await app.settle()
  for (const title of [git.mainPath, workspace.path, acp.path, 'section.ungrouped']) {
    assertFolderBadge(row(nodes, title), 'folderClose')
    row(nodes, title).props.onClick()
    nodes = app.render()
    assertFolderBadge(row(nodes, title), 'folderOpen')
    row(nodes, title).props.onClick()
    nodes = app.render()
    assertFolderBadge(row(nodes, title), 'folderClose')
  }
  row(nodes, git.mainPath).props.onClick()
  nodes = app.render()
  for (const [title, iconName] of [['/remote/repo-feature', 'branch'], ['history.label', 'clock']]) {
    const children = descendants(row(nodes, title))
    assert.ok(children.some(node => node.type === 'host-icon' && node.props.name === iconName))
    assert.equal(children.some(node => node.props['data-remote-badge'] !== undefined), false)
  }
  const filtered = setup({ hostStates: { [hostId]: state }, props: { searchQuery: 'Loose' } })
  t.after(() => filtered.dispose())
  assertFolderBadge(row(await filtered.settle(), 'section.ungrouped'), 'folderOpen')
  const flat = setup({ hostStates: { [hostId]: { ...connected, treeMode: 'flat', projects: undefined } } })
  t.after(() => flat.dispose())
  let flatNodes = await flat.settle()
  assertFolderBadge(row(flatNodes, workspace.path), 'folderClose')
  row(flatNodes, workspace.path).props.onClick()
  flatNodes = flat.render()
  assertFolderBadge(row(flatNodes, workspace.path), 'folderOpen')
  row(flatNodes, workspace.path).props.onClick()
  assertFolderBadge(row(flat.render(), workspace.path), 'folderClose')

  const running = { ...session, running: true }
  const runningGit = { ...gitProject, worktrees: [{ ...gitProject.worktrees[0], sessions: [running] }] }
  const runningProject = { ...project, flatSessions: [running] }
  const runningApp = setup({ hostStates: { [hostId]: { ...connected, projects: [runningGit, runningProject] } } })
  t.after(() => runningApp.dispose())
  const runningNodes = await runningApp.settle()
  for (const title of [runningGit.mainPath, workspace.path]) {
    const runningRow = row(runningNodes, title)
    assertFolderBadge(runningRow, 'folderClose')
    assert.equal(runningRow.props.children[0].props.style.color, 'var(--dsw-alias-state-business-primary, #4176e6)')
    const circle = find(descendants(runningRow), node => node.type === 'circle' && node.props.stroke === 'currentColor')
    assert.equal(circle.props.fill, '#fff')
    assert.equal(circle.props.stroke, 'currentColor')
  }
})
const fullTier1 = {
  ...gitState, projects: [project, gitProject],
  actions: {
    ...gitState.actions, acpSessionCreate: true, workspaceUnarchive: true,
    sessionPin: true, sessionFork: true, sessionUnarchive: true,
  },
}

function openMenu(app, title) {
  row(app.render(), title).props.onContextMenu(inputEvent())
  return menu(app.render())
}

test('T-30 route discovery accepts the advertised Tier 1 routes on a failed host listing', async () => {
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts: response => ({ ...response, ok: false, available: false, code: 'REMOTE_CALL_FAILED' }),
  })
  await app.settle()
  const workspaceMenu = openMenu(app, workspace.path).items.map(({ id }) => id)
  const gitMenu = openMenu(app, gitProject.mainPath).items.map(({ id }) => id)
  assert.deepEqual({ workspaceMenu, gitMenu }, {
    workspaceMenu: ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'],
    gitMenu: ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'],
  })
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts'])
})

test('T-30 route discovery repairs a failed initial GET after connect without blocking the Tier 1 menu', async () => {
  const probe = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    respondHosts: response => {
      if (++hostReads === 1) throw new TypeError('Failed to fetch')
      return probe.promise.then(() => ({ ...response, states: { [hostId]: fullTier1 } }))
    },
    respond(route) {
      assert.equal(route, '/connect')
      return { ok: true, state: fullTier1 }
    },
  })
  await app.settle()
  find(app.render(), node => node.type === 'button' && node.props.children === 'dsRemote.connect').props.onClick(inputEvent())
  await app.settle()
  assert.deepEqual(openMenu(app, workspace.path).items.map(({ id }) => id), ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts', '/connect', '/hosts'])
  probe.resolve()
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  assert.equal(hostReads, 2)
})

test('T-30 route discovery adopts valid picker advertisements and retains them through unreadable replies', async () => {
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts(response) {
      switch (++hostReads) {
        case 1: return { ...response, supportedRoutes: [] }
        case 2: return new Response(JSON.stringify(response), { status: 404 })
        case 3: return { ...response, supportedRoutes: [prefix + '/session/create', 123] }
        case 4: return { ...response, ok: false, supportedRoutes: undefined }
        case 5: throw new DOMException('Request aborted', 'AbortError')
        default: return { ...response, supportedRoutes: undefined, states: {} }
      }
    },
  })
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath'])
  for (let attempt = 0; attempt < 5; attempt++) {
    find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
    await app.settle()
    assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  }
  assert.equal(hostReads, 6)
})

test('T-34 concurrent host reads keep the newer advertised route list', async () => {
  const older = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts(response) {
      if (++hostReads === 1) return older.promise.then(() => response)
      return { ...response, supportedRoutes: response.supportedRoutes.filter(route => route !== prefix + '/worktree/create') }
    },
  })
  app.render()
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  assert.equal(hostReads, 2)
  older.resolve()
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'workspaceRename', 'workspaceArchive'])
})

test('T-34 concurrent host reads accept a valid list after a newer reply without routes', async () => {
  const older = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts(response) {
      if (++hostReads === 1) {
        return older.promise.then(() => ({ ...response, supportedRoutes: response.supportedRoutes.filter(route => route !== prefix + '/worktree/create') }))
      }
      return { ...response, supportedRoutes: undefined }
    },
  })
  app.render()
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  assert.equal(hostReads, 2)
  older.resolve()
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'workspaceRename', 'workspaceArchive'])
})

test('T-37 older valid routes supersede a newer legacy reply', async () => {
  const older = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
    respondHosts(response) {
      switch (++hostReads) {
        case 1: return { ...response, supportedRoutes: [123] }
        case 2: return older.promise.then(() => response)
        default: return { ...response, supportedRoutes: undefined }
      }
    },
  })
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath'])
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  assert.deepEqual(menu(app.render()).items.map(({ id }) => id), ['copyPath', 'restartRequired'])
  assert.equal(hostReads, 3)

  older.resolve()
  await app.settle()
  assert.deepEqual(menu(app.render()).items.map(({ id }) => id), ['copyPath'])
})

test('T-34 dirty host fields cannot replace a valid route list', async () => {
  const invalidLists = [[''], [' '], ['worktree/create']]
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts(response) {
      return hostReads++ === 0 ? response : { ...response, supportedRoutes: invalidLists[hostReads - 2] }
    },
  })
  await app.settle()
  const menus = []
  for (const invalidList of invalidLists) {
    find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
    await app.settle()
    menus.push([invalidList, openMenu(app, gitProject.mainPath).items.map(({ id }) => id)])
  }
  assert.equal(hostReads, 4)
  assert.deepEqual(menus, invalidLists.map(list => [list, ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive']]))
})

test('T-34 dirty host fields cannot establish legacy route discovery', async () => {
  const invalidHosts = [{}, { hostId: ' ' }, { hostId: 7 }]
  const menus = []
  for (const host of invalidHosts) {
    const app = setup({
      routes: null, hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
      respondHosts: response => ({ ...response, hosts: [host] }),
    })
    await app.settle()
    menus.push([host, openMenu(app, gitProject.mainPath).items.map(({ id }) => id)])
    await app.settle()
  }
  assert.deepEqual(menus, invalidHosts.map(host => [host, ['copyPath']]))
})

test('T-37 host discovery filters null and malformed entries before rendering', async () => {
  let hostReads = 0
  const validHost = { hostId: 'studio', name: 'Studio', online: false }
  const app = setup({
    hostStates: {},
    respondHosts: response => ({
      ...response,
      hosts: ++hostReads <= 2 ? [null] : [null, {}, { hostId: ' ' }, { hostId: 7 }, [], validHost],
    }),
  })
  const openPicker = () => find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  const hostMenu = openMenu(app, 'Remote-MBP')
  assert.ok(hostMenu.items.some(({ id }) => id === 'connect'))
  hostMenu.onClose()

  openPicker()
  let nodes = await app.settle()
  find(nodes, node => node.props.children === 'dsRemote.noHosts')
  find(nodes, node => node.type === 'button' && node.props['aria-label'] === 'dialog.cancel').props.onClick()

  openPicker()
  nodes = await app.settle()
  const addButtons = nodes.filter(node => node.type === 'button' && node.props.children === 'dsRemote.add')
  assert.equal(addButtons.length, 1)
  addButtons[0].props.onClick()
  row(await app.settle(), 'Remote-Studio')
})

test('T-39 host picker skips invalid display fields and adds a valid host from the same response', async () => {
  const validHost = { hostId: 'studio', name: 'Studio', online: false }
  const app = setup({
    hostStates: {},
    respondHosts: response => ({
      ...response,
      hosts: [
        { hostId: 'bad', name: {}, online: false },
        { hostId: 'bad-platform', name: 'Invalid platform', platform: {}, online: false },
        validHost,
      ],
    }),
  })

  const initialNodes = await app.settle()
  find(initialNodes, node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  const nodes = await app.settle()
  find(nodes, node => node.type === 'span' && Array.isArray(node.props.children) && node.props.children.includes(validHost.name))
  const addButtons = nodes.filter(node => node.type === 'button' && node.props.children === 'dsRemote.add')
  assert.equal(addButtons.length, 1)
  addButtons[0].props.onClick()
  row(await app.settle(), 'Remote-Studio')
})

test('T-30 route discovery probes after mounting a connected snapshot with actions but no routes', async () => {
  const probe = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: fullTier1 },
    respondHosts(response) {
      const { supportedRoutes, ...withoutRoutes } = response
      if (++hostReads === 1) return withoutRoutes
      return probe.promise.then(() => ({ ...withoutRoutes, supportedRoutes: supportedRoutes.filter(route => route !== prefix + '/worktree/create') }))
    },
  })
  await app.settle()
  assert.equal(hostReads, 2, 'mount hydration starts the probe before opening a menu')
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  probe.resolve()
  await app.settle()
  assert.deepEqual(menu(app.render()).items.map(({ id }) => id), ['copyPath', 'workspaceRename', 'workspaceArchive'])
  assert.equal(hostReads, 2)
})

test('T-30 route discovery retries from the menu and deduplicates concurrent probes', async () => {
  const probe = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    routes: null, hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
    respondHosts(response) {
      if (++hostReads === 1) return { ...response, ok: false }
      if (hostReads === 2) return probe.promise
      return response
    },
  })
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath'])
  assert.deepEqual(openMenu(app, workspace.path).items.map(({ id }) => id), ['sessionCreate', 'copyPath'])
  assert.equal(hostReads, 2)
  probe.reject(new DOMException('Request aborted', 'AbortError'))
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath'])
  await app.settle()
  assert.equal(hostReads, 3)
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'restartRequired'])
})

test('remote worktree create loads remote branches and accepts a manually entered location', async () => {
  const app = setup({ hostStates: { [hostId]: gitState }, respond: (route) => {
    if (route === '/worktree/branches') return { ok: true, branches: [{ name: 'main', kind: 'local', isCurrent: true }, { name: 'upstream/topic', kind: 'remote' }] }
    if (route === '/worktree/create') return { ok: true, worktreePath: '/other/repo-topic', workspaceWarning: 'Cannot register' }
    return { ok: true, state: gitState }
  } })
  row(await app.settle(), gitProject.mainPath).props.onContextMenu(inputEvent())
  select(app.render(), 'worktreeCreate')
  let nodes = await app.settle()
  assert.equal(find(nodes, node => node.type === 'host-modal').props.className, 'wtg-worktree-modal')
  assert.deepEqual(app.requests.find(({ route }) => route === '/worktree/branches')?.body, { hostId, repoPath: '/remote/repo' })
  assert.equal(nodes.some(node => node.props['aria-label'] === 'worktree.chooseLocation'), false)
  find(nodes, node => node.type === 'select' && node.props['aria-label'] === 'worktree.fromBranch').props.onChange({ target: { value: 'upstream/topic' } })
  nodes = app.render()
  find(nodes, node => node.props['aria-label'] === 'worktree.location').props.onChange({ target: { value: '/other' } })
  button(app.render(), 'worktree.createAction').props.onClick()
  nodes = await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/worktree/create')?.body, {
    hostId, repoPath: '/remote/repo', branch: 'topic', createBranch: true, baseRef: 'upstream/topic', targetPath: '/other/repo-topic',
  })
  assert.ok(nodes.some(node => node.props.children === 'worktree.workspaceWarning'))
})

test('remote worktree removal sends force only after the user confirms a dirty worktree', async () => {
  const app = setup({ hostStates: { [hostId]: gitState }, respond: (route, body) => {
    if (route === '/worktree/remove' && !body.force) return { ok: false, needsForce: true, error: 'Dirty' }
    return { ok: true, state: gitState }
  } })
  row(await app.settle(), gitProject.mainPath).props.onClick()
  row(app.render(), gitProject.worktrees[0].path).props.onContextMenu(inputEvent())
  select(app.render(), 'worktreeRemove')
  button(await app.settle(), 'dialog.confirm').props.onClick()
  const nodes = await app.settle()
  assert.deepEqual(app.requests.filter(({ route }) => route === '/worktree/remove').map(({ body }) => body), [{ hostId, path: '/remote/repo-feature' }])
  button(nodes, 'worktree.forceRemove').props.onClick()
  await app.settle()
  assert.deepEqual(app.requests.filter(({ route }) => route === '/worktree/remove').map(({ body }) => body), [
    { hostId, path: '/remote/repo-feature' }, { hostId, path: '/remote/repo-feature', force: true },
  ])
})

test('remote new session deduplicates same-row clicks and reports binding failure without opening locally', async () => {
  let finishCreate
  const receipt = new Promise(resolve => { finishCreate = resolve })
  const app = setup({ props: { activeSessionId: session.sessionId }, respond: (route) => {
    if (route === '/session/create') return receipt
    return { ok: true, state: connected }
  } })
  let nodes = await app.settle()
  const create = find(nodes, node => node.type === 'button' && node.props['aria-label'] === 'menu.newSession')
  create.props.onClick(inputEvent())
  create.props.onClick(inputEvent())
  finishCreate({ ok: true, sessionId: 'new', nativeRouting: false, bindingError: 'Native binding failed', reusedBlank: false })
  nodes = await app.settle()
  assert.deepEqual(app.requests.filter(({ route }) => route === '/session/create').map(({ body }) => body), [
    { hostId, workspaceId: 'any', backend: 'harness', reuseBlank: true, currentSessionId: 's1' },
  ])
  assert.equal(app.nativeOpens.length, 0)
  assert.ok(nodes.some(node => node.props.role === 'alert'))
  assert.ok(nodes.some(node => node.props.children === 'Native binding failed'))
  find(nodes, node => node.props['aria-label'] === 'dsRemote.dismiss').props.onClick()
  assert.equal(app.render().some(node => node.props.role === 'alert'), false)
})

test('an uncertain HTTP 200 write refreshes once and surfaces the server error', async () => {
  const sessionError = 'Remote session create receipt was lost'
  for (const uncertainOutcome of [true, false]) {
    const app = setup({ respond: route => route === '/connect'
      ? { ok: true, state: connected }
      : { ok: false, error: sessionError, ...(uncertainOutcome ? { uncertainOutcome } : {}) },
    })
    const nodes = await app.settle()
    find(nodes, node => node.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
    const updated = await app.settle()
    assert.ok(updated.some(node => node.props.children === sessionError))
    assert.deepEqual(app.requests.slice(1).map(({ route, body }) => [route, body.hostId]), [
      ['/session/create', hostId], ...(uncertainOutcome ? [['/connect', hostId]] : []),
    ])
    assert.equal(app.nativeOpens.length, 0)
  }
})

test('opening an existing remote session passes its timestamp', async t => {
  const app = setup({ respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true } : { ok: true } })
  t.after(() => app.dispose())
  row(await app.settle(), workspace.path).props.onClick()
  row(app.render(), session.title).props.onClick()
  await app.settle()
  assert.equal(app.nativeOpens[0]?.updatedAt, 10)
})

test('new sessions receive creation time while reused blanks retain their time', async t => {
  for (const reusedBlank of [false, true]) {
    const state = { ...connected, projects: [{ ...project, flatSessions: [{ ...session, blank: true }] }] }
    let snapshot = { ids: [], byId: {} }
    const projector = createRemoteSessionProjector()
    t.after(() => projector.dispose())
    const props = { onOpenNativeRemoteSession: target => { projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle }); props.activeSessionId = target.sessionId; props.opened = target } }
    const svc = { list: { getSnapshot: () => snapshot, set: next => { snapshot = next; props.liveSessionsById = next.byId } } }
    const app = setup({ props, hostStates: { [hostId]: state }, respond: route => route === '/session/create' ? { ok: true, sessionId: reusedBlank ? 's1' : 'new', reusedBlank, nativeRouting: true } : { ok: true } })
    t.after(() => app.dispose())
    const nodes = await app.settle()
    find(nodes, node => node.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
    await app.settle()
    assert.equal(props.opened?.sessionId, reusedBlank ? 's1' : 'new')
    if (reusedBlank) assert.equal(props.opened.updatedAt, 10)
    else assert.ok(Number.isFinite(props.opened.updatedAt))
    assert.equal(snapshot.byId[props.opened.sessionId].updatedAt, props.opened.updatedAt)
    assert.equal(row(app.render(), reusedBlank ? session.title : 'dsRemote.newSession').props['aria-selected'], true)
  }
})

test('reused existing blank remains visible when binding fails', async t => {
  const blank = { ...session, blank: true }
  const state = { ...connected, projects: [{ ...project, flatSessions: [blank] }] }
  const app = setup({ hostStates: { [hostId]: state }, respond: route => route === '/session/create' ? { ok: true, sessionId: 's1', reusedBlank: true, nativeRouting: false, bindingError: 'bind failed' } : { ok: true } })
  t.after(() => app.dispose())
  find(await app.settle(), n => n.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
  const nodes = await app.settle()
  assert.equal(row(nodes, session.title).props['aria-selected'], false)
  assert.equal(app.nativeOpens.length, 0)
  assert.ok(nodes.some(n => n.props.children === 'bind failed'))
})

test('reused missing blank is immediately visible even when binding fails', async t => {
  for (const nativeRouting of [true, false]) {
    const props = { onOpenNativeRemoteSession: target => { props.activeSessionId = target.sessionId; props.opened = target } }
    const app = setup({ props, respond: route => route === '/session/create' ? { ok: true, sessionId: 'missing', reusedBlank: true, nativeRouting } : { ok: true } })
    t.after(() => app.dispose())
    find(await app.settle(), n => n.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
    const nodes = await app.settle()
    assert.ok(nodes.some(n => n.props.role === 'treeitem' && n.props.title === 'dsRemote.newSession'))
    if (nativeRouting) assert.equal(props.opened.updatedAt, undefined)
    else assert.equal(app.nativeOpens.length, 0)
  }
})

test('missing reused blank projects without a timestamp and remains selected after live overlay', async t => {
  let snapshot = { ids: [], byId: {} }
  const projector = createRemoteSessionProjector()
  t.after(() => projector.dispose())
  const props = { onOpenNativeRemoteSession: target => {
    props.opened = target
    projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle })
    props.activeSessionId = target.sessionId
  } }
  const svc = { list: { getSnapshot: () => snapshot, set: next => { snapshot = next; props.liveSessionsById = next.byId } } }
  const app = setup({ props, respond: route => route === '/session/create'
    ? { ok: true, sessionId: 'reused', reusedBlank: true, nativeRouting: true } : { ok: true } })
  t.after(() => app.dispose())
  find(await app.settle(), n => n.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
  await app.settle()
  const nodes = app.render()
  assert.equal(props.opened.blank, true)
  assert.equal(props.opened.updatedAt, undefined)
  assert.equal(snapshot.byId.reused.blank, true)
  assert.equal(snapshot.byId.reused.updatedAt, undefined)
  const sessions = nodes.filter(n => n.props.role === 'treeitem' && ['s1', 'reused'].includes(n.props['data-session-id']))
  assert.deepEqual(sessions.map(n => n.props['data-session-id']), ['s1', 'reused'])
  assert.equal(sessions[1].props['aria-selected'], true)
})

test('fork projection does not feed source time or running state into the refreshed tree', async t => {
  const sourceRow = { ...session, running: true, updatedAt: 2000 }
  const fork = { sessionId: 'forked', title: 'Forked', blank: false, running: false, updatedAt: 1000, origin: 'fork', parentSessionId: 's1' }
  const state = { ...connected, actions: { ...connected.actions, sessionFork: true }, projects: [{ ...project, flatSessions: [sourceRow] }] }
  const middle = { ...session, sessionId: 'middle', title: 'Middle', updatedAt: 1500 }
  const refreshed = { ...state, projects: [{ ...project, flatSessions: [sourceRow, middle, fork] }] }
  let snapshot = { ids: [], byId: {} }
  const projector = createRemoteSessionProjector()
  t.after(() => projector.dispose())
  const props = { onOpenNativeRemoteSession: target => {
    props.opened = target
    projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle })
    props.activeSessionId = target.sessionId
  } }
  const svc = { list: { getSnapshot: () => snapshot, set: next => { snapshot = next; props.liveSessionsById = next.byId } } }
  const app = setup({ props, hostStates: { [hostId]: state }, respond: route => route === '/session/fork'
    ? { ok: true, sessionId: 'forked', nativeRouting: true } : route === '/connect' ? { ok: true, state: refreshed } : { ok: true } })
  t.after(() => app.dispose())
  openSessionMenu(app, await app.settle()); select(app.render(), 'sessionFork')
  await app.settle(); const nodes = app.render()
  assert.equal(props.opened.updatedAt, undefined)
  assert.equal(props.opened.running, false)
  assert.equal(snapshot.byId.forked.updatedAt, undefined)
  assert.equal(snapshot.byId.forked.running, false)
  const sessions = nodes.filter(n => n.props.role === 'treeitem' && ['s1', 'middle', 'forked'].includes(n.props['data-session-id']))
  assert.deepEqual(sessions.map(n => n.props['data-session-id']), ['s1', 'middle', 'forked'])
  assert.equal(sessions[2].props['aria-selected'], true)
})

test('click projects running state into host and returns it to sorted selected rows', async t => {
  const rows = [{ ...session, sessionId: 'run', title: 'Run', running: true, updatedAt: 1000 }, { ...session, sessionId: 'new', title: 'New', updatedAt: 2000 }]
  const state = { ...connected, projects: [{ ...project, flatSessions: rows }] }
  let snapshot = { ids: [], byId: {} }
  const scopes = new Map()
  const svc = { scopes, list: { getSnapshot: () => snapshot, set: value => { snapshot = value; props.liveSessionsById = value.byId } }, projectList() { snapshot = { ids: [], byId: {} } } }
  const projector = createRemoteSessionProjector()
  t.after(() => projector.dispose())
  const props = { onOpenNativeRemoteSession: target => { projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle, cwd: target.workspacePath }); props.activeSessionId = target.sessionId } }
  const app = setup({ hostStates: { [hostId]: state }, props, respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true } : { ok: true } })
  t.after(() => app.dispose())
  row(await app.settle(), workspace.path).props.onClick()
  row(app.render(), 'Run').props.onClick()
  await app.settle(); let nodes = app.render()
  assert.equal(snapshot.byId.run.running, true)
  assert.deepEqual(nodes.filter(n => n.props.role === 'treeitem' && ['Run', 'New'].includes(n.props.title)).map(n => n.props.title), ['Run', 'New'])
  assert.equal(row(nodes, 'Run').props['aria-selected'], true)
  scopes.set('run', { session: { getSnapshot: () => ({ running: false, blank: false }) } })
  svc.projectList(); props.liveSessionsById = snapshot.byId
  await app.settle(); nodes = app.render()
  assert.deepEqual(nodes.filter(n => n.props.role === 'treeitem' && ['Run', 'New'].includes(n.props.title)).map(n => n.props.title), ['New', 'Run'])
})

for (const initial of [false, true]) test('reopening after remote running transition from ' + initial + ' preserves sorting and selection through projection', async t => {
  const old = { ...session, sessionId: 'old', title: 'Old', running: initial, updatedAt: 1000 }
  const newer = { ...session, sessionId: 'new', title: 'New', updatedAt: 2000 }
  let remote = { ...connected, projects: [{ ...project, flatSessions: [old, newer] }] }
  let snapshot = { ids: [], byId: {} }
  const projector = createRemoteSessionProjector()
  t.after(() => projector.dispose())
  const props = { onOpenNativeRemoteSession: target => {
    props.opened = target
    projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle })
    props.activeSessionId = target.sessionId
  } }
  const svc = { scopes: new Map(), list: { getSnapshot: () => snapshot, set: value => { snapshot = value; props.liveSessionsById = value.byId } } }
  const app = setup({ hostStates: { [hostId]: remote }, props, respond: route => route === '/connect'
    ? { ok: true, state: remote } : route === '/session/bind' ? { ok: true, nativeRouting: true } : { ok: true } })
  t.after(() => app.dispose())
  row(await app.settle(), workspace.path).props.onClick()
  row(app.render(), 'Old').props.onClick(); await app.settle()
  for (const running of [!initial]) {
    remote = { ...remote, projects: [{ ...project, flatSessions: [{ ...old, running }, newer] }] }
    row(app.render(), 'Remote-MBP').props.onContextMenu(inputEvent()); select(app.render(), 'refresh')
    await app.settle()
    assert.equal(props.liveSessionsById, snapshot.byId)
    assert.deepEqual(app.render().filter(n => n.props.role === 'treeitem' && ['Old', 'New'].includes(n.props.title)).map(n => n.props.title), running ? ['Old', 'New'] : ['New', 'Old'])
    row(app.render(), 'Old').props.onClick(); await app.settle()
    const nodes = app.render()
    assert.equal(props.opened.running, running)
    assert.equal(snapshot.byId.old.running, running)
    assert.deepEqual(nodes.filter(n => n.props.role === 'treeitem' && ['Old', 'New'].includes(n.props.title)).map(n => n.props.title), running ? ['Old', 'New'] : ['New', 'Old'])
    assert.equal(row(nodes, 'Old').props['aria-selected'], true)
  }
})

test('clicking idle and missing-time rows retains order and selection through host projection', async t => {
  for (const clicked of ['Old', 'No time']) {
    const rows = [
      { ...session, sessionId: 'pin', title: 'Pinned', pinned: true, updatedAt: 10 },
      { ...session, sessionId: 'run', title: 'Running', running: true, updatedAt: 20 },
      { ...session, sessionId: 'new', title: 'New', updatedAt: 2000 },
      { ...session, sessionId: 'old', title: 'Old', updatedAt: 1000, lastActivityAt: 1000 },
      { ...session, sessionId: 'none', title: 'No time', updatedAt: undefined },
    ]
    let snapshot = { ids: [], byId: {} }
    const projector = createRemoteSessionProjector()
    t.after(() => projector.dispose())
    const props = { onOpenNativeRemoteSession: target => { projector.prepareForNativeOpen(svc, target.sessionId, { ...target, title: target.sessionTitle }); props.activeSessionId = target.sessionId } }
    const svc = { list: { getSnapshot: () => snapshot, set: next => { snapshot = next; props.liveSessionsById = next.byId } } }
    const app = setup({ hostStates: { [hostId]: { ...connected, projects: [{ ...project, flatSessions: rows }] } }, props, respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true } : { ok: true } })
    t.after(() => app.dispose())
    row(await app.settle(), workspace.path).props.onClick()
    row(app.render(), clicked).props.onClick(); await app.settle()
    const nodes = app.render()
    assert.deepEqual(nodes.filter(n => n.props.role === 'treeitem' && rows.some(r => r.title === n.props.title)).map(n => n.props.title), ['Pinned', 'Running', 'New', 'Old', 'No time'])
    assert.equal(row(nodes, clicked).props['aria-selected'], true)
    assert.equal(snapshot.byId[clicked === 'Old' ? 'old' : 'none'].updatedAt, clicked === 'Old' ? 1000 : undefined)
    if (clicked === 'Old') {
      snapshot.byId.old.updatedAt = 3000
      row(app.render(), 'Old').props.onClick(); await app.settle()
      assert.equal(snapshot.byId.old.updatedAt, 3000)
    }
  }
})

test('session menu toggles pinning and only opens a fork with native routing', async () => {
  const state = { ...connected, projects: [{ ...project, flatSessions: [{ ...session, running: true }] }], actions: { ...connected.actions, sessionPin: true, sessionFork: true } }
  const app = setup({ hostStates: { [hostId]: state }, respond: (route) => {
    if (route === '/session/fork') return { ok: true, sessionId: 'forked', nativeRouting: true }
    if (route === '/connect') return { ok: true, state: { ...state, pinnedSessionIds: ['s1'] } }
    return { ok: true }
  } })
  openSessionMenu(app, await app.settle())
  select(app.render(), 'sessionPin')
  let nodes = await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/session/pin')?.body, { hostId, sessionId: 's1', pinned: true })
  row(nodes, session.title).props.onContextMenu(inputEvent())
  nodes = app.render()
  assert.ok(menu(nodes).items.some(item => item.id === 'sessionUnpin'))
  select(nodes, 'sessionFork')
  await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/session/fork')?.body, { hostId, sessionId: 's1' })
  assert.equal(app.nativeOpens[0]?.sessionId, 'forked')
  assert.equal(app.nativeOpens[0]?.updatedAt, undefined)
  assert.equal(app.nativeOpens[0]?.running, false)
  assert.equal(app.nativeOpens[0]?.hostId, hostId)
})

test('a pending automatic restore is reused and its late reply cannot undo explicit disconnect', async () => {
  let finishConnect
  const pending = new Promise(resolve => { finishConnect = resolve })
  const app = setup({ hostStates: {}, respond: route => route === '/connect' ? pending : { ok: true } })
  row(app.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  const connect = menu(app.render()).onSelect
  await app.settle()
  assert.equal(app.requests.filter(({ route }) => route === '/connect').length, 1)
  connect('connect')
  assert.equal(app.requests.filter(({ route }) => route === '/connect').length, 1)
  row(app.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(app.render(), 'disconnect')
  finishConnect({ ok: true, state: connected })
  await app.settle()
  assert.equal(app.requests.filter(({ route }) => route === '/disconnect').length, 1)
  const saved = JSON.parse(app.storage.get('dsh-worktree-groups:ds-remote-ui:v1'))
  assert.equal(saved.hosts[hostId].connectionIntent, 'disconnect')
  const reopened = setup({ savedUi: saved })
  const afterReload = await reopened.settle()
  assert.equal(afterReload.some(node => node.props.title === workspace.path), false)
  assert.equal(reopened.requests.filter(({ route }) => route === '/connect').length, 0)
})

test('fixed remote session rows display pinned, pending, running and explicit completion states', async () => {
  const state = { ...connected, pinnedSessionIds: ['s1'], projects: [{
    ...project, flatSessions: [
      { ...session, running: true, pendingInteraction: 'approval', runningSubagents: 2 },
      { ...session, sessionId: 'running', title: 'Running', running: true },
      { ...session, sessionId: 'completed', title: 'Completed', completed: true },
      { ...session, sessionId: 'idle', title: 'Idle' },
    ],
  }] }
  const app = setup({ hostStates: { [hostId]: state } })
  row(await app.settle(), workspace.path).props.onClick()
  const nodes = app.render()
  assert.deepEqual(nodes.filter(node => node.type === 'host-state-dot').map(node => node.props.state), ['warning', 'ongoing', 'done', 'idle'])
  assert.ok(nodes.some(node => node.props.title === 'dsRemote.pinned'))
  assert.equal(find(nodes, node => node.props.title === 'a11y.subagents').props.children, 2)
})

test('advertised routes gate menu items and HTTP 404 stays distinct from business errors', async () => {
  const newHost = setup({ routes: [prefix + '/session/create'] })
  row(await newHost.settle(), workspace.path).props.onContextMenu(inputEvent())
  assert.deepEqual(menu(newHost.render()).items.map(({ id }) => id), ['sessionCreate', 'copyPath'])

  for (const scenario of [
    { response: new Response('<h1>404</h1>', { status: 404 }), key: 'dsRemote.restartRequired' },
    { response: { ok: false, error: 'Remote workspace rejected' }, key: 'Remote workspace rejected' },
  ]) {
    const app = setup({ respond: () => scenario.response })
    row(await app.settle(), workspace.path).props.onContextMenu(inputEvent())
    select(app.render(), 'workspaceRename')
    const editing = await app.settle()
    button(editing, 'dialog.confirm').props.onClick()
    const nodes = await app.settle()
    assert.ok(nodes.some(node => node.props.children === scenario.key))
    assert.ok(app.requests.some(({ route }) => route === '/workspace/rename'))
    assert.ok(row(nodes, workspace.path))
  }
})

test('a pinned host waiting for its server snapshot does not flash as disconnected', async () => {
  const app = setup()
  let nodes = app.render()
  const discovery = find(nodes, node => node.type === 'button' && node.props.children === 'dsRemote.loadingHosts')
  assert.equal(discovery.props.disabled, true)
  nodes = await app.settle()
  assert.ok(row(nodes, workspace.path))
  assert.equal(app.requests.filter(({ route }) => route === '/connect').length, 0)
})

test('entering full remote mode hides the fixed section after the host switch succeeds', async () => {
  const app = setup()
  row(await app.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(app.render(), 'switchFull')
  const nodes = await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/switch-full')?.body, { hostId })
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false)
})

test('copies paths from grouped AnyWork, Git projects and worktrees', async () => {
  const worktree = { path: '/remote/git', title: 'main', isMain: true, exists: true, sessions: [] }
  const git = { key: '/remote/git/.git', title: 'Git', isGit: true, repoPath: '/remote/git', worktrees: [worktree], history: [], flatSessions: [] }
  const app = setup({
    hostStates: { [hostId]: { ...connected, projects: [{ ...project, mainPath: undefined }, git] } },
  })
  let nodes = await app.settle()
  for (const [title, path] of [[workspace.title, workspace.path], [git.title, git.repoPath]]) {
    const container = find(nodes, node => node.props.role === 'treeitem' && [title, path].includes(node.props.title))
    container.props.onContextMenu(inputEvent())
    nodes = app.render()
    assert.ok(nodes.find(node => node.type === 'host-menu')?.props.items.some(({ id }) => id === 'copyPath'), title + ' has a copy path action')
    select(nodes, 'copyPath')
    nodes = await app.settle()
    assert.equal(app.clipboard.at(-1), path)
  }
  row(nodes, git.repoPath).props.onClick(inputEvent())
  nodes = app.render()
  const worktreeRow = nodes.filter((node) => node.props.role === 'treeitem' && node.props.title === worktree.path).at(-1)
  worktreeRow.props.onContextMenu(inputEvent())
  assert.ok(menu(app.render()).items.some(({ id }) => id === 'copyPath'))
})


test('legacy host menus retain available actions and show a dismissible restart notice', async () => {
  const worktree = { path: '/remote/git/wt', title: 'feature', isMain: false, exists: true, workspaceId: 'wt', sessions: [] }
  const git = { ...project, key: 'git', title: 'Git', isGit: true, mainPath: '/remote/git', worktrees: [worktree], flatSessions: [] }
  const legacy = { ...connected, projects: [project, git], actions: undefined }
  const recheck = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: legacy }, routes: null,
    respondHosts: response => ++hostReads === 1 ? response : recheck.promise.then(() => response),
  })
  let nodes = await app.settle()
  row(nodes, workspace.path).props.onClick()
  row(nodes, git.mainPath).props.onClick()
  for (const [title, actions] of [
    [workspace.path, ['sessionCreate', 'copyPath']], [git.mainPath, ['copyPath']],
    [worktree.path, ['sessionCreate', 'copyPath']], [session.title, ['copySessionId']],
  ]) {
    const container = row(app.render(), title)
    container.props.onContextMenu(inputEvent())
    const current = menu(app.render())
    assert.deepEqual(current.items.map(({ id }) => id), [...actions, 'restartRequired'])
    assert.equal(current.items.at(-1).label, 'dsRemote.restartActions')
    current.onClose()
    container.props.onMouseEnter()
    const visible = app.render().filter(node => node.props['aria-label'] === 'dsRemote.rowMenu' && node.props.style.opacity === 1)
    assert.equal(visible.length, 1, title + ' has a visible menu button')
    visible[0].props.onClick(inputEvent())
    assert.deepEqual(menu(app.render()).items.map(({ id }) => id), [...actions, 'restartRequired'])
    container.props.onMouseLeave()
    menu(app.render()).onClose()
  }
  row(app.render(), session.title).props.onContextMenu(inputEvent())
  select(app.render(), 'restartRequired')
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts', '/hosts'])
  assert.equal(app.render().some(node => node.props.children === 'dsRemote.restartRequired'), false)
  recheck.resolve()
  nodes = await app.settle()
  assert.ok(nodes.some(node => node.props.children === 'dsRemote.restartRequired'))
  find(nodes, node => node.props['aria-label'] === 'dsRemote.dismiss').props.onClick()
  assert.equal(app.render().some(node => node.props.children === 'dsRemote.restartRequired'), false)
})

test('T-30 route discovery restores the full menu when restart recheck finds an upgraded host', async () => {
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
    respondHosts(response) {
      if (++hostReads <= 2) {
        const { supportedRoutes, ...legacy } = response
        return legacy
      }
      return { ...response, states: { [hostId]: fullTier1 } }
    },
  })
  await app.settle()
  const legacyMenu = openMenu(app, gitProject.mainPath)
  assert.deepEqual(legacyMenu.items.map(({ id }) => id), ['copyPath', 'restartRequired'])
  legacyMenu.onSelect('restartRequired')
  assert.ok((await app.settle()).some(node => node.props.children === 'dsRemote.restartRequired'))
  openMenu(app, gitProject.mainPath).onSelect('restartRequired')
  const nodes = await app.settle()
  assert.equal(nodes.some(node => node.props.children === 'dsRemote.restartRequired'), false)
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(openMenu(app, workspace.path).items.map(({ id }) => id), ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts', '/hosts', '/hosts'])
})

test('T-34 restart recheck refreshes a connected host whose actions are missing', async () => {
  const refresh = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
    respondHosts(response) {
      if (++hostReads === 1) return { ...response, supportedRoutes: undefined }
      return response
    },
    respond(route, body) {
      assert.equal(route, '/connect')
      assert.equal(body.hostId, hostId)
      return refresh.promise
    },
  })
  await app.settle()
  const legacyMenu = openMenu(app, workspace.path)
  assert.deepEqual(legacyMenu.items.map(({ id }) => id), ['sessionCreate', 'copyPath', 'restartRequired'])
  legacyMenu.onSelect('restartRequired')
  await app.settle()
  assert.deepEqual({
    actions: openMenu(app, workspace.path).items.map(({ id }) => id),
    requests: app.requests.map(({ route }) => route),
  }, { actions: ['sessionCreate', 'copyPath'], requests: ['/hosts', '/hosts', '/connect'] })
  refresh.resolve({ ok: true, state: fullTier1 })
  await app.settle()
  assert.deepEqual(menu(app.render()).items.map(({ id }) => id), ['sessionCreate', 'copyPath', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts', '/hosts', '/connect'])
})

test('T-37 concurrent restart rechecks keep the newer host actions', async () => {
  const older = Promise.withResolvers()
  const newer = Promise.withResolvers()
  let hostReads = 0
  const app = setup({
    hostStates: { [hostId]: { ...fullTier1, actions: undefined } },
    respondHosts(response) {
      switch (++hostReads) {
        case 1: return { ...response, supportedRoutes: undefined }
        case 2: return older.promise.then(() => ({
          ...response,
          states: { [hostId]: { ...fullTier1, actions: { ...fullTier1.actions, worktreeCreate: false } } },
        }))
        case 3: return newer.promise.then(() => ({ ...response, states: { [hostId]: fullTier1 } }))
        default: throw new Error('Unexpected host read')
      }
    },
  })
  await app.settle()
  openMenu(app, gitProject.mainPath).onSelect('restartRequired')
  openMenu(app, gitProject.mainPath).onSelect('restartRequired')
  assert.equal(hostReads, 3)
  newer.resolve()
  await app.settle()
  assert.deepEqual(openMenu(app, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])

  older.resolve()
  await app.settle()
  assert.deepEqual(menu(app.render()).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
})

test('clicking a disconnected Harness conversation reconnects once and binds before opening', async () => {
  const disconnected = { ok: false, nativeRouting: false, code: 'REMOTE_CALL_FAILED', message: '目标远端主机未建立持久连接' }
  const rejected = { ok: false, nativeRouting: false, code: 'REMOTE_CALL_FAILED', message: '远端会话 ID 存在跨主机归属冲突，无法使用原生路由' }
  const notMember = { ok: false, nativeRouting: false, message: '目标主机没有此未归档的 Harness 会话' }
  const scenarios = [
    { initial: disconnected, bind: { ok: true, nativeRouting: true }, routes: ['/session/bind', '/connect', '/session/bind'], opens: 1 },
    { initial: disconnected, bind: disconnected, routes: ['/session/bind', '/connect', '/session/bind'], error: disconnected.message },
    { initial: disconnected, reconnect: { ok: false, message: 'Connection still unavailable' }, routes: ['/session/bind', '/connect'], error: 'Connection still unavailable' },
    { initial: disconnected, bind: rejected, routes: ['/session/bind', '/connect', '/session/bind'], error: rejected.message },
    ...[rejected, notMember].map(initial => ({ initial, routes: ['/session/bind'], error: initial.message })),
  ]
  for (const scenario of scenarios) {
    let binds = 0
    const app = setup({ respond: (route) => route === '/connect'
      ? scenario.reconnect ?? { ok: true, state: connected }
      : (++binds === 1 ? scenario.initial : scenario.bind) })
    row(await app.settle(), workspace.path).props.onClick()
    row(app.render(), session.title).props.onClick()
    const nodes = await app.settle()
    assert.deepEqual(app.requests.slice(1).map(({ route }) => route), scenario.routes)
    assert.ok(app.requests.slice(1).every(({ body }) => body.hostId === hostId))
    assert.deepEqual(app.nativeOpens.map(({ sessionId }) => sessionId), scenario.opens ? [session.sessionId] : [])
    if (scenario.error) assert.ok(nodes.some(node => node.props.children === scenario.error))
  }
})

test('rename queues a newer snapshot behind an in-flight refresh, including lost acknowledgments', async () => {
  const renamedWorkspace = { ...connected, workspaces: [{ ...workspace, title: 'Renamed' }], projects: [{ ...project, title: 'Renamed' }] }
  const renamedSession = { ...connected, projects: [{ ...project, flatSessions: [{ ...session, title: 'Renamed' }] }] }
  for (const [action, mutation, nextState] of [
    ['workspaceRename', '/workspace/rename', renamedWorkspace], ['sessionRename', '/session/rename', renamedSession],
  ]) {
    for (const outcome of ['success', 'network', 'malformed', 'unconfirmed']) {
      let finishOldRefresh
      let refreshes = 0
      const oldRefresh = new Promise(resolve => { finishOldRefresh = resolve })
      const app = setup({ respond: route => {
        if (route === '/connect') return ++refreshes === 1 ? oldRefresh : { ok: true, state: outcome === 'unconfirmed' ? connected : nextState }
        assert.equal(route, mutation)
        if (outcome === 'network' || outcome === 'unconfirmed') throw new TypeError('Network response was lost')
        if (outcome === 'malformed') return new Response('<h1>Malformed reply</h1>', { status: 502 })
        return { ok: true }
      } })
      row(await app.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
      select(app.render(), 'refresh')
      if (action === 'sessionRename') openSessionMenu(app, app.render())
      else row(app.render(), workspace.path).props.onContextMenu(inputEvent())
      select(app.render(), action)
      const editing = await app.settle()
      find(editing, node => node.type === 'input').props.onChange({ target: { value: 'Renamed' } })
      button(app.render(), 'dialog.confirm').props.onClick()
      await app.settle()
      assert.equal(refreshes, 1)
      finishOldRefresh({ ok: true, state: connected })
      const nodes = await app.settle()
      assert.deepEqual(app.requests.slice(1).map(({ route }) => route), ['/connect', mutation, '/connect'], action + ' ' + outcome)
      assert.equal(nodes.some(node => node.props.role === 'alert'), outcome === 'unconfirmed')
      assert.equal(nodes.some(node => node.props.role === 'treeitem' && (node.props.title === 'Renamed' || node.props.children?.some(child => child?.props?.children === 'Renamed'))), outcome !== 'unconfirmed')
    }
  }
})

test('an online disconnected host follows an explicit reconnect from another tab', async () => {
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const options = {
    sharedStorage: new Map(),
    savedUi: { version: 1, hosts: { [hostId]: { connectionIntent: 'disconnect', collapsed: true } } },
    respond: route => {
      assert.equal(route, '/connect')
      return { ok: true, state: connected }
    },
  }
  const tabA = setup(options)
  const tabB = setup(options)
  assert.equal((await tabB.settle()).some(node => node.props.title === workspace.path), false)
  row(await tabA.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  row(await tabA.settle(), workspace.path)
  // A local UI edit reads the newer settings before the queued storage event is delivered.
  row(tabB.render(), 'Remote-MBP').props.onClick()
  tabB.storageChanged(uiKey)
  row(await tabB.settle(), workspace.path)
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts', '/hosts'])
  tabB.storageChanged(uiKey)
  await tabB.settle()
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts', '/hosts'])
})

test('T-30 route discovery accepts fresh routes when following a connection from another tab', async () => {
  const options = {
    sharedStorage: new Map(),
    savedUi: { version: 1, hosts: { [hostId]: { connectionIntent: 'disconnect', collapsed: false } } },
  }
  let hostReads = 0
  const following = setup({
    ...options,
    respondHosts: response => ++hostReads === 1
      ? { ...response, supportedRoutes: [] }
      : { ...response, ok: false, states: { [hostId]: fullTier1 } },
  })
  const initiating = setup({
    ...options,
    onStorageWrite: following.storageChanged,
    respond: () => ({ ok: true, state: fullTier1 }),
  })
  await following.settle()
  await initiating.settle()
  openMenu(initiating, 'Remote-MBP').onSelect('connect')
  await initiating.settle()
  await following.settle()
  assert.deepEqual(openMenu(following, gitProject.mainPath).items.map(({ id }) => id), ['copyPath', 'worktreeCreate', 'workspaceRename', 'workspaceArchive'])
  assert.deepEqual(following.requests.map(({ route }) => route), ['/hosts', '/hosts'])
})

test('overlapping cross-tab reconnect does not cancel the initiating tab on an older server', async () => {
  const disconnected = { phase: 'disconnected', connected: false }
  const connecting = { phase: 'connecting', connected: false }
  const hostStates = { [hostId]: disconnected }
  const cancelled = '连接已取消'
  let finishConnect
  let cancellations = 0
  const options = {
    hostStates,
    sharedStorage: new Map(),
    savedUi: { version: 1, hosts: { [hostId]: { connectionIntent: 'disconnect', collapsed: false } } },
    respond: (route, body) => {
      assert.equal(route, '/connect')
      assert.deepEqual(body, { hostId })
      if (finishConnect) {
        cancellations += 1
        finishConnect({ ok: false, state: connecting, code: 'REMOTE_CALL_FAILED', message: cancelled })
      }
      hostStates[hostId] = connecting
      return new Promise(resolve => { finishConnect = resolve })
    },
  }
  const tabB = setup(options)
  const tabA = setup({ ...options, onStorageWrite: tabB.storageChanged })
  const initialA = await tabA.settle()
  await tabB.settle()
  row(initialA, 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  assert.equal(hostStates[hostId], connecting, 'the initiating connect is still in flight')

  await tabB.settle()
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts'])
  hostStates[hostId] = connected
  finishConnect({ ok: true, state: connected })

  const nodesA = await tabA.settle()
  const nodesB = await tabB.settle()
  assert.equal(nodesA.some(node => node.props.children === cancelled), false, 'the initiating tab shows a cancellation error')
  assert.equal(cancellations, 0)
  row(nodesA, workspace.path)
  row(nodesB, workspace.path)
  assert.equal(tabA.requests.filter(({ route }) => route === '/connect').length, 1)
  assert.equal(tabB.requests.some(({ route }) => route === '/connect'), false)
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts', '/hosts'])
})

test('cross-tab reconnect waits for a prior disconnect and hydrates without cancelling on an older server', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const legacy = { ...connected, actions: undefined }
  const hostStates = { [hostId]: legacy }
  const connecting = { phase: 'connecting', connected: false }
  let finishDisconnect
  let finishConnect
  let cancellations = 0
  const options = {
    hostStates,
    routes: null,
    sharedStorage: new Map(),
    respond: (route, body) => {
      assert.deepEqual(body, { hostId })
      if (route === '/disconnect') {
        hostStates[hostId] = { phase: 'disconnected', connected: false }
        return new Promise(resolve => { finishDisconnect = resolve })
      }
      assert.equal(route, '/connect')
      if (finishConnect) {
        cancellations += 1
        finishConnect({ ok: false, state: connecting, message: '连接已取消' })
      }
      hostStates[hostId] = connecting
      return new Promise(resolve => { finishConnect = resolve })
    },
  }
  const tabB = setup(options)
  const tabA = setup({ ...options, onStorageWrite: tabB.storageChanged })
  row(await tabB.settle(), workspace.path)
  row(await tabA.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'disconnect')
  row(tabA.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  await tabB.settle()
  t.mock.timers.tick(500)
  await tabB.settle()

  assert.deepEqual(tabA.requests.map(({ route }) => route), ['/hosts', '/disconnect'])
  const requestsWhileDisconnecting = tabB.requests.map(({ route }) => route)
  finishDisconnect({ ok: true })
  await tabA.settle()
  assert.deepEqual(tabA.requests.map(({ route }) => route), ['/hosts', '/disconnect', '/connect'])
  assert.equal(cancellations, 0, 'the initiating POST cancelled the other tab’s premature POST')
  assert.deepEqual(requestsWhileDisconnecting, ['/hosts'])
  assert.equal(JSON.parse(options.sharedStorage.get(uiKey)).hosts[hostId].connectionIntent, 'disconnect')
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts'])

  hostStates[hostId] = legacy
  finishConnect({ ok: true, state: legacy })
  row(await tabA.settle(), workspace.path)
  row(await tabB.settle(), workspace.path)
  assert.equal(JSON.parse(options.sharedStorage.get(uiKey)).hosts[hostId].connectionIntent, 'connect')
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts', '/hosts'])
})

test('a newer cross-tab disconnect invalidates a pending reconnect even when the saved intent is already disconnected', async () => {
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const disconnected = { phase: 'disconnected', connected: false }
  const hostStates = { [hostId]: connected }
  let applyConnect
  const options = {
    sharedStorage: new Map(),
    hostStates,
    respond: (route) => {
      if (route === '/disconnect') {
        hostStates[hostId] = disconnected
        return { ok: true }
      }
      assert.equal(route, '/connect')
      return new Promise(resolve => {
        applyConnect = () => {
          hostStates[hostId] = connected
          resolve({ ok: true, state: connected, connectionGen: 1 })
        }
      })
    },
  }
  const tabA = setup(options)
  const tabB = setup({ ...options, onStorageWrite: tabA.storageChanged })
  row(await tabB.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  row(await tabA.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'disconnect')
  await tabA.settle()
  row(tabA.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  assert.equal(tabA.requests.at(-1)?.route, '/connect')

  // B can still act on its connected view before A's first disconnect event is delivered.
  select(tabB.render(), 'disconnect')
  assert.equal(tabB.requests.at(-1)?.route, '/disconnect')
  assert.deepEqual((await tabB.getHosts()).states[hostId], disconnected)
  applyConnect()
  const nodesA = await tabA.settle()
  const nodesB = await tabB.settle()
  assert.equal(JSON.parse(options.sharedStorage.get(uiKey)).hosts[hostId].connectionIntent, 'disconnect')
  for (const nodes of [nodesA, nodesB]) assert.equal(nodes.some(node => node.props.title === workspace.path), false)
  assert.deepEqual((await tabA.getHosts()).states[hostId], disconnected)
  assert.deepEqual(tabA.requests.filter(({ route }) => route === '/disconnect').map(({ body }) => body), [
    { hostId }, { hostId, expectedConnectionGen: 1 },
  ])
})

test('late compensation leaves a newer cross-tab server connection intact', async () => {
  const handlers = new Map()
  const client = { devices: async () => [{ hostId, online: true }], connection: { connect: async () => ({}) } }
  registerRoutes({
    get(name) {
      if (name === 'webServer') return { register: ({ path, handler }) => handlers.set(path, handler) }
      if (name === 'dshRemoteClient') return client
    },
    effect(fn) { fn() },
  })
  const hostStates = {}
  const send = async (route, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = body === undefined ? 'GET' : 'POST'
    let response
    await handlers.get(prefix + route)(req, {
      setHeader() {},
      writeHead(status) { assert.equal(status, 200) },
      end(payload) { response = JSON.parse(payload) },
    })
    if (response.state) hostStates[hostId] = response.state
    return response
  }
  await send('/connect', { hostId })
  const sharedStorage = new Map()
  const deliverOlderConnect = Promise.withResolvers()
  const deliverCompensation = Promise.withResolvers()
  const compensated = Promise.withResolvers()
  let disconnectsFromA = 0
  let olderReceipt
  const tabA = setup({ sharedStorage, hostStates, respond: async (route, body) => {
    if (route === '/connect') {
      await deliverOlderConnect.promise
      olderReceipt = await send(route, body)
      return olderReceipt
    }
    if (++disconnectsFromA === 1) return send(route, body)
    await deliverCompensation.promise
    const result = await send(route, body)
    compensated.resolve(result)
    return result
  } })
  const tabB = setup({ sharedStorage, hostStates, respond: send, onStorageWrite: tabA.storageChanged })
  for (const tab of [tabA, tabB]) row(await tab.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'disconnect')
  await tabA.settle()
  row(tabA.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  select(tabB.render(), 'disconnect')
  await tabB.settle()

  try {
    deliverOlderConnect.resolve()
    await tabA.settle()
    assert.equal(disconnectsFromA, 2, 'A must have sent compensation before B reconnects')
    row(tabB.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
    select(tabB.render(), 'connect')
    await tabB.settle()
    assert.equal((await send('/hosts')).states[hostId].connected, true)
  } finally {
    deliverCompensation.resolve()
  }
  const result = await compensated.promise
  assert.equal((await send('/hosts')).states[hostId].connected, true, 'late compensation must preserve B’s connection')
  assert.deepEqual(result, { ok: true, ignoredStale: true })
  assert.deepEqual(tabA.requests.filter(({ route }) => route === '/disconnect').map(({ body }) => body), [
    { hostId }, { hostId, expectedConnectionGen: olderReceipt.connectionGen },
  ])
})

test('a stale connect receipt does not disconnect a newer cross-tab reconnect in flight', async () => {
  const disconnected = { phase: 'disconnected', connected: false }
  const hostStates = { [hostId]: connected }
  const sharedStorage = new Map()
  const older = Promise.withResolvers()
  const newer = Promise.withResolvers()
  const disconnect = () => {
    hostStates[hostId] = disconnected
    return { ok: true }
  }
  const tabA = setup({ sharedStorage, hostStates, respond: route => route === '/connect' ? older.promise : disconnect() })
  const tabB = setup({ sharedStorage, hostStates, respond: route => route === '/connect' ? newer.promise : disconnect(), onStorageWrite: tabA.storageChanged })
  for (const tab of [tabA, tabB]) row(await tab.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'disconnect')
  await tabA.settle()
  row(tabA.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  select(tabB.render(), 'disconnect')
  await tabB.settle()
  row(tabB.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabB.render(), 'connect')
  assert.equal(tabB.requests.at(-1)?.route, '/connect')

  hostStates[hostId] = connected
  older.resolve({ ok: true, state: connected, connectionGen: 1 })
  const nodesA = await tabA.settle()
  assert.equal(nodesA.some(node => node.props.title === workspace.path), false)
  assert.deepEqual((await tabA.getHosts()).states[hostId], connected)
  assert.equal(tabA.requests.filter(({ route }) => route === '/disconnect').length, 1)

  newer.resolve({ ok: true, state: connected })
  row(await tabB.settle(), workspace.path)
  row(await tabA.settle(), workspace.path)
})

test('a tab following a reconnect stays disconnected if the server restarted before hydration', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hostStates = { [hostId]: { phase: 'disconnected', connected: false } }
  const options = {
    hostStates,
    sharedStorage: new Map(),
    savedUi: { version: 1, hosts: { [hostId]: { connectionIntent: 'disconnect', collapsed: false } } },
    respond: () => {
      hostStates[hostId] = connected
      return { ok: true, state: connected }
    },
  }
  const tabA = setup(options)
  const tabB = setup(options)
  await tabB.settle()
  row(await tabA.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  row(await tabA.settle(), workspace.path)

  hostStates[hostId] = { phase: 'disconnected', connected: false }
  tabB.storageChanged('dsh-worktree-groups:ds-remote-ui:v1')
  await tabB.settle()
  t.mock.timers.tick(500)
  const disconnected = await tabB.settle()
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts', '/hosts'])
  assert.equal(disconnected.some(node => node.props.title === workspace.path), false)
  row(disconnected, 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabB.render(), 'connect')
  row(await tabB.settle(), workspace.path)
  assert.equal(tabB.requests.at(-1)?.route, '/connect')
})

test('a failed reconnect preserves the disconnect intent across unrelated UI updates', async () => {
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const options = {
    sharedStorage: new Map(),
    savedUi: { version: 1, hosts: { [hostId]: { connectionIntent: 'disconnect', collapsed: true } } },
  }
  let finishConnect
  const tabA = setup({ ...options, respond: () => new Promise(resolve => { finishConnect = resolve }) })
  const tabB = setup({ ...options, onStorageWrite: tabA.storageChanged })
  await tabB.settle()
  row(await tabA.settle(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabA.render(), 'connect')
  row(tabB.render(), 'Remote-MBP').props.onClick()

  const message = 'Remote connection unavailable'
  finishConnect({ ok: false, message })
  const nodesA = await tabA.settle()
  assert.equal(find(nodesA, node => node.props.role === 'alert').props.children[0].props.children, message)
  assert.equal(JSON.parse(options.sharedStorage.get(uiKey)).hosts[hostId].connectionIntent, 'disconnect')
  tabB.storageChanged(uiKey)
  assert.equal((await tabB.settle()).some(node => node.props.title === workspace.path), false)
  assert.deepEqual(tabB.requests.map(({ route }) => route), ['/hosts'])
})

test('two open tabs merge remote UI changes before receiving storage events', async () => {
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const secondHost = 'other'
  const secondWorkspace = { ...workspace, workspaceId: 'other-ws', title: 'Other workspace', path: '/other/workspace' }
  const secondProject = { ...project, key: 'ws:other-ws', mainPath: secondWorkspace.path, title: secondWorkspace.title }
  const firstState = { ...connected, projects: [project, gitProject] }
  const options = {
    sharedStorage: new Map(),
    pinnedHosts: [{ hostId, name: 'MBP', collapsed: false }, { hostId: secondHost, name: 'Other', collapsed: false }],
    hostStates: { [hostId]: firstState, [secondHost]: { ...connected, projects: [secondProject], workspaces: [secondWorkspace] } },
  }
  const tabA = setup(options)
  const tabB = setup(options)
  await tabA.settle()
  await tabB.settle()
  row(tabA.render(), workspace.path).props.onClick()
  row(tabA.render(), 'Remote-Other').props.onContextMenu(inputEvent())
  select(tabA.render(), 'disconnect')
  row(tabB.render(), gitProject.mainPath).props.onClick()
  const saved = JSON.parse(options.sharedStorage.get(uiKey))
  assert.equal(saved.hosts[secondHost]?.connectionIntent, 'disconnect')
  assert.equal(saved.hosts[hostId].backends.harness.nodes['p:' + project.key]?.collapsed, false)
  assert.equal(saved.hosts[hostId].backends.harness.nodes['p:' + gitProject.key]?.collapsed, false)
  tabA.storageChanged(uiKey)
  tabB.storageChanged(uiKey)
  for (const tab of [tabA, tabB]) {
    const nodes = await tab.settle()
    assert.equal(row(nodes, workspace.path).props['aria-expanded'], true)
    assert.equal(row(nodes, gitProject.mainPath).props['aria-expanded'], true)
    assert.equal(nodes.some(node => node.props.title === secondWorkspace.path), false)
    assert.equal(tab.requests.filter(({ route }) => route === '/connect').length, 0)
  }
})

test('fixed host edits merge before storage events and synchronize the host list', async () => {
  const pinnedKey = 'dsh-worktree-groups:ds-remote-hosts:v1'
  const secondHost = { hostId: 'other', name: 'Other', collapsed: false, includeNonHarness: false }
  const options = {
    sharedStorage: new Map(),
    pinnedHosts: [{ hostId, name: 'MBP', collapsed: false, includeNonHarness: false }, secondHost],
    hostStates: { [hostId]: connected, [secondHost.hostId]: connected },
  }
  const tabA = setup(options)
  const tabB = setup(options)
  await tabA.settle()
  await tabB.settle()

  row(tabA.render(), 'Remote-Other').props.onContextMenu(inputEvent())
  select(tabA.render(), 'toggleBackends')
  const saved = JSON.parse(options.sharedStorage.get(pinnedKey))
  saved.find(host => host.hostId === secondHost.hostId).collapsed = true
  saved.push({ hostId: 'new', name: 'New', collapsed: true, includeNonHarness: false })
  options.sharedStorage.set(pinnedKey, JSON.stringify(saved))

  row(tabB.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(tabB.render(), 'toggleBackends')
  const merged = JSON.parse(options.sharedStorage.get(pinnedKey))
  assert.deepEqual(merged.map(({ hostId, includeNonHarness, collapsed }) => [hostId, includeNonHarness, collapsed]), [
    [hostId, true, false], [secondHost.hostId, true, true], ['new', false, true],
  ])

  tabA.storageChanged(pinnedKey)
  const synchronized = await tabA.settle()
  assert.equal(row(synchronized, 'Remote-Other').props['aria-expanded'], false)
  row(synchronized, 'Remote-New')
  row(synchronized, 'Remote-MBP').props.onContextMenu(inputEvent())
  assert.equal(menu(tabA.render()).items.find(({ id }) => id === 'toggleBackends')?.label, 'dsRemote.hideBackends')
})

test('a legacy server without route or action discovery retains ACP session creation', async () => {
  const acp = { backend: 'acp', workspaceId: 'agent-workspace', title: 'ACP workspace', path: '/remote/acp' }
  const opened = []
  const app = setup({
    routes: null,
    pinnedHosts: [{ hostId, name: 'MBP', collapsed: false, includeNonHarness: true }],
    hostStates: { [hostId]: { ...connected, actions: undefined, projects: [], workspaces: [acp] } },
    props: { onOpenRemoteSession: target => opened.push(target) },
    respond: route => route === '/session/create' ? { ok: true, sessionId: 'legacy-acp' } : { ok: true, sessions: [] },
  })
  const nodes = await app.settle()
  row(nodes, acp.path).props.onContextMenu(inputEvent())
  const withMenu = app.render()
  assert.ok(menu(withMenu).items.some(({ id }) => id === 'sessionCreate'))
  find(withMenu, node => node.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
  await app.settle()
  assert.deepEqual(app.requests.find(({ route }) => route === '/session/create')?.body, { hostId, backend: 'acp', workspaceId: acp.workspaceId })
  assert.equal(opened[0]?.sessionId, 'legacy-acp')
})

test('ACP workspace menu and plus button follow ACP create capability without a Harness connection', async () => {
  const acp = { backend: 'acp', workspaceId: 'agent-workspace', title: 'ACP workspace', path: '/remote/acp' }
  for (const capabilities of [
    { connected: false, actions: { sessionCreate: false, acpSessionCreate: true } },
    { connected: true, actions: { sessionCreate: true, acpSessionCreate: false } },
  ]) {
    const remoteOpens = []
    const app = setup({
      pinnedHosts: [{ hostId, name: 'MBP', collapsed: false, includeNonHarness: true }],
      hostStates: { [hostId]: { ...connected, ...capabilities, projects: [], workspaces: [acp] } },
      props: { onOpenRemoteSession: target => remoteOpens.push(target) },
      respond: route => route === '/session/create' ? { ok: true, sessionId: 'new-acp' } : { ok: true, sessions: [] },
    })
    const container = row(await app.settle(), acp.path)
    container.props.onContextMenu(inputEvent())
    let nodes = app.render()
    const canCreate = capabilities.actions.acpSessionCreate
    assert.deepEqual(menu(nodes).items.map(({ id }) => id), canCreate ? ['sessionCreate', 'copyPath'] : ['copyPath'])
    const plus = nodes.find(node => node.props['aria-label'] === 'menu.newSession')
    assert.equal(Boolean(plus), canCreate)
    if (plus) {
      plus.props.onClick(inputEvent())
      await app.settle()
      assert.deepEqual(app.requests.find(({ route }) => route === '/session/create')?.body, { hostId, backend: 'acp', workspaceId: acp.workspaceId })
      assert.equal(remoteOpens[0]?.sessionId, 'new-acp')
      assert.equal(app.nativeOpens.length, 0)
    }
  }
})

test('a create or fork with a binding error remains visible after refresh and never opens natively', async () => {
  for (const route of ['/session/create', '/session/fork']) {
    const isCreate = route === '/session/create'
    const created = { ...session, sessionId: 'created', title: isCreate ? '' : 'Forked conversation', blank: isCreate,
      ...(!isCreate ? { origin: 'fork', parentSessionId: session.sessionId } : {}), }
    const start = { ...connected, actions: { ...connected.actions, sessionFork: true } }
    const refreshed = { ...start, projects: [{ ...project, flatSessions: [session, created] }] }
    const bindingError = 'Remote session ID is already assigned to another host'
    const app = setup({ hostStates: { [hostId]: start }, respond: (requested) => {
      if (requested === route) return { ok: true, sessionId: created.sessionId, nativeRouting: false, bindingError }
      if (requested === '/connect') return { ok: true, state: refreshed }
      return { ok: true, nativeRouting: true }
    } })
    const initial = await app.settle()
    if (isCreate) find(initial, node => node.props['aria-label'] === 'menu.newSession').props.onClick(inputEvent())
    else { openSessionMenu(app, initial); select(app.render(), 'sessionFork') }
    const nodes = await app.settle()
    assert.deepEqual(app.requests.slice(1).map(({ route }) => route), [route, '/connect'])
    assert.deepEqual(app.nativeOpens, [])
    assert.ok(nodes.some(node => node.props.children === bindingError))
    assert.ok(nodes.some(node => node.props['data-session-id'] === created.sessionId))
  }
})

test('keyboard-generated contextmenu at the origin anchors to the row bounds', async () => {
  const app = setup()
  const nodes = await app.settle()
  const event = inputEvent({ clientX: 0, clientY: 0 })
  row(nodes, workspace.path).props.onContextMenu(event)
  assert.ok(event.prevented && event.stopped)
  assert.deepEqual(menu(app.render()).anchorPoint, { x: 10, y: 31 })
})

test('an external disconnect cancels a retry for a pending conversation bind', async () => {
  let finishBind
  const pending = new Promise(resolve => { finishBind = resolve })
  const app = setup({ respond: route => route === '/session/bind' ? pending : { ok: true, state: connected } })
  row(await app.settle(), workspace.path).props.onClick()
  row(app.render(), session.title).props.onClick()
  const uiKey = 'dsh-worktree-groups:ds-remote-ui:v1'
  const saved = JSON.parse(app.storage.get(uiKey))
  saved.hosts[hostId].connectionIntent = 'disconnect'
  app.storage.set(uiKey, JSON.stringify(saved))
  app.storageChanged(uiKey)
  finishBind({ ok: false, nativeRouting: false, message: '目标远端主机未建立持久连接' })
  await app.settle()
  assert.deepEqual(app.requests.map(({ route }) => route), ['/hosts', '/session/bind'])
  assert.equal(JSON.parse(app.storage.get(uiKey)).hosts[hostId].connectionIntent, 'disconnect')
  assert.deepEqual(app.nativeOpens, [])
})

test('a flat Harness workspace hides subagents and keeps ordinary forks', async () => {
  const sessions = [
    session,
    { ...session, sessionId: 'fork', title: 'Fork', origin: 'fork', parentSessionId: session.sessionId, running: true },
    { ...session, sessionId: 'legacy', title: 'Legacy fork', parentSessionId: session.sessionId, running: true },
    { ...session, sessionId: 'child', title: 'Subagent', origin: 'subagent', parentSessionId: session.sessionId, running: true },
  ]
  const app = setup({
    hostStates: { [hostId]: { ...connected, treeMode: 'flat', projects: undefined } },
    respond: route => route === '/sessions' ? { ok: true, sessions } : { ok: true },
  })
  row(await app.settle(), workspace.path).props.onClick()
  const nodes = await app.settle()
  assert.deepEqual(nodes.filter(node => node.props['data-session-id']).map(node => node.props['data-session-id']), ['fork', 'legacy', session.sessionId])
  assert.equal(find(nodes, node => node.props.title === 'a11y.subagents').props.children, 1)
})

test('a lost fork receipt checks the refreshed lineage and leaves the detected fork available to open explicitly', async () => {
  const oldFork = { ...session, sessionId: 'old-fork', title: 'Older fork', origin: 'fork', parentSessionId: session.sessionId }
  const newFork = { ...oldFork, sessionId: 'new-fork', title: 'New fork' }
  const unrelated = { ...newFork, sessionId: 'unrelated', parentSessionId: 'elsewhere' }
  const start = { ...connected, actions: { ...connected.actions, sessionFork: true }, projects: [{ ...project, flatSessions: [session, oldFork] }] }
  const refreshed = { ...start, projects: [{ ...project, flatSessions: [session, oldFork, newFork, unrelated] }] }
  const app = setup({ hostStates: { [hostId]: start }, respond: route => {
    if (route === '/session/fork') throw new TypeError('Response lost')
    return { ok: true, state: refreshed }
  } })
  openSessionMenu(app, await app.settle())
  select(app.render(), 'sessionFork')
  const nodes = await app.settle()
  assert.deepEqual(app.requests.slice(1).map(({ route }) => route), ['/session/fork', '/connect'])
  assert.deepEqual(app.nativeOpens, [])
  assert.ok(row(nodes, newFork.title))
  assert.ok(nodes.some(node => node.props.children === 'dsRemote.forkReceiptLost'))
})

test('a lost worktree removal receipt needs a Tier 1 snapshot to verify removal', async () => {
  for (const tier of [1, 2]) {
    const path = gitProject.worktrees[0].path
    const app = setup({ hostStates: { [hostId]: gitState }, respond: route => {
      if (route === '/worktree/remove') throw new TypeError('Response lost')
      return { ok: true, state: { ...gitState, tier, treeMode: 'tier' + tier, projects: [{ ...gitProject, worktrees: [] }] } }
    } })
    row(await app.settle(), gitProject.mainPath).props.onClick()
    row(app.render(), path).props.onContextMenu(inputEvent())
    select(app.render(), 'worktreeRemove')
    button(await app.settle(), 'dialog.confirm').props.onClick()
    const nodes = await app.settle()
    assert.deepEqual(app.requests.slice(1).map(({ route }) => route), ['/worktree/remove', '/connect'])
    assert.equal(nodes.some(node => node.type === 'host-modal'), tier === 2)
    assert.equal(nodes.some(node => node.props.children === 'dsRemote.mutationUnconfirmed'), tier === 2)
  }
})

test('startup host discovery retries unavailable plugin responses and clears transient feedback', async () => {
  let reads = 0
  const app = setup({ respondHosts: response => {
    reads += 1
    return reads === 1 ? { ...response, ok: false, available: false, code: 'REMOTE_PLUGIN_UNAVAILABLE' }
      : { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } }
  } })
  const initial = await app.settle()
  assert.equal(initial.some(node => node.props.children === 'dsRemote.pluginUnavailable'), false)
  await new Promise(resolve => setTimeout(resolve, 650))
  const recovered = await app.settle()
  assert.ok(app.requests.filter(({ route }) => route === '/hosts').length >= 2)
  assert.equal(recovered.some(node => node.props.children === 'dsRemote.pluginUnavailable'), false)
  assert.ok(row(recovered, workspace.path))
})

test('plugin and capability errors have precise Chinese locale messages', async () => {
  const { createT, zh } = await import('../lib/locales.js')
  createT()
  assert.equal(zh['dsRemote.clientUnavailable'], 'ds-harness-remote 已启用，正在初始化远程客户端，请稍后重试。')
  assert.equal(zh['dsRemote.capabilityUnavailable'], 'ds-harness-remote 缺少当前操作所需的远程能力。')
})

test('startup retry exhaustion shows the client-specific message after the bounded grace period', async () => {
  let reads = 0
  const app = setup({ hostStates: {}, respondHosts: response => { reads += 1; return { ...response, ok: false, available: false, code: 'REMOTE_CLIENT_UNAVAILABLE' } } })
  const initial = await app.settle()
  assert.equal(initial.some(node => node.props.role === 'alert'), false)
  await new Promise(resolve => setTimeout(resolve, 11_300))
  const nodes = await app.settle()
  assert.equal(reads, 7)
  assert.equal(nodes.some(node => node.props.role === 'alert'), true)
  assert.equal(find(nodes, node => node.props.role === 'alert').props.children[0].props.children, 'dsRemote.clientUnavailable')
})

test('focus refresh recovers a pinned host with an availability feedback', async () => {
  let reads = 0
  const app = setup({ respondHosts: response => {
    reads += 1
    if (reads === 1) throw new Error('temporary host registry failure')
    return { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } }
  } })
  await app.settle()
  app.browser.dispatchEvent(new Event('focus'))
  const nodes = await app.settle()
  assert.ok(app.requests.filter(({ route }) => route === '/hosts').length >= 2)
  assert.equal(nodes.some(node => node.props.children === 'dsRemote.pluginUnavailable'), false)
})

test('a stale hosts success cannot clear a newer connection error', async () => {
  let releaseOld
  let reads = 0
  const oldHosts = new Promise(resolve => { releaseOld = resolve })
  const app = setup({
    respondHosts: response => {
      reads += 1
      return reads === 1 ? oldHosts : { ...response, ok: false, available: false, code: 'REMOTE_CALL_FAILED' }
    },
    respond: route => route === '/connect' ? { ok: false, message: 'new connection failure' } : { ok: true },
  })
  await app.settle()
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  const header = row(app.render(), 'Remote-MBP')
  const connect = find(app.render(), node => node.type === 'button' && (node.props.children === 'dsRemote.loadingHosts' || node.props.children === 'dsRemote.connect'))
  connect.props.onClick({ stopPropagation() {} })
  await app.settle()
  const alert = find(app.render(), node => node.props.role === 'alert')
  assert.equal(alert.props.children[0].props.children, 'new connection failure')
  releaseOld({ ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } })
  await new Promise(setImmediate)
  const nodes = await app.settle()
  assert.equal(find(nodes, node => node.props.role === 'alert').props.children[0].props.children, 'new connection failure')
  assert.ok(header)
})

test('late host responses after unmount do not submit component state', async () => {
  let release
  const pending = new Promise(resolve => { release = resolve })
  const app = setup({ respondHosts: () => pending })
  await app.settle()
  app.dispose()
  const writesBefore = app.writesAfterDispose
  release({ ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } })
  await new Promise(setImmediate)
  await new Promise(setImmediate)
  assert.equal(app.writesAfterDispose, writesBefore)
})

test('focus recovery does not reconnect a host unpinned while its hosts request is pending', async () => {
  let reads = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  const app = setup({ respondHosts: response => {
    reads += 1
    if (reads === 1) throw new Error('temporary host registry failure')
    return pending
  } })
  await app.settle()
  app.browser.dispatchEvent(new Event('focus'))
  assert.equal(app.requests.filter(({ route }) => route === '/hosts').length, 2)
  app.storage.set('dsh-worktree-groups:ds-remote-hosts:v1', JSON.stringify([]))
  app.storageChanged('dsh-worktree-groups:ds-remote-hosts:v1')
  app.render()
  release({ ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true }], states: {} })
  await new Promise(setImmediate)
  await app.settle()
  assert.equal(app.requests.some(({ route }) => route === '/connect'), false)
})

test('a successful hosts refresh preserves a prior write operation error', async () => {
  const app = setup({ respond: route => route === '/workspace/rename' ? { ok: false, message: 'write operation failed' } : { ok: true, state: connected } })
  row(await app.settle(), workspace.path).props.onContextMenu(inputEvent())
  select(app.render(), 'workspaceRename')
  const editing = await app.settle()
  const title = find(editing, node => node.type === 'input' && node.props['aria-label'] === 'dialog.renameWorkspace')
  title.props.onChange({ target: { value: 'Changed' } })
  find(app.render(), node => node.type === 'host-button' && node.props.children === 'dialog.confirm').props.onClick()
  let nodes = await app.settle()
  assert.ok(nodes.some(node => node.props.role === 'alert'))
  find(nodes, node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  nodes = await app.settle()
  assert.ok(app.requests.some(({ route }) => route === '/hosts'))
  assert.equal(find(nodes, node => node.props.role === 'alert').props.children[0].props.children, 'write operation failed')
})

test('late hosts response after switching to full remote mode does not write component state', async () => {
  let reads = 0
  let release
  const pending = new Promise(resolve => { release = resolve })
  const app = setup({ respondHosts: response => {
    reads += 1
    return reads === 1 ? { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } } : pending
  } })
  await app.settle()
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  assert.equal(app.requests.filter(({ route }) => route === '/hosts').length, 2)
  await app.settle()
  row(app.render(), 'Remote-MBP').props.onContextMenu(inputEvent())
  select(app.render(), 'switchFull')
  const switched = await app.settle()
  assert.equal(switched.some(node => node.props['data-ds-remote-sections'] === 'true'), false)
  const writesAfterSwitch = app.stateWrites
  release({ ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } })
  await new Promise(setImmediate)
  await app.settle()
  assert.equal(app.stateWrites, writesAfterSwitch)
})

test('a newer hosts read makes the startup request irrelevant for both success and error replies', async () => {
  for (const staleReply of [
    { ok: true, available: true, hosts: [{ hostId, name: 'Old', online: true }], states: { [hostId]: { phase: 'disconnected', connected: false } } },
    { ok: false, available: false, code: 'REMOTE_CLIENT_UNAVAILABLE' },
  ]) {
    let releaseStartup
    let firstResponse
    let reads = 0
    const startup = new Promise(resolve => { releaseStartup = resolve })
    const app = setup({ respondHosts: response => {
      reads += 1
      if (reads === 1) { firstResponse = response; return startup }
      return { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } }
    } })
    await app.settle()
    find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
    await app.settle()
    assert.equal(reads, 2, 'the picker finished a newer healthy hosts read')
    releaseStartup({ ...firstResponse, ...staleReply })
    await new Promise(setImmediate)
    await app.settle()
    await new Promise(resolve => setTimeout(resolve, 650))
    const nodes = await app.settle()
    assert.ok(nodes.some(node => JSON.stringify(node.props.children ?? null).includes('MBP')), 'the newer picker snapshot remains visible')
    assert.equal(nodes.some(node => JSON.stringify(node.props.children ?? null).includes('Old')), false, 'the obsolete startup response does not overwrite newer host data')
    assert.equal(app.requests.some(({ route }) => route === '/connect'), false, 'the obsolete startup snapshot must not reconnect the host')
    assert.equal(app.requests.filter(({ route }) => route === '/hosts').length, 2, 'an obsolete client error must not restart startup backoff')
    assert.equal(nodes.some(node => node.props.role === 'alert' && node.props.children[0]?.props.children === 'dsRemote.clientUnavailable'), false)
  }
})

test('a picker response superseded by a focus refresh keeps fresh hosts and clears its loading state', async () => {
  let reads = 0
  let releasePicker
  let firstResponse
  const pickerRequest = new Promise(resolve => { releasePicker = resolve })
  const app = setup({ respondHosts: response => {
    reads += 1
    if (reads === 1) throw new Error('temporary host registry failure')
    if (reads === 2) { firstResponse = response; return pickerRequest }
    return { ...response, ok: true, available: true, hosts: [{ hostId: 'fresh-host', name: 'Fresh Host', online: false }], states: {} }
  } })
  await app.settle()
  find(app.render(), node => node.type === 'button' && node.props.children === '+ dsRemote.addHost').props.onClick()
  await app.settle()
  assert.ok(app.render().some(node => node.props.children === 'dsRemote.loadingHosts'))
  app.browser.dispatchEvent(new Event('focus'))
  let nodes = await app.settle()
  assert.equal(reads, 3, 'focus completed a newer non-picker hosts read')
  assert.ok(nodes.some(node => JSON.stringify(node.props.children ?? null).includes('Fresh Host')), 'the focus snapshot populated the picker hosts')
  releasePicker({ ...firstResponse, ok: true, available: true, hosts: [{ hostId: 'stale-host', name: 'Stale Host', online: true }], states: {} })
  await new Promise(setImmediate)
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props.children === 'dsRemote.loadingHosts'), false, 'the picker request must stop loading when its own query was superseded')
  assert.ok(nodes.some(node => JSON.stringify(node.props.children ?? null).includes('Fresh Host')), 'the stale picker response must not replace the newer hosts')
  assert.equal(nodes.some(node => JSON.stringify(node.props.children ?? null).includes('Stale Host')), false)
})

test('remote session with only running subagents shows ongoing dot and highlights worktree and project', async t => {
  const wt = {
    path: '/repo/wt-1',
    branch: 'feature/one-anker',
    isMain: false,
    exists: true,
    workspaceId: 'ws-wt-1',
    title: 'ESIotKit',
    sessions: [
      { ...session, sessionId: 'sess-sub-only', title: '为 security 适配 iosSimulator', running: false, runningSubagents: 1, updatedAt: 1000 },
    ],
  }
  const proj = {
    ...gitProject,
    key: '/repo/.git',
    title: 'ESIotKit',
    mainPath: '/repo',
    worktrees: [wt],
    flatSessions: [],
    history: [],
  }
  const state = {
    ...connected,
    projects: [proj],
    workspaces: [{ backend: 'harness', workspaceId: 'ws-wt-1', path: '/repo/wt-1', title: 'ESIotKit' }],
    workspaceByPath: { '/repo/wt-1': 'ws-wt-1' },
  }
  let openedTarget
  const props = {
    onOpenNativeRemoteSession: target => { openedTarget = target },
  }
  const app = setup({
    hostStates: { [hostId]: state },
    props,
    respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true, running: false } : { ok: true },
  })
  t.after(() => app.dispose())

  // 展开项目与 worktree
  row(await app.settle(), proj.mainPath).props.onClick()
  row(app.render(), wt.path).props.onClick()
  const nodes = app.render()

  // 会话左侧应显示 ongoing（而非 idle），右侧仍显示子代理数 1
  const sessionRow = row(nodes, '为 security 适配 iosSimulator')
  const stateDot = find(nodes, n => n.props?.title === 'a11y.runningTask')
  assert.ok(stateDot, '仅子代理工作时会话左侧必须显示运行中状态点')
  assert.ok(JSON.stringify(sessionRow).includes('a11y.subagents'))

  // 所属项目与 worktree 图标应带运行中高亮样式（var(--dsw-alias-state-business-primary...)）
  const projRow = row(nodes, proj.mainPath)
  const wtRow = row(nodes, wt.path)
  assert.ok(JSON.stringify(projRow).includes('--dsw-alias-state-business-primary'), '项目行图标应高亮')
  assert.ok(JSON.stringify(wtRow).includes('--dsw-alias-state-business-primary'), 'worktree 行图标应高亮')

  // 点击打开时，应采用 /session/bind 返回的权威 running: false（不把仅子代理工作误传给主会话停止按钮）
  sessionRow.props.onClick()
  await app.settle()
  assert.equal(openedTarget?.running, false)
})

test('live sessionStatus and liveProjectionsBySession update remote running dot in real time and bind returns authoritative running', async t => {
  const rows = [
    { ...session, sessionId: 'sess-live-1', title: '实时工作会话', running: false, updatedAt: 1000 },
  ]
  const state = { ...connected, projects: [{ ...project, flatSessions: rows }] }
  let openedTarget
  const props = {
    sessionStatus: new Map(),
    liveProjectionsBySession: {},
    onOpenNativeRemoteSession: target => { openedTarget = target },
  }
  const app = setup({
    hostStates: { [hostId]: state },
    props,
    respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true, running: true } : { ok: true },
  })
  t.after(() => app.dispose())

  row(await app.settle(), workspace.path).props.onClick()
  // 初始空闲，无运行中状态点
  assert.equal(app.render().some(n => n.props?.title === 'a11y.runningTask'), false)

  // 通过 live sessionStatus 推送子代理运行中 → 会话左侧立即亮起运行中图标并显示子代理数 1
  props.liveProjectionsBySession = {
    'sess-live-1': { values: { subagentCatalog: [{ id: 'sess-sub-9', mode: 'continuable' }] } },
  }
  props.sessionStatus = new Map([
    ['sess-live-1', { running: false }],
    ['sess-sub-9', { running: true }],
  ])
  const liveNodes = await app.settle()
  assert.equal(liveNodes.some(n => n.props?.title === 'a11y.runningTask'), true, '子代理实时运行应立即点亮会话左侧运行图标')

  // 点击打开时，/session/bind 返回 running: true → onOpenNativeRemoteSession 收到权威 running: true
  row(liveNodes, '实时工作会话').props.onClick()
  await app.settle()
  assert.equal(openedTarget?.running, true)
})

test('2026-12-06/AC1-AC2-AC5 DsRemoteSections 经 onRecentSessionsChange 与 recentActionsRef 向「最近」桥接快照、打开与右键菜单', async t => {
  const snapshots = []
  const recentActionsRef = { current: null }
  let openedTarget
  const props = {
    activeSessionId: 's1',
    activeSessionIsLocal: false,
    onRecentSessionsChange: snap => { snapshots.push(snap) },
    recentActionsRef,
    onOpenNativeRemoteSession: target => { openedTarget = target },
  }
  const app = setup({
    pinnedHosts: [{ hostId, name: 'MBP', collapsed: true }],
    hostStates: { [hostId]: connected },
    props,
    respond: route => route === '/session/bind' ? { ok: true, nativeRouting: true, running: false } : { ok: true },
  })
  t.after(() => app.dispose())

  await app.settle()
  assert.ok(snapshots.length >= 1, '连接后即使主机分区折叠也必须上报远程最近会话快照')
  const latest = snapshots[snapshots.length - 1]
  assert.equal(latest.sessions.length, 1)
  assert.equal(latest.sessions[0].sessionId, 's1')
  assert.equal(latest.sessions[0].hostName, 'MBP')
  assert.equal(latest.sessions[0].workspaceTitle, 'AnyWork')
  assert.equal(latest.sessions[0].isCurrent, true)
  assert.equal(latest.activeRemoteHostId, hostId)

  // 无变化重渲染不得重复触发 onRecentSessionsChange
  const countBefore = snapshots.length
  app.render()
  assert.equal(snapshots.length, countBefore, '无变化重渲染不应重复上报快照')

  // 经 recentActionsRef 打开远端会话走与分区内相同的 /session/bind 路径
  assert.equal(typeof recentActionsRef.current?.openSession, 'function')
  recentActionsRef.current.openSession({
    hostId,
    hostName: 'MBP',
    backend: 'harness',
    workspaceId: workspace.workspaceId,
    workspaceTitle: workspace.title,
    workspacePath: workspace.path,
    sessionId: 's1',
    sessionTitle: 'Remote conversation',
  })
  await app.settle()
  assert.equal(openedTarget?.sessionId, 's1')

  // 经 recentActionsRef 打开远程会话右键菜单（不传 trigger 也不能抛错）
  assert.equal(typeof recentActionsRef.current?.openSessionMenu, 'function')
  recentActionsRef.current.openSessionMenu(
    {
      hostId,
      backend: 'harness',
      sessionId: 's1',
      title: 'Remote conversation',
      sessionTarget: {
        hostId,
        hostName: 'MBP',
        backend: 'harness',
        workspaceId: workspace.workspaceId,
        workspaceTitle: workspace.title,
        workspacePath: workspace.path,
        sessionId: 's1',
        sessionTitle: 'Remote conversation',
      },
    },
    { x: 40, y: 80 },
  )
  const nodesWithMenu = app.render()
  const menuEl = find(nodesWithMenu, n => n.type === 'host-menu')
  assert.ok(menuEl, '经 recentActionsRef 触发右键应弹出宿主远程会话菜单')
  const menuIds = (menuEl.props.items ?? []).map(i => i.id)
  assert.ok(menuIds.includes('sessionRename') && menuIds.includes('sessionArchive'))
  menuEl.props.onClose?.()
  app.render()

  // activeSessionIsLocal=true 时，本地同 ID 会话不得让远端同 ID 误高亮
  props.activeSessionIsLocal = true
  await app.settle()
  const afterLocal = snapshots[snapshots.length - 1]
  assert.equal(afterLocal.activeRemoteHostId, undefined)
  assert.equal(afterLocal.sessions[0].isCurrent, false)

  // 断开远程主机后，最近会话快照立即清空
  props.activeSessionIsLocal = false
  const hostBtn = find(app.render(), n => n.type === 'button' && n.props?.children === 'dsRemote.disconnect')
  assert.ok(hostBtn, '应存在断开连接按钮')
  hostBtn.props.onClick({ stopPropagation() {} })
  await app.settle()
  const afterDisconnect = snapshots[snapshots.length - 1]
  assert.deepEqual(afterDisconnect.sessions, [], '断开远程主机后应立即清空该主机的最近会话')
})

test('2026-12-08/AC4 远端 Git 项目顶层行右键菜单支持「重命名工作区」并向远端提交主工作区 workspaceId', async t => {
  const gitRepo = {
    key: '/remote/OneThing/.git',
    isGit: true,
    title: 'OneThing',
    mainPath: '/remote/OneThing',
    worktrees: [
      { path: '/remote/OneThing-feat', branch: 'feat', isMain: false, exists: true, workspaceId: 'ws-feat', title: 'feat', sessions: [] },
      { path: '/remote/OneThing', branch: 'develop', isMain: true, exists: true, workspaceId: 'ws-main', title: 'develop', sessions: [] },
    ],
    history: [],
    flatSessions: [],
  }
  const gitState = {
    ...connected,
    workspaces: [
      { backend: 'harness', workspaceId: 'ws-main', path: '/remote/OneThing', title: 'OneThing' },
      { backend: 'harness', workspaceId: 'ws-feat', path: '/remote/OneThing-feat', title: 'OneThing-feat' },
    ],
    projects: [gitRepo],
    workspaceByPath: { '/remote/OneThing': 'ws-main', '/remote/OneThing-feat': 'ws-feat' },
  }
  const app = setup({
    hostStates: { [hostId]: gitState },
    respond: route => route === '/connect' ? { ok: true, state: gitState } : { ok: true },
  })
  t.after(() => app.dispose())

  const nodes = await app.settle()
  row(nodes, '/remote/OneThing').props.onContextMenu(inputEvent())
  const projectMenu = menu(app.render())
  assert.ok(projectMenu.items.some(item => item.id === 'workspaceRename'), '远端 Git 项目顶层行右键菜单必须包含 workspaceRename')
  select(app.render(), 'workspaceRename')
  let editing = await app.settle()
  assert.equal(find(editing, node => node.type === 'host-modal').props.title, 'dialog.renameWorkspace')
  const title = find(editing, node => node.type === 'input' && node.props['aria-label'] === 'dialog.renameWorkspace')
  assert.equal(title.props.value, 'OneThing')
  title.props.onChange({ target: { value: '我的 OneThing' } })
  editing = app.render()
  find(editing, node => node.type === 'host-button' && node.props.children === 'dialog.confirm').props.onClick()
  await app.settle()
  assert.deepEqual(
    app.requests.find(({ route }) => route === '/workspace/rename')?.body,
    { hostId, workspaceId: 'ws-main', title: '我的 OneThing' },
  )
})

test('2026-12-08/AC1 REMOTE_PLUGIN_UNAVAILABLE hides pinned hosts, connect buttons, add-host entry and clears recent snapshot without deleting storage', async t => {
  const snapshots = []
  const app = setup({
    hostStates: {},
    pinnedHosts: [
      { hostId: 'mbp', name: 'MBP m3pro', collapsed: true },
      { hostId: 'imac', name: 'iMac', collapsed: true },
    ],
    savedUi: {
      version: 1,
      hosts: {
        mbp: { collapsed: true, connectionIntent: 'disconnect' },
        imac: { collapsed: true, connectionIntent: 'disconnect' },
      },
    },
    props: { onRecentSessionsChange: s => snapshots.push(s) },
    respondHosts: response => ({
      ...response,
      ok: false,
      available: false,
      hosts: [],
      states: {},
      code: 'REMOTE_PLUGIN_UNAVAILABLE',
      message: 'ds-harness-remote 插件未安装或未启用',
    }),
  })
  t.after(() => app.dispose())

  const nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false, '插件被禁用时整块远程分区必须隐藏')
  assert.equal(nodes.some(node => node.type === 'button' && node.props.children === 'dsRemote.connect'), false, '插件被禁用时不得显示连接按钮')
  assert.equal(nodes.some(node => node.type === 'button' && node.props.children === '+ dsRemote.addHost'), false, '插件被禁用时不得显示添加远程主机按钮')
  assert.deepEqual(
    JSON.parse(app.storage.get('dsh-worktree-groups:ds-remote-hosts:v1')),
    [
      { hostId: 'mbp', name: 'MBP m3pro', collapsed: true },
      { hostId: 'imac', name: 'iMac', collapsed: true },
    ],
    '隐藏分区不得删除 localStorage 中已固定的主机记录',
  )
  assert.deepEqual(snapshots[snapshots.length - 1]?.sessions ?? [], [])
})

test('2026-12-08/AC2 empty pinnedHosts still probes /hosts on mount and hides add-host when REMOTE_PLUGIN_UNAVAILABLE', async t => {
  const app = setup({
    hostStates: {},
    pinnedHosts: [],
    respondHosts: response => ({
      ...response,
      ok: false,
      available: false,
      hosts: [],
      states: {},
      code: 'REMOTE_PLUGIN_UNAVAILABLE',
    }),
  })
  t.after(() => app.dispose())

  const nodes = await app.settle()
  assert.ok(app.requests.some(({ route }) => route === '/hosts'), '即使无固定主机，挂载也必须探测 /hosts')
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false, '未安装或禁用插件时不得显示远程分区')
  assert.equal(nodes.some(node => node.type === 'button' && node.props.children === '+ dsRemote.addHost'), false, '未安装或禁用插件时不得显示添加远程主机入口')
})

test('2026-12-08/AC3 pluginAvailable=false hides immediately on first render without flash and recovers when startup race resolves', async t => {
  let reads = 0
  let releaseFirst
  const firstPending = new Promise(resolve => { releaseFirst = resolve })
  const app = setup({
    hostStates: {},
    props: { pluginAvailable: false },
    respondHosts: response => {
      reads += 1
      if (reads === 1) return firstPending
      return { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } }
    },
  })
  t.after(() => app.dispose())

  const firstPaint = app.render()
  assert.equal(firstPaint.some(node => node.props['data-ds-remote-sections'] === 'true'), false, 'pluginAvailable=false 首帧即隐藏，无闪烁')
  assert.equal(app.requests.filter(({ route }) => route === '/hosts').length, 1, '首帧隐藏仍应发起启动探测以兼容启动竞态')

  releaseFirst({ ok: false, available: false, globalMode: 'local', hosts: [], states: {}, code: 'REMOTE_PLUGIN_UNAVAILABLE' })
  await new Promise(setImmediate)
  const stillHidden = await app.settle()
  assert.equal(stillHidden.some(node => node.props['data-ds-remote-sections'] === 'true'), false, '重试期间仍为不可用时保持隐藏')

  await new Promise(resolve => setTimeout(resolve, 600))
  const recovered = await app.settle()
  assert.equal(recovered.some(node => node.props['data-ds-remote-sections'] === 'true'), true, '启动竞态恢复后应自动显示远程分区')
  assert.ok(row(recovered, workspace.path), '恢复后应水合已连接远端工作区')
})

test('2026-12-08/AC4 runtime plugin disable hides section and clears recent sessions, while focus or prop re-enable restores it', async t => {
  const snapshots = []
  let available = true
  const props = { pluginAvailable: true, onRecentSessionsChange: s => snapshots.push(s) }
  const app = setup({
    props,
    respondHosts: response => available
      ? { ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: true, connected: true }], states: { [hostId]: connected } }
      : { ...response, ok: false, available: false, hosts: [], states: {}, code: 'REMOTE_PLUGIN_UNAVAILABLE' },
  })
  t.after(() => app.dispose())

  let nodes = await app.settle()
  assert.ok(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'))
  assert.equal(snapshots[snapshots.length - 1]?.sessions.length, 1)

  // 运行期 /tree 感知插件被禁用：立即隐藏并清空远程最近会话
  available = false
  props.pluginAvailable = false
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false, '运行期禁用插件后应立即隐藏远程分区')
  assert.deepEqual(snapshots[snapshots.length - 1]?.sessions, [], '运行期禁用插件后应立即清空远程最近会话')

  // 后续插件重新启用且窗口聚焦：通过 focus 刷新自动恢复显示与主机状态
  available = true
  app.browser.dispatchEvent(new Event('focus'))
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), true, '重新启用并聚焦后应自动恢复显示')
  assert.ok(row(nodes, workspace.path), '恢复后应水合远端工作区')

  // /tree 随后同步 pluginAvailable=true，之后再次禁用并仅通过 /tree 刷新回到 true 也能自动恢复显示
  props.pluginAvailable = true
  await app.settle()
  available = false
  props.pluginAvailable = false
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false)
  available = true
  props.pluginAvailable = true
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), true, 'pluginAvailable 从 false 回到 true 应自动恢复显示')
  assert.ok(row(nodes, workspace.path), 'prop 恢复后应重新水合远端工作区')
})

test('2026-12-08/AC4 connectHost returning REMOTE_PLUGIN_UNAVAILABLE hides the remote section immediately', async t => {
  const app = setup({
    hostStates: {},
    respondHosts: response => ({ ...response, ok: true, available: true, hosts: [{ hostId, name: 'MBP', online: false }], states: {} }),
    respond: route => route === '/connect'
      ? { ok: false, code: 'REMOTE_PLUGIN_UNAVAILABLE', message: 'ds-harness-remote 插件未安装或未启用' }
      : { ok: true },
  })
  t.after(() => app.dispose())

  let nodes = await app.settle()
  const connectBtn = find(nodes, node => node.type === 'button' && node.props.children === 'dsRemote.connect')
  connectBtn.props.onClick({ stopPropagation() {} })
  nodes = await app.settle()
  assert.equal(nodes.some(node => node.props['data-ds-remote-sections'] === 'true'), false, '连接返回 REMOTE_PLUGIN_UNAVAILABLE 时应立即隐藏远程分区')
})

test('2026-12-08/AC5 enabled plugin with REMOTE_CLIENT_UNAVAILABLE or REMOTE_NOT_SIGNED_IN stays visible', async t => {
  for (const reply of [
    { ok: false, available: false, code: 'REMOTE_CLIENT_UNAVAILABLE' },
    { ok: false, available: true, code: 'REMOTE_NOT_SIGNED_IN' },
  ]) {
    const app = setup({
      hostStates: {},
      respondHosts: response => ({ ...response, ...reply, hosts: [], states: {} }),
    })
    t.after(() => app.dispose())
    const nodes = await app.settle()
    assert.equal(
      nodes.some(node => node.props['data-ds-remote-sections'] === 'true'),
      true,
      `${reply.code} 表示插件已启用，不得误隐藏远程分区`,
    )
    app.dispose()
  }
})
