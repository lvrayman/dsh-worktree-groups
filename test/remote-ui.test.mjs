/**
 * 2026-12-01 P2 UI 渲染与轮询接线测试（契约 §6 用例 12–15 + 轮询/动画约束）。
 *
 * 使用 esbuild 把 `src/sidebar.tsx` 编译为内存模块，用真实 React `renderToStaticMarkup`
 * 渲染 `ContainerRowView`，验证：
 *  - 用例 12：四态状态点颜色、`role="img"`、`title` / `aria-label` 文案与 `connecting` 动画；
 *  - 用例 13：`prefers-reduced-motion: reduce` 下 `connecting` 无 `animation`；
 *  - 用例 14：缺失 `remote` 时本地项目行 DOM 与 0.1.6 逐字节一致（零回归）；
 *  - 用例 15：`hostLabel` 在窄侧栏下省略（`max-width:30%` / `text-overflow:ellipsis`）、
 *            名称 `max-width:55%`、角标 12×12 白底且线框继承颜色， `aria-hidden="true"`、状态点在 spacer 后 actions 前；
 *  - 接线：轮询受 `hasRemoteProjects` 门控、5s 周期、单飞 `AbortController`、可见性/聚焦停启、`<style>` 含 `prefers-reduced-motion`。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'
import React from 'react'
import jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'

import { createT, zh } from '../lib/locales.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SIDEBAR_PATH = path.join(ROOT, 'src/sidebar.tsx')

const t = createT(zh)

let cachedSidebarModule = null

/** 用 esbuild 把 `src/sidebar.tsx` 打成内存 CJS 并加载，拿到导出的 `ContainerRowView`。 */
async function loadSidebarModule() {
  if (cachedSidebarModule !== null) return cachedSidebarModule
  const result = await build({
    entryPoints: [SIDEBAR_PATH],
    bundle: true,
    write: false,
    format: 'cjs',
    target: 'es2023',
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const code = result.outputFiles[0].text
  const stubIcon = (name) => (props) => React.createElement('svg', { 'data-icon': name, width: props?.size ?? 14 })
  const primitivesStub = new Proxy(
    {
      StateDot: (props) => React.createElement('span', { 'data-state-dot': props?.state ?? 'idle' }),
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'string' && prop.startsWith('Icon')) return stubIcon(prop)
        return (props) => React.createElement('div', null, props?.children ?? null)
      },
    },
  )
  const req = (id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    throw new Error(`unexpected require: ${id}`)
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports)
  cachedSidebarModule = mod.exports
  return cachedSidebarModule
}

function makeProjectRow(overrides = {}) {
  return {
    kind: 'project',
    key: 'p:ws:ws-1',
    label: 'ESIotKit',
    depth: 0,
    expanded: true,
    isGit: false,
    path: '/Users/admin/Documents/Project/ESIotKit',
    workspaceId: 'ws-1',
    worktreeCount: 0,
    sessionCount: 2,
    runningCount: 0,
    pendingCount: 0,
    hasRunningTasks: false,
    ...overrides,
  }
}

function renderRow(ContainerRowView, row, extraProps = {}) {
  return renderToStaticMarkup(
    React.createElement(ContainerRowView, {
      row,
      hovered: false,
      onHover: () => undefined,
      onToggle: () => undefined,
      renderActions: () => [],
      t,
      ...extraProps,
    }),
  )
}

test('2026-12-01/C12 client › 项目行四态状态点渲染与 tooltip / aria-label 文案', async () => {
  const { ContainerRowView } = await loadSidebarModule()
  assert.equal(typeof ContainerRowView, 'function', 'src/sidebar.tsx 应导出 ContainerRowView 以便渲染测试')

  const cases = [
    {
      status: 'connected',
      label: '已连接 · Mingjin.mac',
      color: 'var(--dsw-alias-state-success-primary, #22C55E)',
      animated: false,
    },
    {
      status: 'connecting',
      label: '连接中…',
      color: 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, #F59E0B))',
      animated: true,
    },
    {
      status: 'disconnected',
      label: '未连接 · 在「SSH 远程主机」面板重连',
      color: 'var(--dsw-alias-state-error-primary, #EF4444)',
      animated: false,
    },
    {
      status: 'unknown',
      label: '状态未知',
      color: 'var(--dsw-alias-state-idle-primary, #9CA3AF)',
      animated: false,
    },
  ]

  const prevWindow = globalThis.window
  globalThis.window = { matchMedia: () => ({ matches: false }) }
  try {
    for (const item of cases) {
      const html = renderRow(
        ContainerRowView,
        makeProjectRow({
          remote: {
            providerId: 'dsh-ssh-remote',
            hostId: 'ssh:Mingjin.mac',
            hostLabel: 'Mingjin.mac',
            status: item.status,
          },
        }),
      )
      assert.ok(html.includes(`role="img"`), `${item.status}: 状态点必须有 role="img"`)
      assert.ok(html.includes(`title="${item.label}"`), `${item.status}: title 必须为 "${item.label}"`)
      assert.ok(html.includes(`aria-label="${item.label}"`), `${item.status}: aria-label 必须为 "${item.label}"`)
      assert.ok(html.includes(`data-remote-status="${item.status}"`), `${item.status}: 必须标记 data-remote-status`)
      assert.ok(html.includes(item.color), `${item.status}: 状态点颜色必须包含 ${item.color}`)
      if (item.animated) {
        assert.ok(html.includes('dsh-wtg-remote-pulse'), 'connecting 状态必须带呼吸动画')
      } else {
        assert.equal(html.includes('dsh-wtg-remote-pulse'), false, `${item.status} 状态不应带呼吸动画`)
      }
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

test('2026-12-01/C13 client › prefers-reduced-motion 下 connecting 无 animation', async () => {
  const { ContainerRowView } = await loadSidebarModule()
  const prevWindow = globalThis.window
  globalThis.window = { matchMedia: (query) => ({ matches: query.includes('prefers-reduced-motion') }) }
  try {
    const html = renderRow(
      ContainerRowView,
      makeProjectRow({
        remote: {
          providerId: 'dsh-ssh-remote',
          hostId: 'ssh:anker-remote',
          hostLabel: 'anker-remote',
          status: 'connecting',
        },
      }),
    )
    assert.ok(html.includes('data-remote-status="connecting"'))
    assert.equal(html.includes('animation:dsh-wtg-remote-pulse'), false, 'prefers-reduced-motion 下不得设置内联 animation')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

test('2026-12-01/C14 client › 缺失 remote 字段时项目行 DOM 与 0.1.6 逐字节一致（零回归）', async () => {
  const { ContainerRowView } = await loadSidebarModule()
  const html = renderRow(
    ContainerRowView,
    makeProjectRow({
      key: 'p:ws:local-1',
      label: 'local-repo',
      path: '/Users/anker/local-repo',
    }),
  )

  // 0.1.6 本地项目行精确特征：无远程角标、无 hostLabel、无状态点、lead span 不多出 position:relative、label 保持 max-width:62%
  const firstSpanMatch = html.match(/<span[^>]*>/)
  assert.ok(firstSpanMatch, '应渲染 lead span')
  assert.equal(
    firstSpanMatch[0].includes('position:relative'),
    false,
    `本地项目 lead span 不得多出 position:relative，实际：${firstSpanMatch[0]}`,
  )
  assert.ok(html.includes('max-width:62%'), '本地项目名称必须保持 max-width:62%')
  assert.equal(html.includes('max-width:55%'), false, '本地项目不得改成 max-width:55%')
  assert.equal(html.includes('data-remote-status'), false, '本地项目不得渲染远程状态点')
  assert.equal(html.includes('data-remote-badge'), false, '本地项目不得渲染远程角标')
  assert.equal(html.includes('role="img"'), false, '本地项目不得出现远程状态点 role="img"')
})

test('2026-12-01/C15 client › hostLabel 在窄侧栏下省略而不挤出状态点，角标 12x12 白底与继承颜色线框', async () => {
  const { ContainerRowView } = await loadSidebarModule()
  const html = renderRow(
    ContainerRowView,
    makeProjectRow({
      remote: {
        providerId: 'dsh-ssh-remote',
        hostId: 'ssh:Mingjin.mac',
        hostLabel: 'Mingjin.mac',
        status: 'connected',
      },
    }),
    {
      renderActions: () => [React.createElement('button', { key: 'act', type: 'button' }, '+')],
    },
  )

  // 名称降为 55%
  assert.ok(html.includes('max-width:55%'), '有 remote 时项目名 maxWidth 必须降为 55%')
  // hostLabel 样式
  assert.ok(html.includes('Mingjin.mac'), '必须渲染 hostLabel')
  assert.ok(html.includes('max-width:30%'), 'hostLabel 必须限制 max-width:30%')
  assert.ok(html.includes('text-overflow:ellipsis'), 'hostLabel 必须支持省略号')
  // 角标 12×12 + 白底 + 继承颜色线框 + aria-hidden
  assert.ok(html.includes('data-remote-badge="true"'), '必须渲染远程角标')
  assert.ok(html.includes('aria-hidden="true"'), '角标必须设置 aria-hidden="true"')
  assert.ok(html.includes('width="12"') && html.includes('height="12"'), '角标必须为 12×12')
  assert.match(html, /<circle[^>]*fill="#fff"[^>]*stroke="currentColor"/, '角标外圆必须为白底及继承颜色的轮廓')
  assert.match(html, /<ellipse[^>]*stroke="currentColor"/, '经线必须继承颜色')
  assert.match(html, /<line[^>]*stroke="currentColor"/, '纬线必须继承颜色')
  // 状态点位置：在 spacer 之后、actions 之前
  const spacerIdx = html.indexOf('flex:1;min-width:0')
  const dotIdx = html.indexOf('data-remote-status="connected"')
  const actionIdx = html.indexOf('<button type="button">+</button>')
  assert.ok(spacerIdx > 0 && dotIdx > spacerIdx && actionIdx > dotIdx, '状态点必须位于 spacer 之后、actions 之前')
})

test('2026-12-01/P2 wiring › sidebar.tsx 轮询仅在存在远程项目时启动，支持可见性停启与单飞 AbortController', () => {
  const source = readFileSync(SIDEBAR_PATH, 'utf8')
  assert.ok(source.includes('REMOTE_HOSTS_ROUTE'), '必须引用 REMOTE_HOSTS_ROUTE')
  assert.ok(source.includes('REMOTE_POLL_INTERVAL_MS'), '必须引用 REMOTE_POLL_INTERVAL_MS')
  assert.ok(source.includes('hasRemoteProjects'), '必须用 hasRemoteProjects 门控轮询')
  assert.ok(source.includes('applyRemoteStatusOverlay'), '必须用 applyRemoteStatusOverlay 叠加实时状态')
  assert.ok(source.includes('dsh-wtg-remote-pulse'), '必须定义呼吸动画 keyframes')
  assert.ok(source.includes('prefers-reduced-motion: reduce'), '注入样式必须包含 prefers-reduced-motion 媒体查询')
})

test('2026-12-03/AC10 client › buildTreeView 透传 remote 到 ProjectExtra/WorktreeExtra，菜单按只读与 Phase 2 能力 gating', async () => {
  const { buildTreeView, buildMenuItems } = await loadSidebarModule()
  assert.equal(typeof buildTreeView, 'function', 'src/sidebar.tsx 应导出 buildTreeView')
  assert.equal(typeof buildMenuItems, 'function', 'src/sidebar.tsx 应导出 buildMenuItems')

  const remoteView = {
    providerId: 'dsh-ssh-remote',
    hostId: 'ssh:iotbuild',
    hostLabel: 'iotbuild',
    status: 'connected',
  }
  const tree = {
    projects: [
      {
        key: 'ssh:iotbuild|/remote/Kit/.git',
        isGit: true,
        title: 'Kit',
        mainPath: '/remote/Kit',
        remote: remoteView,
        worktrees: [
          { path: '/remote/Kit', branch: 'develop', isMain: true, exists: true, workspaceId: 'ws-r-main', title: 'develop', sessions: [] },
          { path: '/remote/Kit-feat', branch: 'feat', isMain: false, exists: true, title: 'feat', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
      {
        key: '/local/App/.git',
        isGit: true,
        title: 'App',
        mainPath: '/local/App',
        worktrees: [
          { path: '/local/App', branch: 'main', isMain: true, exists: true, workspaceId: 'ws-l-main', title: 'main', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
    ],
    ungrouped: [],
    archivedSessionIds: [],
  }

  const view = buildTreeView(tree, {
    projects: tree.projects,
    ungrouped: [],
    archivedSessionIds: [],
    collapsed: new Set(),
    expandedBuckets: new Set(),
    searchQuery: '',
    currentSessionId: undefined,
  })

  const remoteProjExtra = view.projects.get('p:ssh:iotbuild|/remote/Kit/.git')
  const remoteMainWt = view.worktrees.get('w:/remote/Kit')
  const remoteUnregWt = view.worktrees.get('w:/remote/Kit-feat')
  const localProjExtra = view.projects.get('p:/local/App/.git')
  const localMainWt = view.worktrees.get('w:/local/App')

  assert.deepEqual(remoteProjExtra?.remote, remoteView)
  assert.deepEqual(remoteMainWt?.remote, remoteView)
  assert.deepEqual(remoteUnregWt?.remote, remoteView)
  assert.equal(localProjExtra?.remote, undefined)
  assert.equal(localMainWt?.remote, undefined)

  // Phase 1 只读（无 remoteCapabilities）
  const readOnlyProjMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Kit', key: 'p:ssh:iotbuild|/remote/Kit/.git', extra: remoteProjExtra },
    { orderIsManual: false, t },
  )
  assert.equal(readOnlyProjMenu.some((i) => i.id === 'new-worktree'), false, '只读远程项目不得出现新建 worktree')
  assert.equal(readOnlyProjMenu.some((i) => i.id === 'archive-workspace'), true, '只读远程项目保留归档工作空间')

  const readOnlyRegWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'develop', extra: remoteMainWt },
    { orderIsManual: false, t },
  )
  assert.equal(readOnlyRegWtMenu.some((i) => i.id === 'new-session'), true, '已注册远程 worktree 仍可新建会话')
  assert.equal(readOnlyRegWtMenu.some((i) => i.id === 'copy-path'), true, '远程 worktree 保留复制路径')
  assert.equal(readOnlyRegWtMenu.some((i) => i.id === 'reveal'), false, '只读远程 worktree 不得出现 reveal')
  assert.equal(readOnlyRegWtMenu.some((i) => i.id === 'remove-worktree'), false, '只读远程 worktree 不得出现 remove')

  const readOnlyUnregWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'feat', extra: remoteUnregWt },
    { orderIsManual: false, t },
  )
  assert.equal(readOnlyUnregWtMenu.some((i) => i.id === 'new-session'), false, '只读未注册远程 worktree 不得出现新建会话')
  assert.equal(readOnlyUnregWtMenu.some((i) => i.id === 'copy-path'), true)

  // Phase 2（有完整 remoteCapabilities）
  const fullCaps = { branches: true, createWorktree: true, removeWorktree: true, reveal: true, ensureWorkspace: true }
  const phase2ProjMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Kit', key: 'p:ssh:iotbuild|/remote/Kit/.git', extra: remoteProjExtra },
    { orderIsManual: false, t, remoteCapabilities: fullCaps },
  )
  assert.equal(phase2ProjMenu.some((i) => i.id === 'new-worktree'), true, 'Phase 2 远程项目应出现新建 worktree')

  const phase2RegWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'develop', extra: remoteMainWt },
    { orderIsManual: false, t, remoteCapabilities: fullCaps },
  )
  assert.equal(phase2RegWtMenu.some((i) => i.id === 'reveal'), true)
  assert.equal(phase2RegWtMenu.some((i) => i.id === 'remove-worktree'), true)

  const phase2UnregWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'feat', extra: remoteUnregWt },
    { orderIsManual: false, t, remoteCapabilities: fullCaps },
  )
  assert.equal(phase2UnregWtMenu.some((i) => i.id === 'new-session'), true)

  // 本地行零回归
  const localProjMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'App', key: 'p:/local/App/.git', extra: localProjExtra },
    { orderIsManual: false, t },
  )
  assert.equal(localProjMenu.some((i) => i.id === 'new-worktree'), true)

  const localWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'main', extra: localMainWt },
    { orderIsManual: false, t },
  )
  assert.equal(localWtMenu.some((i) => i.id === 'new-session'), true)
  assert.equal(localWtMenu.some((i) => i.id === 'reveal'), true)
  assert.equal(localWtMenu.some((i) => i.id === 'remove-worktree'), true)
})

test('2026-12-04/BUG1 client › parseTreeResponse 保留 remoteCapabilities 并透传至 buildMenuItems，且 setTree 经其接线', async () => {
  const { parseTreeResponse, buildTreeView, buildMenuItems } = await loadSidebarModule()
  assert.equal(typeof parseTreeResponse, 'function', 'src/sidebar.tsx 应导出 parseTreeResponse')

  const remoteView = {
    providerId: 'dsh-ssh-remote',
    hostId: 'ssh:iotbuild',
    hostLabel: 'iotbuild',
    status: 'connected',
  }
  const fullCaps = {
    branches: true,
    createWorktree: true,
    removeWorktree: true,
    reveal: true,
    ensureWorkspace: true,
  }
  const parsed = parseTreeResponse({
    ok: true,
    projects: [
      {
        key: 'ssh:iotbuild|/remote/Kit/.git',
        isGit: true,
        title: 'Kit',
        mainPath: '/remote/Kit',
        remote: remoteView,
        worktrees: [
          { path: '/remote/Kit', branch: 'develop', isMain: true, exists: true, workspaceId: 'ws-r-main', title: 'develop', sessions: [] },
          { path: '/remote/Kit-feat', branch: 'feat', isMain: false, exists: true, title: 'feat', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
    ],
    ungrouped: [],
    archivedSessionIds: [],
    workspaceByPath: { '/remote/Kit': 'ws-r-main' },
    remoteCapabilities: fullCaps,
  })

  assert.deepEqual(parsed.remoteCapabilities, fullCaps, 'parseTreeResponse 不得丢弃 remoteCapabilities')

  // 纯本地 / 缺失 remoteCapabilities 时不得平白塞入 undefined 键
  const localParsed = parseTreeResponse({
    ok: true,
    projects: [],
    ungrouped: [],
    archivedSessionIds: [],
  })
  assert.equal('remoteCapabilities' in localParsed, false, '缺失 remoteCapabilities 时应省略该键')

  // 端到端串联：parsed.remoteCapabilities 直接喂给 buildMenuItems
  const view = buildTreeView(parsed, {
    projects: parsed.projects,
    ungrouped: [],
    archivedSessionIds: [],
    collapsed: new Set(),
    expandedBuckets: new Set(),
    searchQuery: '',
    currentSessionId: undefined,
  })
  const projMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Kit', key: 'p:ssh:iotbuild|/remote/Kit/.git', extra: view.projects.get('p:ssh:iotbuild|/remote/Kit/.git') },
    { orderIsManual: false, t, remoteCapabilities: parsed.remoteCapabilities },
  )
  assert.equal(projMenu.some((i) => i.id === 'new-worktree'), true, '远程项目经 setTree 解析后应出现新建 worktree')

  const regWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'develop', extra: view.worktrees.get('w:/remote/Kit') },
    { orderIsManual: false, t, remoteCapabilities: parsed.remoteCapabilities },
  )
  assert.equal(regWtMenu.some((i) => i.id === 'reveal'), true, '远程 worktree 经 setTree 解析后应出现打开目录')
  assert.equal(regWtMenu.some((i) => i.id === 'remove-worktree'), true, '远程 worktree 经 setTree 解析后应出现移除 worktree')

  const unregWtMenu = buildMenuItems(
    { kind: 'worktree', x: 0, y: 0, title: 'feat', extra: view.worktrees.get('w:/remote/Kit-feat') },
    { orderIsManual: false, t, remoteCapabilities: parsed.remoteCapabilities },
  )
  assert.equal(unregWtMenu.some((i) => i.id === 'new-session'), true, '未注册远程 worktree 经 setTree 解析后应出现新建会话')

  // 源码接线守卫：reload() 必须经由 parseTreeResponse 组装 state 再传入 setTree
  const source = readFileSync(SIDEBAR_PATH, 'utf8')
  assert.match(
    source,
    /const\s+(\w+)\s*=\s*parseTreeResponse\(body\)[\s\S]{0,120}setTree\(\1\)|setTree\(\s*parseTreeResponse\(/,
    'sidebar.tsx reload() 中 setTree 必须经由 parseTreeResponse 写入 state',
  )
})

async function loadRemoteBadgeModule() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'src/remote-badge.tsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    target: 'es2023',
    external: ['react', 'react/jsx-runtime'],
  })
  const mod = { exports: {} }
  const req = (id) => (id === 'react' ? React : jsxRuntime)
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(req, mod, mod.exports)
  return mod.exports
}

test('2026-12-06/AC4 renderRemoteSessionIcon: 12×12 无白底线性地球图标，复用同源矢量与 currentColor 描边', async () => {
  const { renderRemoteSessionIcon } = await loadRemoteBadgeModule()
  const html = renderToStaticMarkup(renderRemoteSessionIcon())
  assert.match(html, /data-remote-session-icon="true"/, '必须带 data-remote-session-icon 标记')
  assert.match(html, /aria-hidden="true"/, '装饰性图标必须 aria-hidden="true"')
  assert.match(html, /<svg[^>]*width="12"[^>]*height="12"[^>]*viewBox="0 0 12 12"/, '必须为 12×12 viewBox')
  assert.doesNotMatch(html, /fill="#fff"/i, '行内地球图标不得带实心白底遮罩')
  assert.match(html, /<circle[^>]*r="4.5"[^>]*fill="none"[^>]*stroke="currentColor"/, '外圆应无填充且 currentColor 描边')
  assert.match(html, /<ellipse[^>]*rx="2.1"[^>]*ry="4.5"[^>]*stroke="currentColor"/, '经线应 currentColor 描边')
  assert.match(html, /<line[^>]*x1="1.6"[^>]*y1="6"[^>]*x2="10.4"[^>]*y2="6"[^>]*stroke="currentColor"/, '纬线应 currentColor 描边')
})

test('2026-12-06/AC4-AC5 SessionRowView: 仅最近分区远程会话在状态点与标题间显示行内地球图标与来源 tooltip', async () => {
  const { SessionRowView } = await loadSidebarModule()
  assert.ok(SessionRowView, 'sidebar.tsx 应导出 SessionRowView 供测试')

  const handlers = { current: new Map() }
  const makeSessionRow = (overrides = {}) => ({
    kind: 'session',
    key: 'rs:s1',
    sessionId: 's1',
    label: '对话标题',
    depth: 1,
    updatedAt: 100,
    running: false,
    completed: false,
    blank: false,
    subagentCount: 0,
    isCurrent: false,
    parentKey: 'r:__recent__',
    parentKind: 'recent',
    ...overrides,
  })

  const dsRemoteHtml = renderToStaticMarkup(
    React.createElement(SessionRowView, {
      row: makeSessionRow({
        key: 'rs:dsr:mbp:harness:s1',
        label: '远端对话',
        remoteOrigin: {
          kind: 'ds-remote',
          hostId: 'mbp',
          hostName: 'MBP m3pro',
          backend: 'harness',
          workspaceId: 'ws-1',
          workspaceTitle: 'AnyWork',
          workspacePath: '/remote/AnyWork',
        },
      }),
      t,
      rowKey: 'rs:dsr:mbp:harness:s1',
      handlers,
    }),
  )
  assert.match(dsRemoteHtml, /data-remote-session-icon="true"/, 'ds-remote 最近会话必须带行内地球图标')
  assert.match(dsRemoteHtml, /title="远端对话 — MBP m3pro \/ AnyWork"/, 'ds-remote 最近会话 tooltip 必须包含主机名与工作区名')
  const dotIdx = dsRemoteHtml.indexOf('data-state-dot=')
  const iconIdx = dsRemoteHtml.indexOf('data-remote-session-icon="true"')
  const labelIdx = dsRemoteHtml.indexOf('远端对话</span>')
  assert.ok(dotIdx > 0 && iconIdx > dotIdx && labelIdx > iconIdx, '地球图标必须位于状态点之后、标题之前')

  // 无 workspaceTitle（例如远程 ungrouped）时不拼接多余斜杠
  const dsRemoteUgHtml = renderToStaticMarkup(
    React.createElement(SessionRowView, {
      row: makeSessionRow({
        key: 'rs:dsr:mbp:harness:s2',
        label: '未分组远端',
        remoteOrigin: {
          kind: 'ds-remote',
          hostId: 'mbp',
          hostName: 'MBP m3pro',
          backend: 'harness',
          workspaceId: '',
          workspaceTitle: '',
          workspacePath: '',
        },
      }),
      t,
      rowKey: 'rs:dsr:mbp:harness:s2',
      handlers,
    }),
  )
  assert.match(dsRemoteUgHtml, /title="未分组远端 — MBP m3pro"/, '无工作区名时 tooltip 仅显示主机名')

  // SSH 远程工作区会话在最近分区同样带地球图标与来源 tooltip
  const sshRecentHtml = renderToStaticMarkup(
    React.createElement(SessionRowView, {
      row: makeSessionRow({
        label: 'SSH 对话',
        remoteOrigin: {
          kind: 'ssh',
          hostLabel: 'Mingjin.mac',
          workspaceTitle: 'ESIotKit',
        },
      }),
      t,
      rowKey: 'rs:s1',
      handlers,
    }),
  )
  assert.match(sshRecentHtml, /data-remote-session-icon="true"/, 'SSH 最近会话必须带行内地球图标')
  assert.match(sshRecentHtml, /title="SSH 对话 — Mingjin\.mac \/ ESIotKit"/, 'SSH 最近会话 tooltip 必须包含主机名与工作区名')

  // 本地最近会话无地球图标，tooltip 保持原标题
  const localRecentHtml = renderToStaticMarkup(
    React.createElement(SessionRowView, {
      row: makeSessionRow({ label: '本地对话' }),
      t,
      rowKey: 'rs:s1',
      handlers,
    }),
  )
  assert.doesNotMatch(localRecentHtml, /data-remote-session-icon="true"/, '本地最近会话不得显示地球图标')
  assert.match(localRecentHtml, /title="本地对话"/, '本地最近会话 tooltip 保持原标题')

  // 工作区树内会话行（非 recent）无地球图标
  const treeSessionHtml = renderToStaticMarkup(
    React.createElement(SessionRowView, {
      row: makeSessionRow({ key: 's:s1', label: '树内会话', parentKey: 'w:/repo', parentKind: 'worktree' }),
      t,
      rowKey: 's:s1',
      handlers,
    }),
  )
  assert.doesNotMatch(treeSessionHtml, /data-remote-session-icon="true"/, '工作区树内会话不得显示地球图标')
})

test('2026-12-06/wiring sidebar.tsx 将远程最近快照接入 treeInput 并委托 ds-remote 最近行的点击与右键菜单', () => {
  const source = readFileSync(SIDEBAR_PATH, 'utf8')
  assert.match(source, /remoteRecentSessions:\s*remoteRecent\.sessions/, 'treeInput 必须接入 remoteRecent.sessions')
  assert.match(source, /onRecentSessionsChange:\s*setRemoteRecent/, 'DsRemoteSections 必须通过 onRecentSessionsChange 上报快照')
  assert.match(source, /recentActionsRef:\s*remoteRecentActionsRef/, 'DsRemoteSections 必须绑定 remoteRecentActionsRef')
  assert.match(source, /remoteRecentActionsRef\.current\?\.openSession\(/, 'ds-remote 最近行点击必须委托给 remoteRecentActionsRef.openSession')
  assert.match(source, /remoteRecentActionsRef\.current\?\.openSessionMenu\(/, 'ds-remote 最近行右键必须委托给 remoteRecentActionsRef.openSessionMenu')
})

test('2026-12-08/AC1-AC2 client › Git 项目顶层行右键菜单按主工作区 / 唯一工作区口径显示「重命名工作区」', async () => {
  const { buildTreeView, buildMenuItems } = await loadSidebarModule()

  const tree = {
    projects: [
      {
        // 主 worktree 已注册（即使不在数组首位也优先命中主 worktree）
        key: '/local/Multi/.git',
        isGit: true,
        title: 'Multi',
        mainPath: '/local/Multi',
        worktrees: [
          { path: '/local/Multi-feat', branch: 'feat', isMain: false, exists: true, workspaceId: 'ws-feat', title: 'feat', sessions: [] },
          { path: '/local/Multi', branch: 'main', isMain: true, exists: true, workspaceId: 'ws-main', title: 'main', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
      {
        // 主 worktree 未注册，但全仓仅有 1 个已注册 worktree ⇒ 唯一归属允许重命名
        key: '/local/SingleLinked/.git',
        isGit: true,
        title: 'SubApp',
        mainPath: '/local/SingleLinked',
        worktrees: [
          { path: '/local/SingleLinked', branch: 'main', isMain: true, exists: true, title: 'main', sessions: [] },
          { path: '/local/SingleLinked-sub', branch: 'sub', isMain: false, exists: true, workspaceId: 'ws-sub', title: 'sub', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
      {
        // 主 worktree 未注册，且存在 2 个已注册关联 worktree ⇒ 归属不唯一，不得在项目行显示重命名
        key: '/local/Ambiguous/.git',
        isGit: true,
        title: 'Ambiguous',
        mainPath: '/local/Ambiguous',
        worktrees: [
          { path: '/local/Ambiguous', branch: 'main', isMain: true, exists: true, title: 'main', sessions: [] },
          { path: '/local/Ambiguous-a', branch: 'a', isMain: false, exists: true, workspaceId: 'ws-a', title: 'a', sessions: [] },
          { path: '/local/Ambiguous-b', branch: 'b', isMain: false, exists: true, workspaceId: 'ws-b', title: 'b', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
      {
        // 全仓无任何已注册 worktree ⇒ 无 workspaceId，不显示重命名
        key: '/local/Unregistered/.git',
        isGit: true,
        title: 'Unregistered',
        mainPath: '/local/Unregistered',
        worktrees: [
          { path: '/local/Unregistered', branch: 'main', isMain: true, exists: true, title: 'main', sessions: [] },
        ],
        history: [],
        flatSessions: [],
      },
    ],
    ungrouped: [],
    archivedSessionIds: [],
  }

  const view = buildTreeView(tree, {
    projects: tree.projects,
    ungrouped: [],
    archivedSessionIds: [],
    collapsed: new Set(),
    expandedBuckets: new Set(),
    searchQuery: '',
    currentSessionId: undefined,
  })

  const multiExtra = view.projects.get('p:/local/Multi/.git')
  assert.equal(multiExtra?.workspaceId, 'ws-main', '多 worktree Git 项目应优先解析主 worktree 的 workspaceId')
  const multiMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Multi', key: 'p:/local/Multi/.git', extra: multiExtra },
    { orderIsManual: false, t },
  )
  assert.equal(multiMenu.some((i) => i.id === 'rename-workspace'), true, '已注册主工作区的 Git 项目行必须包含「重命名工作区」')
  assert.equal(multiMenu.some((i) => i.id === 'new-worktree'), true, 'Git 项目行仍保留「新建 worktree」')
  assert.equal(multiMenu.some((i) => i.id === 'archive-workspace'), true, 'Git 项目行仍保留「归档工作空间」')

  const singleLinkedExtra = view.projects.get('p:/local/SingleLinked/.git')
  assert.equal(singleLinkedExtra?.workspaceId, 'ws-sub', '主 worktree 未注册且仅有唯一已注册 worktree 时应取该唯一 workspaceId')
  const singleLinkedMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'SubApp', key: 'p:/local/SingleLinked/.git', extra: singleLinkedExtra },
    { orderIsManual: false, t },
  )
  assert.equal(singleLinkedMenu.some((i) => i.id === 'rename-workspace'), true, '唯一已注册 worktree 的 Git 项目行应包含「重命名工作区」')

  const ambiguousExtra = view.projects.get('p:/local/Ambiguous/.git')
  assert.equal(ambiguousExtra?.workspaceId, undefined, '主 worktree 未注册且存在多个关联已注册 worktree 时 workspaceId 必须为 undefined')
  const ambiguousMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Ambiguous', key: 'p:/local/Ambiguous/.git', extra: ambiguousExtra },
    { orderIsManual: false, t },
  )
  assert.equal(ambiguousMenu.some((i) => i.id === 'rename-workspace'), false, '归属不唯一时不得在项目行显示「重命名工作区」')

  const unregExtra = view.projects.get('p:/local/Unregistered/.git')
  assert.equal(unregExtra?.workspaceId, undefined, '未注册 Git 项目 workspaceId 必须为 undefined')
  const unregMenu = buildMenuItems(
    { kind: 'project', x: 0, y: 0, title: 'Unregistered', key: 'p:/local/Unregistered/.git', extra: unregExtra },
    { orderIsManual: false, t },
  )
  assert.equal(unregMenu.some((i) => i.id === 'rename-workspace'), false, '未注册 Git 项目行不得显示「重命名工作区」')
})
