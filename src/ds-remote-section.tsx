/**
 * 侧栏 `Remote-<HostName>` 可折叠远程主机分区组件（基于 `ds-harness-remote`）。
 *
 * 视觉与交互与 `src/sidebar.tsx` 保持完全一致：
 * - 复用 `@deepseek-ai/dsh-client-ui-primitives` + `src/icons.ts`（`folderOpen`/`folderClose`/`branch`/`clock`/`chevron*`/`plus`/`ellipsis`/`StateDot`）；
 * - 复用同一套行高（28px）、缩进（`8 + depth * 14`）、字号（13px/600）、`[主]` 胶囊、hover 显隐动作按钮、选中态左侧蓝条与 `展开更多 N 个` 渐进展开行；
 * - 启动默认断开，点击独立「连接」按钮后通过宿主 `/dsh-worktree-groups/ds-remote/*` 接入；
 * - 处于完整 Remote 模式（`dshRemoteTargetActive`）时自动隐藏。
 */

import * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { jsx as jsxRaw, jsxs as jsxsRaw } from 'react/jsx-runtime'

import { iconSize, resolveIcon, type IconName } from './icons.js'
import {
  applyRemoteLiveSessions,
  DEFAULT_NEW_REMOTE_SESSION_TITLE,
  filterRemoteProjects,
  filterRemoteWorkspaces,
  filterVisibleRemoteTreeSessions,
  findRemoteHostForSession,
  insertOptimisticRemoteSession,
  loadPinnedRemoteHosts,
  pinRemoteHost,
  remoteSessionNeedsSync,
  remoteWorkspaceKey,
  resolveRemoteSessionDisplayTitle,
  savePinnedRemoteHosts,
  sharedRemoteViewStore,
  togglePinnedHostCollapsed,
  togglePinnedHostNonHarness,
  unpinRemoteHost,
  visibleRemoteSessions,
  type PinnedRemoteHost,
  type RemoteSessionItem,
  type RemoteSessionTarget,
  type RemoteWorkspaceItem,
} from './ds-remote-model.js'
import type { ProjectNode, SessionRow, WorktreeNode } from './types.js'

type Any = any
type JsxLike = (type: Any, props?: Any, key?: Any) => ReactNode

const P: Any = Primitives

function splitKey(props: Any, key: Any): { rest: Any; key: Any } {
  if (props === null || typeof props !== 'object') return { rest: props, key }
  if (!Object.prototype.hasOwnProperty.call(props, 'key')) return { rest: props, key }
  const { key: innerKey, ...rest } = props as Record<string, unknown>
  return { rest, key: key !== undefined ? key : innerKey }
}

const jsx: JsxLike = (type, props, key) => {
  const s = splitKey(props, key)
  return (jsxRaw as JsxLike)(type, s.rest, s.key)
}
const jsxs: JsxLike = (type, props, key) => {
  const s = splitKey(props, key)
  return (jsxsRaw as JsxLike)(type, s.rest, s.key)
}

function icon(name: IconName, props?: Any): ReactNode {
  const resolved = resolveIcon(P, name)
  if (resolved.candidate === undefined) return null
  return jsx(resolved.Component, { size: iconSize(name), ...props })
}

function StateDotView(props: { running?: boolean }): ReactNode {
  if (typeof P?.StateDot === 'function' || (typeof P?.StateDot === 'object' && P.StateDot !== null)) {
    return jsx(P.StateDot, { state: props.running === true ? 'ongoing' : 'idle', size: 10 })
  }
  return jsx('span', {
    style: {
      width: 6,
      height: 6,
      borderRadius: '50%',
      background:
        props.running === true
          ? 'var(--dsw-alias-state-business-primary, #4176e6)'
          : 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.45))',
    },
  })
}

// ── 与 `src/sidebar.tsx` 一致的视觉几何与样式 ──────────────────────────

const ROW_HEIGHT = 28

function indentOf(depth: number): number {
  return 8 + depth * 14
}

function rowStyle(active: boolean, hovered: boolean, indent: number): CSSProperties {
  const leftMargin = Math.max(0, indent - 6)
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minHeight: ROW_HEIGHT,
    boxSizing: 'border-box',
    marginLeft: leftMargin,
    padding: active ? '0 8px 0 10px' : '0 6px',
    borderRadius: 8,
    cursor: 'pointer',
    userSelect: 'none',
    color: 'var(--dsw-alias-label-primary)',
    background: active
      ? 'var(--dsw-alias-bg-selected, rgba(65, 118, 230, 0.14))'
      : hovered
        ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12))'
        : 'transparent',
    fontWeight: active ? 600 : 400,
    position: 'relative',
  }
}

function iconButtonStyle(visible: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    padding: 0,
    flex: 'none',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))',
    cursor: 'pointer',
    opacity: visible ? 1 : 0,
    transition: 'opacity 0.12s ease',
  }
}

function dimText(size = 12): CSSProperties {
  return { fontSize: size, color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))' }
}

function pillStyle(): CSSProperties {
  return {
    flex: 'none',
    fontSize: 10,
    lineHeight: '14px',
    padding: '0 5px',
    borderRadius: 4,
    color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))',
    border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
  }
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

// ── 通用悬浮行组件（与 sidebar.tsx 的 HoverContainerRow / SessionRowView 同构）──

function TreeContainerRow(props: {
  depth: number
  expanded: boolean
  leadIcon: ReactNode
  label: string
  sublabel?: string
  badge?: string
  title?: string
  bold?: boolean
  runningHighlight?: boolean
  dimmed?: boolean
  onToggle(): void
  renderActions?: (hovered: boolean) => ReactNode[]
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  const chevron = props.expanded ? icon('chevronDown') : icon('chevronRight')
  const actionNodes = props.renderActions ? props.renderActions(hovered) : []

  return jsxs('div', {
    role: 'treeitem',
    'aria-expanded': props.expanded,
    title: props.title ?? props.label,
    style: {
      ...rowStyle(false, hovered, indentOf(props.depth)),
      ...(props.dimmed ? { opacity: 0.78 } : {}),
    },
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onClick: props.onToggle,
    children: [
      jsx('span', {
        key: 'lead',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          flex: 'none',
          lineHeight: 0,
          ...(props.runningHighlight
            ? { color: 'var(--dsw-alias-state-business-primary, #4176e6)' }
            : dimText(12)),
        },
        children: props.leadIcon,
      }),
      jsx('span', {
        key: 'chevron',
        style: { display: 'inline-flex', alignItems: 'center', flex: 'none', lineHeight: 0, ...dimText(12) },
        children: chevron,
      }),
      jsx('span', {
        key: 'label',
        style: {
          flex: props.sublabel !== undefined ? '0 1 auto' : 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 13,
          fontWeight: props.bold === false ? 500 : 600,
        },
        children: props.label,
      }),
      props.sublabel !== undefined
        ? jsx('span', {
            key: 'sublabel',
            style: {
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              ...dimText(11),
            },
            children: props.sublabel,
          })
        : null,
      props.badge !== undefined ? jsx('span', { key: 'badge', style: pillStyle(), children: props.badge }) : null,
      actionNodes.length > 0
        ? jsx('span', {
            key: 'actions',
            style: { display: 'inline-flex', alignItems: 'center', gap: 2, flex: 'none' },
            children: actionNodes,
          })
        : null,
    ],
  })
}

function TreeSessionRow(props: {
  depth: number
  label: string
  running?: boolean
  isCurrent: boolean
  onOpen(): void
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  return jsxs('div', {
    role: 'treeitem',
    'aria-selected': props.isCurrent,
    title: props.label,
    style: rowStyle(props.isCurrent, hovered, indentOf(props.depth)),
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onClick: props.onOpen,
    children: [
      props.isCurrent
        ? jsx('span', {
            key: 'active-bar',
            'aria-hidden': true,
            style: {
              position: 'absolute',
              left: 2,
              top: 5,
              bottom: 5,
              width: 3,
              borderRadius: 2,
              background: 'var(--dsw-alias-state-business-primary, #4176e6)',
              pointerEvents: 'none',
            },
          })
        : null,
      jsx('span', {
        key: 'dot',
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 14, height: 14, flex: 'none' },
        children: jsx(StateDotView, { running: props.running }),
      }),
      jsx('span', {
        key: 'label',
        style: {
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 13,
          lineHeight: '18px',
        },
        children: props.label,
      }),
    ],
  })
}

function TreeMoreRow(props: {
  depth: number
  hiddenCount: number
  nextBatchCount: number
  canCollapse: boolean
  onExpand(): void
  onCollapse(): void
}): ReactNode {
  const [hovered, setHovered] = useState<'expand' | 'collapse' | null>(null)
  const renderBtn = (kind: 'expand' | 'collapse', text: string, onClick: () => void, extra: CSSProperties) =>
    jsx('div', {
      key: kind,
      role: 'button',
      tabIndex: 0,
      style: {
        ...dimText(12),
        cursor: 'pointer',
        borderRadius: 6,
        padding: '2px 6px',
        background: hovered === kind ? 'var(--dsw-alias-fill-tertiary, rgba(127,127,127,0.12))' : 'transparent',
        ...extra,
      },
      onMouseEnter: () => setHovered(kind),
      onMouseLeave: () => setHovered(null),
      onClick: (ev: Any) => {
        ev?.stopPropagation?.()
        onClick()
      },
      children: text,
    })

  return jsxs('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      minHeight: ROW_HEIGHT - 2,
      marginLeft: Math.max(0, indentOf(props.depth) - 6),
      padding: '0 6px',
    },
    children: [
      props.hiddenCount > 0 ? renderBtn('expand', `展开更多 ${props.nextBatchCount} 个`, props.onExpand, {}) : null,
      props.canCollapse ? renderBtn('collapse', '收起', props.onCollapse, { marginLeft: 'auto' }) : null,
    ],
  })
}

function HostSectionHeaderRow(props: {
  hostName: string
  collapsed: boolean
  phase: HostPhase
  onToggle(): void
  onConnectOrDisconnect(): void
  onToggleMenu(): void
  menuNode: ReactNode
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  const isConnected = props.phase === 'connected'
  const isConnecting = props.phase === 'connecting'
  const chevron = !props.collapsed ? icon('chevronDown') : icon('chevronRight')

  return jsxs('div', {
    role: 'treeitem',
    'aria-expanded': !props.collapsed,
    style: {
      ...rowStyle(false, hovered, indentOf(0)),
      marginTop: 14,
      paddingTop: 4,
      borderTop: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.16))',
    },
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onClick: props.onToggle,
    children: [
      jsx('span', {
        key: 'dot',
        style: {
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: statusDotColor(props.phase),
          flex: 'none',
          marginLeft: 2,
        },
      }),
      jsx('span', {
        key: 'chevron',
        style: { display: 'inline-flex', alignItems: 'center', flex: 'none', lineHeight: 0, ...dimText(12) },
        children: chevron,
      }),
      jsx('span', {
        key: 'label',
        title: `Remote-${props.hostName}`,
        style: {
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 12.5,
          fontWeight: 600,
          color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary))',
        },
        children: `Remote-${props.hostName}`,
      }),
      jsx('button', {
        key: 'conn',
        type: 'button',
        disabled: isConnecting,
        onClick: (ev: Any) => {
          ev.stopPropagation()
          props.onConnectOrDisconnect()
        },
        style: {
          border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
          background: 'transparent',
          borderRadius: 5,
          padding: '1px 7px',
          fontSize: 11,
          lineHeight: '16px',
          cursor: 'pointer',
          flex: 'none',
          opacity: isConnecting ? 0.6 : 1,
          color: isConnected
            ? 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))'
            : 'var(--dsw-alias-state-business-primary, #4176e6)',
        },
        children: isConnecting ? '连接中…' : isConnected ? '断开' : '连接',
      }),
      jsx('button', {
        key: 'menu',
        type: 'button',
        title: '远程主机选项',
        onClick: (ev: Any) => {
          ev.stopPropagation()
          props.onToggleMenu()
        },
        style: iconButtonStyle(true),
        children: icon('ellipsis'),
      }),
      props.menuNode,
    ],
  })
}

// ── API 与状态辅助 ──────────────────────────────────────────────────────

const API = {
  hosts: '/dsh-worktree-groups/ds-remote/hosts',
  connect: '/dsh-worktree-groups/ds-remote/connect',
  disconnect: '/dsh-worktree-groups/ds-remote/disconnect',
  workspaceOpen: '/dsh-worktree-groups/ds-remote/workspace-open',
  sessionBind: '/dsh-worktree-groups/ds-remote/session/bind',
  sessions: '/dsh-worktree-groups/ds-remote/sessions',
  sessionCreate: '/dsh-worktree-groups/ds-remote/session/create',
} as const

type HostPhase = 'disconnected' | 'connecting' | 'connected' | 'error'
type TreeMode = 'tier1' | 'tier2' | 'flat'

interface HostRuntimeState {
  phase: HostPhase
  treeMode?: TreeMode
  projects?: ProjectNode[]
  ungrouped?: SessionRow[]
  workspaceByPath?: Record<string, string>
  archivedSessionIds?: string[]
  workspaces: RemoteWorkspaceItem[]
  error?: string
  errorCode?: string
}

interface DiscoveredHost {
  hostId: string
  name: string
  platform?: string
  online: boolean
}

interface WorkspaceSessionState {
  loading: boolean
  loaded: boolean
  sessions: RemoteSessionItem[]
  error?: string
}

async function parseJsonResponse(res: Response): Promise<Record<string, Any>> {
  const text = await res.text()
  if (text.trim() === '') {
    if (res.status === 404) {
      return {
        ok: false,
        code: 'HOST_ROUTE_NOT_LOADED',
        message: '宿主尚未加载最新的 Remote 路由（HTTP 404），请重启 DSH 或在插件管理中重载 dsh-worktree-groups。',
      }
    }
    return { ok: false, message: `宿主返回空响应（HTTP ${res.status}）` }
  }
  try {
    return JSON.parse(text) as Record<string, Any>
  } catch {
    return { ok: false, message: `宿主返回非 JSON 响应（HTTP ${res.status}）` }
  }
}

async function postJson(url: string, body: Record<string, unknown>): Promise<Record<string, Any>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return parseJsonResponse(res)
}

async function getJson(url: string): Promise<Record<string, Any>> {
  const res = await fetch(url, { method: 'GET', cache: 'no-store' })
  return parseJsonResponse(res)
}

function isDocumentFullRemote(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement?.classList?.contains('dshRemoteTargetActive') === true
}

function statusDotColor(phase: HostPhase): string {
  switch (phase) {
    case 'connected':
      return 'var(--dsw-alias-state-success-primary, #22C55E)'
    case 'connecting':
      return 'var(--dsw-alias-state-warning-primary, #F59E0B)'
    case 'error':
      return 'var(--dsw-alias-state-error-primary, #EF4444)'
    case 'disconnected':
    default:
      return 'var(--dsw-alias-state-idle-primary, #9CA3AF)'
  }
}

function backendBadgeText(backend: string): string {
  if (backend === 'codex') return 'Codex'
  if (backend === 'claude') return 'Claude'
  if (backend === 'cursor') return 'Cursor'
  if (backend === 'antigravity') return 'Antigravity'
  return backend
}

function fallbackWorkspaceIdForProject(proj: ProjectNode, workspaceByPath?: Record<string, string>): string {
  if (proj.key.startsWith('ws:')) return proj.key.slice('ws:'.length)
  if (proj.mainPath !== undefined && workspaceByPath?.[proj.mainPath]) return workspaceByPath[proj.mainPath]!
  for (const wt of proj.worktrees) {
    if (wt.workspaceId) return wt.workspaceId
    if (workspaceByPath?.[wt.path]) return workspaceByPath[wt.path]!
  }
  return ''
}

function projectHasRunning(proj: ProjectNode): boolean {
  if (proj.flatSessions.some((s) => s.running)) return true
  if (proj.history.some((s) => s.running)) return true
  return proj.worktrees.some((wt) => wt.sessions.some((s) => s.running))
}

export interface DsRemoteSectionsProps {
  readonly searchQuery: string
  readonly activeSessionId?: string
  readonly liveSessionsById?: Readonly<Record<string, Record<string, unknown>>>
  readonly onOpenNativeRemoteSession: (target: RemoteSessionTarget) => void
  readonly onOpenRemoteSession: (target: RemoteSessionTarget) => void
}

export function DsRemoteSections(props: DsRemoteSectionsProps): ReactNode {
  const { searchQuery, activeSessionId, liveSessionsById, onOpenNativeRemoteSession, onOpenRemoteSession } = props

  const [fullRemoteMode, setFullRemoteMode] = useState<boolean>(() => isDocumentFullRemote())
  const [pinnedHosts, setPinnedHosts] = useState<PinnedRemoteHost[]>(() =>
    loadPinnedRemoteHosts(typeof localStorage !== 'undefined' ? localStorage : undefined),
  )
  const [runtimeByHost, setRuntimeByHost] = useState<Record<string, HostRuntimeState>>({})
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({})
  const [wsSessions, setWsSessions] = useState<Record<string, WorkspaceSessionState>>({})
  const [expandSteps, setExpandSteps] = useState<Record<string, number>>({})
  const [menuHostId, setMenuHostId] = useState<string | null>(null)
  const [creatingKey, setCreatingKey] = useState<string | null>(null)
  const [activeSession, setActiveSession] = useState<RemoteSessionTarget | null>(() =>
    sharedRemoteViewStore.getActive(),
  )

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerError, setPickerError] = useState<string | null>(null)
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredHost[]>([])

  const menuRef = useRef<HTMLDivElement | null>(null)
  const connectSeqRef = useRef<Record<string, number>>({})
  const runtimeByHostRef = useRef<Record<string, HostRuntimeState>>(runtimeByHost)
  runtimeByHostRef.current = runtimeByHost
  const liveSessionsByIdRef = useRef<Readonly<Record<string, Record<string, unknown>>> | undefined>(liveSessionsById)
  liveSessionsByIdRef.current = liveSessionsById
  const inFlightSilentRef = useRef<Record<string, boolean>>({})
  const lastSilentRefreshAtRef = useRef<Record<string, number>>({})
  const prevLiveFlagsRef = useRef<Record<string, { blank?: boolean; running?: boolean }>>({})
  const prevActiveSessionIdRef = useRef<string | undefined>(activeSessionId)
  const refreshTimersRef = useRef<number[]>([])

  useEffect(() => {
    return sharedRemoteViewStore.subscribe(() => {
      setActiveSession(sharedRemoteViewStore.getActive())
    })
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = () => setFullRemoteMode(isDocumentFullRemote())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (menuHostId === null || typeof document === 'undefined') return
    const onDown = (ev: MouseEvent) => {
      if (menuRef.current !== null && ev.target instanceof Node && menuRef.current.contains(ev.target)) return
      setMenuHostId(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuHostId])

  const updatePinned = useCallback((updater: (prev: PinnedRemoteHost[]) => PinnedRemoteHost[]) => {
    setPinnedHosts((prev) => {
      const next = updater(prev)
      savePinnedRemoteHosts(typeof localStorage !== 'undefined' ? localStorage : undefined, next)
      return next
    })
  }, [])

  const toggleNode = useCallback((nodeKey: string) => {
    setExpandedNodes((prev) => {
      const nextOpen = prev[nodeKey] !== true
      if (!nextOpen) {
        setExpandSteps((steps) => ({ ...steps, [nodeKey]: 0 }))
      }
      return { ...prev, [nodeKey]: nextOpen }
    })
  }, [])

  const loadWorkspaceSessions = useCallback(async (hostId: string, ws: RemoteWorkspaceItem) => {
    const key = `${hostId}|${remoteWorkspaceKey(ws.backend, ws.workspaceId)}`
    setWsSessions((prev) => ({
      ...prev,
      [key]: { loading: true, loaded: prev[key]?.loaded ?? false, sessions: prev[key]?.sessions ?? [] },
    }))
    try {
      const res = await postJson(API.sessions, {
        hostId,
        backend: ws.backend,
        workspaceId: ws.workspaceId,
        offset: 0,
        limit: 50,
      })
      if (res['ok'] === true && Array.isArray(res['sessions'])) {
        setWsSessions((prev) => ({
          ...prev,
          [key]: { loading: false, loaded: true, sessions: res['sessions'] as RemoteSessionItem[] },
        }))
      } else {
        setWsSessions((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            loaded: true,
            sessions: prev[key]?.sessions ?? [],
            error: typeof res['message'] === 'string' ? res['message'] : '加载会话失败',
          },
        }))
      }
    } catch (err) {
      setWsSessions((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          loaded: true,
          sessions: prev[key]?.sessions ?? [],
          error: err instanceof Error ? err.message : String(err),
        },
      }))
    }
  }, [])

  const connectHost = useCallback(
    async (hostId: string, options?: { silent?: boolean }) => {
      const silent = options?.silent === true
      const seq = (connectSeqRef.current[hostId] ?? 0) + 1
      connectSeqRef.current[hostId] = seq

      if (!silent) {
        setRuntimeByHost((prev) => ({
          ...prev,
          [hostId]: {
            phase: 'connecting',
            workspaces: prev[hostId]?.workspaces ?? [],
            ...(prev[hostId]?.treeMode !== undefined ? { treeMode: prev[hostId]!.treeMode } : {}),
            ...(prev[hostId]?.projects !== undefined ? { projects: prev[hostId]!.projects } : {}),
            ...(prev[hostId]?.ungrouped !== undefined ? { ungrouped: prev[hostId]!.ungrouped } : {}),
            ...(prev[hostId]?.workspaceByPath !== undefined ? { workspaceByPath: prev[hostId]!.workspaceByPath } : {}),
            ...(prev[hostId]?.archivedSessionIds !== undefined
              ? { archivedSessionIds: prev[hostId]!.archivedSessionIds }
              : {}),
          },
        }))
        updatePinned((prev) => togglePinnedHostCollapsed(prev, hostId, false))
      }
      if (silent) {
        inFlightSilentRef.current[hostId] = true
        lastSilentRefreshAtRef.current[hostId] = Date.now()
      }
      try {
        const res = await postJson(API.connect, { hostId })
        if (connectSeqRef.current[hostId] !== seq) return
        const st = res['state'] as Record<string, Any> | undefined
        if (res['ok'] === true && st !== undefined) {
          const rawProjects = Array.isArray(st['projects']) ? (st['projects'] as ProjectNode[]) : undefined
          const rawUngrouped = Array.isArray(st['ungrouped']) ? (st['ungrouped'] as SessionRow[]) : undefined
          const merged =
            rawProjects !== undefined || rawUngrouped !== undefined
              ? applyRemoteLiveSessions(rawProjects ?? [], rawUngrouped ?? [], liveSessionsByIdRef.current)
              : undefined
          setRuntimeByHost((prev) => ({
            ...prev,
            [hostId]: {
              phase: 'connected',
              treeMode:
                st['treeMode'] === 'tier1' || st['treeMode'] === 'tier2' || st['treeMode'] === 'flat'
                  ? (st['treeMode'] as TreeMode)
                  : 'flat',
              ...(rawProjects !== undefined ? { projects: merged!.projects } : {}),
              ...(rawUngrouped !== undefined ? { ungrouped: merged!.ungrouped } : {}),
              ...(st['workspaceByPath'] !== null && typeof st['workspaceByPath'] === 'object'
                ? { workspaceByPath: st['workspaceByPath'] as Record<string, string> }
                : {}),
              ...(Array.isArray(st['archivedSessionIds'])
                ? { archivedSessionIds: st['archivedSessionIds'] as string[] }
                : {}),
              workspaces: Array.isArray(st['workspaces']) ? (st['workspaces'] as RemoteWorkspaceItem[]) : [],
            },
          }))
        } else {
          // 静默刷新且服务端仍报告 connected 时，保持已连接态不闪烁
          if (silent && st?.['phase'] === 'connected') return
          const msg =
            res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE'
              ? '未检测到 ds-harness-remote 插件，请先安装并启用'
              : res['code'] === 'REMOTE_NOT_SIGNED_IN'
                ? '请先在左侧 Remote 面板登录 ds-harness-remote'
                : typeof res['message'] === 'string'
                  ? res['message']
                  : '连接失败'
          setRuntimeByHost((prev) => ({
            ...prev,
            [hostId]: {
              ...(prev[hostId] ?? { workspaces: [] }),
              phase: 'error',
              workspaces: Array.isArray(st?.['workspaces'])
                ? (st['workspaces'] as RemoteWorkspaceItem[])
                : (prev[hostId]?.workspaces ?? []),
              error: msg,
              ...(typeof res['code'] === 'string' ? { errorCode: res['code'] } : {}),
            },
          }))
        }
      } catch (err) {
        if (connectSeqRef.current[hostId] !== seq) return
        if (silent) return
        setRuntimeByHost((prev) => ({
          ...prev,
          [hostId]: {
            ...(prev[hostId] ?? { workspaces: [] }),
            phase: 'error',
            workspaces: prev[hostId]?.workspaces ?? [],
            error: err instanceof Error ? err.message : String(err),
          },
        }))
      } finally {
        if (silent) {
          inFlightSilentRef.current[hostId] = false
        }
      }
    },
    [updatePinned],
  )

  useEffect(() => {
    return () => {
      for (const timerId of refreshTimersRef.current) {
        clearTimeout(timerId)
      }
      refreshTimersRef.current = []
    }
  }, [])

  const scheduleSilentRefresh = useCallback(
    (hostId: string, delayMs: number) => {
      if (typeof setTimeout !== 'function') return
      const timerId = setTimeout(() => {
        refreshTimersRef.current = refreshTimersRef.current.filter((id) => id !== timerId)
        if (runtimeByHostRef.current[hostId]?.phase !== 'connected') return
        if (inFlightSilentRef.current[hostId] === true) return
        void connectHost(hostId, { silent: true })
      }, delayMs) as unknown as number
      refreshTimersRef.current.push(timerId)
    },
    [connectHost],
  )

  // 1. 将宿主 sessionsSnapshot.byId 实时状态叠加并回写至 runtimeByHost，
  //    同时在远端会话从 blank -> 非空白 或 running -> 结束时触发静默刷新同步远端标题。
  useEffect(() => {
    if (liveSessionsById === undefined || liveSessionsById === null) return

    setRuntimeByHost((prev) => {
      let next: Record<string, HostRuntimeState> | undefined
      for (const [hostId, rt] of Object.entries(prev)) {
        if (rt.phase !== 'connected') continue
        if (!Array.isArray(rt.projects) && !Array.isArray(rt.ungrouped)) continue
        const curProjects = rt.projects ?? []
        const curUngrouped = rt.ungrouped ?? []
        const patched = applyRemoteLiveSessions(curProjects, curUngrouped, liveSessionsById)
        if (patched.projects === curProjects && patched.ungrouped === curUngrouped) continue
        next ??= { ...prev }
        next[hostId] = {
          ...rt,
          ...(Array.isArray(rt.projects) ? { projects: patched.projects } : {}),
          ...(Array.isArray(rt.ungrouped) ? { ungrouped: patched.ungrouped } : {}),
        }
      }
      return next ?? prev
    })

    for (const [id, entry] of Object.entries(liveSessionsById)) {
      if (entry === null || typeof entry !== 'object') continue
      const hostId = findRemoteHostForSession(runtimeByHostRef.current, id)
      if (hostId === undefined) continue
      const curBlank = typeof entry['blank'] === 'boolean' ? entry['blank'] : undefined
      const curRunning = typeof entry['running'] === 'boolean' ? entry['running'] : undefined
      const prevFlags = prevLiveFlagsRef.current[id]
      if (prevFlags?.blank === true && curBlank === false) {
        scheduleSilentRefresh(hostId, 2500)
      }
      if (prevFlags?.running === true && curRunning === false) {
        scheduleSilentRefresh(hostId, 350)
      }
      prevLiveFlagsRef.current[id] = {
        ...(curBlank !== undefined ? { blank: curBlank } : {}),
        ...(curRunning !== undefined ? { running: curRunning } : {}),
      }
    }
  }, [liveSessionsById, scheduleSilentRefresh])

  // 2. 从远端会话切换到其他会话时，静默刷新原远端主机树，确保远端标题与非空白状态落盘同步。
  useEffect(() => {
    const prevId = prevActiveSessionIdRef.current
    prevActiveSessionIdRef.current = activeSessionId
    if (prevId === undefined || prevId === activeSessionId) return
    const prevHostId = findRemoteHostForSession(runtimeByHostRef.current, prevId)
    if (prevHostId !== undefined && !inFlightSilentRef.current[prevHostId]) {
      void connectHost(prevHostId, { silent: true })
    }
  }, [activeSessionId, connectHost])

  // 3. 当前激活的远端会话若仍为空白、无标题或运行中，按 4s 轻量轮询静默刷新，同步完成后自动停止。
  const activeRemoteHostId = useMemo(
    () => findRemoteHostForSession(runtimeByHost, activeSessionId),
    [runtimeByHost, activeSessionId],
  )
  const activeRemoteNeedsSync = useMemo(
    () =>
      activeRemoteHostId !== undefined &&
      remoteSessionNeedsSync(runtimeByHost[activeRemoteHostId], activeSessionId),
    [runtimeByHost, activeRemoteHostId, activeSessionId],
  )

  useEffect(() => {
    if (!activeRemoteNeedsSync || activeRemoteHostId === undefined) return
    if (typeof setInterval !== 'function') return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (runtimeByHostRef.current[activeRemoteHostId]?.phase !== 'connected') return
      if (inFlightSilentRef.current[activeRemoteHostId] === true) return
      void connectHost(activeRemoteHostId, { silent: true })
    }, 4000)
    return () => clearInterval(timer)
  }, [activeRemoteNeedsSync, activeRemoteHostId, connectHost])

  // 4. 窗口重新聚焦时节流静默刷新已连接远端主机，同步远端机器上的改名/新会话。
  useEffect(() => {
    if (typeof window === 'undefined') return
    const refreshConnected = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const now = Date.now()
      for (const [hostId, rt] of Object.entries(runtimeByHostRef.current)) {
        if (rt.phase !== 'connected') continue
        if (inFlightSilentRef.current[hostId] === true) continue
        if (now - (lastSilentRefreshAtRef.current[hostId] ?? 0) < 5000) continue
        void connectHost(hostId, { silent: true })
      }
    }
    window.addEventListener('focus', refreshConnected)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', refreshConnected)
    }
    return () => {
      window.removeEventListener('focus', refreshConnected)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', refreshConnected)
      }
    }
  }, [connectHost])

  const disconnectHost = useCallback(
    async (hostId: string) => {
      try {
        await postJson(API.disconnect, { hostId })
      } catch {
        // 忽略网络错误
      }
      setRuntimeByHost((prev) => ({
        ...prev,
        [hostId]: { phase: 'disconnected', workspaces: [] },
      }))
      updatePinned((prev) => togglePinnedHostCollapsed(prev, hostId, true))
    },
    [updatePinned],
  )

  const openHostPicker = useCallback(async () => {
    setPickerOpen(true)
    setPickerLoading(true)
    setPickerError(null)
    try {
      const res = await getJson(API.hosts)
      if (res['globalMode'] === 'remote') {
        setFullRemoteMode(true)
        setPickerOpen(false)
        return
      }
      if (res['ok'] === true && Array.isArray(res['hosts'])) {
        setDiscoveredHosts(res['hosts'] as DiscoveredHost[])
      } else {
        setDiscoveredHosts([])
        if (res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE') {
          setPickerError('未检测到 ds-harness-remote 插件，请先在插件管理中安装并启用。')
        } else if (res['code'] === 'REMOTE_NOT_SIGNED_IN') {
          setPickerError('尚未登录 ds-harness-remote，请先前往 Remote 面板登录账号。')
        } else {
          setPickerError(typeof res['message'] === 'string' ? res['message'] : '无法获取远程主机列表')
        }
      }
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : String(err))
    } finally {
      setPickerLoading(false)
    }
  }, [])

  const openTargetSession = useCallback(
    async (target: RemoteSessionTarget) => {
      if (target.backend === 'harness') {
        try {
          let bound = await postJson(API.sessionBind, {
            hostId: target.hostId,
            sessionId: target.sessionId,
            ...(target.workspaceId !== '' ? { workspaceId: target.workspaceId } : {}),
          })
          // 若持久化连接曾断开导致 nativeRouting 为 false，自动重连一次后再绑定
          if (bound['ok'] === true && bound['nativeRouting'] !== true) {
            const reconnected = await postJson(API.connect, { hostId: target.hostId })
            if (reconnected['ok'] === true) {
              bound = await postJson(API.sessionBind, {
                hostId: target.hostId,
                sessionId: target.sessionId,
                ...(target.workspaceId !== '' ? { workspaceId: target.workspaceId } : {}),
              })
            }
          }
        } catch {
          // 即使绑定请求偶发异常，Harness 会话仍直接交由原生 DSH 会话窗口打开，绝不回退自绘面板
        }
        onOpenNativeRemoteSession(target)
        return
      }
      onOpenRemoteSession(target)
    },
    [onOpenNativeRemoteSession, onOpenRemoteSession],
  )

  const handleCreateHarnessSession = useCallback(
    async (
      host: PinnedRemoteHost,
      input: { key: string; workspaceId?: string; path: string; title: string },
    ) => {
      if (creatingKey === input.key) return
      setCreatingKey(input.key)
      try {
        let workspaceId = input.workspaceId ?? ''
        if (workspaceId === '' && input.path !== '') {
          const opened = await postJson(API.workspaceOpen, { hostId: host.hostId, path: input.path })
          if (opened['ok'] === true && typeof opened['workspaceId'] === 'string') {
            workspaceId = opened['workspaceId']
          }
        }
        if (workspaceId === '') return
        const res = await postJson(API.sessionCreate, {
          hostId: host.hostId,
          backend: 'harness',
          workspaceId,
        })
        const sessionId = typeof res['sessionId'] === 'string' ? res['sessionId'] : ''
        if (res['ok'] === true && sessionId !== '') {
          setExpandedNodes((prev) => ({ ...prev, [input.key]: true }))
          setRuntimeByHost((prev) => {
            const cur = prev[host.hostId]
            if (cur === undefined || !Array.isArray(cur.projects)) return prev
            return {
              ...prev,
              [host.hostId]: {
                ...cur,
                projects: insertOptimisticRemoteSession(cur.projects, {
                  workspaceId,
                  path: input.path,
                  sessionId,
                  title: DEFAULT_NEW_REMOTE_SESSION_TITLE,
                }),
              },
            }
          })
          const target: RemoteSessionTarget = {
            hostId: host.hostId,
            hostName: host.name,
            backend: 'harness',
            workspaceId,
            workspaceTitle: input.title,
            workspacePath: input.path,
            sessionId,
            sessionTitle: DEFAULT_NEW_REMOTE_SESSION_TITLE,
            blank: true,
          }
          if (res['nativeRouting'] === true) {
            onOpenNativeRemoteSession(target)
          } else {
            void openTargetSession(target)
          }
          void connectHost(host.hostId, { silent: true })
        }
      } finally {
        setCreatingKey(null)
      }
    },
    [creatingKey, onOpenNativeRemoteSession, openTargetSession, connectHost],
  )

  const handleCreateFlatSession = useCallback(
    async (host: PinnedRemoteHost, ws: RemoteWorkspaceItem) => {
      const key = `${host.hostId}|${remoteWorkspaceKey(ws.backend, ws.workspaceId)}`
      if (creatingKey === key) return
      setCreatingKey(key)
      try {
        const res = await postJson(API.sessionCreate, {
          hostId: host.hostId,
          backend: ws.backend,
          workspaceId: ws.workspaceId,
        })
        const sessionId = typeof res['sessionId'] === 'string' ? res['sessionId'] : ''
        if (res['ok'] === true && sessionId !== '') {
          setExpandedNodes((prev) => ({ ...prev, [key]: true }))
          void loadWorkspaceSessions(host.hostId, ws)
          onOpenRemoteSession({
            hostId: host.hostId,
            hostName: host.name,
            backend: ws.backend,
            workspaceId: ws.workspaceId,
            workspaceTitle: ws.title,
            workspacePath: ws.path,
            sessionId,
            sessionTitle: '新远端会话',
          })
        }
      } finally {
        setCreatingKey(null)
      }
    },
    [creatingKey, loadWorkspaceSessions, onOpenRemoteSession],
  )

  const pinnedIdSet = useMemo(() => new Set(pinnedHosts.map((h) => h.hostId)), [pinnedHosts])

  if (fullRemoteMode) return null

  const renderSessionRows = (
    host: PinnedRemoteHost,
    nodeKey: string,
    depth: number,
    sessions: readonly RemoteSessionItem[],
    ctxInfo: { backend: string; workspaceId: string; workspaceTitle: string; workspacePath: string },
  ): ReactNode[] => {
    const steps = expandSteps[nodeKey] ?? 0
    const sessView = visibleRemoteSessions(sessions, steps)
    if (sessView.visible.length === 0) {
      return [
        jsx('div', {
          key: `${nodeKey}:empty`,
          style: { ...dimText(12), padding: '3px 6px', marginLeft: Math.max(0, indentOf(depth) - 6) },
          children: '暂无会话',
        }),
      ]
    }
    const nodes: ReactNode[] = sessView.visible.map((s) => {
      const bareS = s.sessionId.startsWith('session-') ? s.sessionId.slice('session-'.length) : s.sessionId
      const bareActive =
        typeof activeSessionId === 'string' && activeSessionId !== ''
          ? activeSessionId.startsWith('session-')
            ? activeSessionId.slice('session-'.length)
            : activeSessionId
          : undefined
      const isSelected =
        (bareActive !== undefined && bareActive === bareS) ||
        (activeSession !== null &&
          activeSession.hostId === host.hostId &&
          activeSession.sessionId === s.sessionId)
      const title = resolveRemoteSessionDisplayTitle(s)
      return jsx(TreeSessionRow, {
        key: `${nodeKey}:s:${s.sessionId}`,
        depth,
        label: title,
        running: s.running === true || s.status === 'running',
        isCurrent: isSelected,
        onOpen: () =>
          void openTargetSession({
            hostId: host.hostId,
            hostName: host.name,
            backend: ctxInfo.backend,
            workspaceId: ctxInfo.workspaceId,
            workspaceTitle: ctxInfo.workspaceTitle,
            workspacePath: ctxInfo.workspacePath,
            sessionId: s.sessionId,
            sessionTitle: title,
            blank: s.blank === true,
          }),
      })
    })
    if (sessView.hiddenCount > 0 || sessView.expandedAll) {
      nodes.push(
        jsx(TreeMoreRow, {
          key: `${nodeKey}:more`,
          depth,
          hiddenCount: sessView.hiddenCount,
          nextBatchCount: sessView.nextBatchCount,
          canCollapse: steps > 0 || sessView.expandedAll,
          onExpand: () => setExpandSteps((prev) => ({ ...prev, [nodeKey]: steps + 1 })),
          onCollapse: () => setExpandSteps((prev) => ({ ...prev, [nodeKey]: 0 })),
        }),
      )
    }
    return nodes
  }

  return jsxs('div', {
    'data-ds-remote-sections': 'true',
    children: [
      ...pinnedHosts.map((host) => {
        const rt: HostRuntimeState = runtimeByHost[host.hostId] ?? {
          phase: 'disconnected',
          workspaces: [],
        }
        const isConnected = rt.phase === 'connected'
        const isConnecting = rt.phase === 'connecting'
        const isError = rt.phase === 'error'
        const isMenuOpen = menuHostId === host.hostId
        const hasWorktreeTree =
          (rt.treeMode === 'tier1' || rt.treeMode === 'tier2') && Array.isArray(rt.projects)

        const visibleProjects = hasWorktreeTree
          ? filterRemoteProjects(rt.projects ?? [], searchQuery, rt.archivedSessionIds ?? [], activeSessionId)
          : []

        const archivedSet = new Set(rt.archivedSessionIds ?? [])
        const visibleUngrouped = hasWorktreeTree
          ? filterVisibleRemoteTreeSessions(rt.ungrouped ?? [], archivedSet, activeSessionId).filter((s) => {
              const q = searchQuery.trim().toLowerCase()
              return q === '' || (s.title ?? '').toLowerCase().includes(q) || s.sessionId.toLowerCase().includes(q)
            })
          : []

        const flatSourceWorkspaces = hasWorktreeTree
          ? rt.workspaces.filter((ws) => ws.backend !== 'harness')
          : rt.workspaces
        const hostSessionsByWsKey: Record<string, readonly RemoteSessionItem[]> = {}
        for (const ws of flatSourceWorkspaces) {
          const wk = remoteWorkspaceKey(ws.backend, ws.workspaceId)
          const st = wsSessions[`${host.hostId}|${wk}`]
          if (st !== undefined) hostSessionsByWsKey[wk] = st.sessions
        }
        const visibleFlatWorkspaces = filterRemoteWorkspaces(
          flatSourceWorkspaces,
          host.includeNonHarness,
          searchQuery,
          hostSessionsByWsKey,
        )

        const hasAnyVisibleContent =
          visibleProjects.length > 0 || visibleUngrouped.length > 0 || visibleFlatWorkspaces.length > 0

        const menuNode = isMenuOpen
          ? jsxs('div', {
              ref: menuRef,
              onClick: (ev: Any) => ev.stopPropagation(),
              style: {
                position: 'absolute',
                right: 6,
                top: '100%',
                zIndex: 50,
                minWidth: 168,
                padding: 4,
                borderRadius: 8,
                background: 'var(--dsw-alias-bg-elevated, #ffffff)',
                border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
                boxShadow: '0 6px 18px rgba(0,0,0,0.18)',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              },
              children: [
                isConnected
                  ? jsx('button', {
                      type: 'button',
                      onClick: () => {
                        setMenuHostId(null)
                        void connectHost(host.hostId, { silent: true })
                      },
                      style: menuItemStyle,
                      children: '刷新工作区',
                    })
                  : null,
                jsx('button', {
                  type: 'button',
                  onClick: () => {
                    setMenuHostId(null)
                    updatePinned((prev) => togglePinnedHostNonHarness(prev, host.hostId))
                  },
                  style: menuItemStyle,
                  children: host.includeNonHarness ? '✓ 显示 Codex / ACP 工作区' : '显示 Codex / ACP 工作区',
                }),
                jsx('button', {
                  type: 'button',
                  onClick: () => {
                    setMenuHostId(null)
                    void disconnectHost(host.hostId)
                    updatePinned((prev) => unpinRemoteHost(prev, host.hostId))
                  },
                  style: { ...menuItemStyle, color: 'var(--dsw-alias-state-error-primary, #EF4444)' },
                  children: '移除此远程分区',
                }),
              ],
            })
          : null

        const bodyRows: ReactNode[] = []
        if (!host.collapsed) {
          if (rt.phase === 'disconnected') {
            bodyRows.push(
              jsx('div', {
                key: 'disc',
                style: { ...dimText(12), padding: '4px 6px', marginLeft: indentOf(0) },
                children: `未连接，点击「连接」接入 ${host.name}`,
              }),
            )
          }
          if (isConnecting && !hasAnyVisibleContent) {
            bodyRows.push(
              jsx('div', {
                key: 'conn-wait',
                style: { ...dimText(12), padding: '4px 6px', marginLeft: indentOf(0) },
                children: `正在通过 ds-harness-remote 连接 ${host.name}…`,
              }),
            )
          }
          if (isError) {
            bodyRows.push(
              jsxs('div', {
                key: 'err',
                style: {
                  fontSize: 12,
                  color: 'var(--dsw-alias-state-error-primary, #EF4444)',
                  padding: '4px 6px',
                  marginLeft: indentOf(0),
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                },
                children: [
                  jsx('span', { children: rt.error ?? '连接已断开' }),
                  jsx('button', {
                    type: 'button',
                    onClick: () => void connectHost(host.hostId),
                    style: {
                      border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
                      background: 'transparent',
                      color: 'inherit',
                      borderRadius: 5,
                      padding: '2px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      alignSelf: 'flex-start',
                    },
                    children: '重试连接',
                  }),
                ],
              }),
            )
          }
          if ((isConnected || isError) && !hasAnyVisibleContent && !isConnecting) {
            bodyRows.push(
              jsx('div', {
                key: 'empty',
                style: { ...dimText(12), padding: '4px 6px', marginLeft: indentOf(0) },
                children: searchQuery.trim() !== '' ? '无匹配的远端工作区' : '该主机暂无可展示的工作区',
              }),
            )
          }

          // ── 三级 Worktree 树（Harness）──
          if (isConnected || isError || (isConnecting && hasAnyVisibleContent)) {
            for (const proj of visibleProjects) {
              const projKey = `${host.hostId}|p:${proj.key}`
              const isProjOpen = expandedNodes[projKey] === true || searchQuery.trim() !== ''
              const projFallbackWsId = fallbackWorkspaceIdForProject(proj, rt.workspaceByPath)
              const hasRunning = projectHasRunning(proj)

              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: projKey,
                  depth: 0,
                  expanded: isProjOpen,
                  leadIcon: icon(isProjOpen ? 'folderOpen' : 'folderClose'),
                  label: proj.title,
                  title: proj.mainPath ?? proj.title,
                  runningHighlight: hasRunning,
                  dimmed: isError,
                  onToggle: () => toggleNode(projKey),
                  renderActions: (hovered: boolean) =>
                    !proj.isGit && isConnected
                      ? [
                          jsx('button', {
                            key: 'new',
                            type: 'button',
                            title: '新建会话',
                            disabled: creatingKey === projKey,
                            style: iconButtonStyle(hovered),
                            onClick: (ev: Any) => {
                              ev.stopPropagation()
                              void handleCreateHarnessSession(host, {
                                key: projKey,
                                workspaceId: projFallbackWsId,
                                path: proj.mainPath ?? '',
                                title: proj.title,
                              })
                            },
                            children: icon('plus'),
                          }),
                        ]
                      : [],
                }),
              )

              if (isProjOpen && proj.isGit) {
                for (const wt of proj.worktrees as WorktreeNode[]) {
                  const wtKey = `${host.hostId}|w:${wt.path}`
                  const isWtOpen = expandedNodes[wtKey] === true || searchQuery.trim() !== ''
                  const wtWsId = wt.workspaceId ?? rt.workspaceByPath?.[wt.path] ?? projFallbackWsId
                  const wtLabel = wt.branch || wt.title
                  const dirBase = basenameOf(wt.path)
                  const sublabel = dirBase !== '' && dirBase !== wtLabel ? dirBase : undefined
                  const wtRunning = wt.sessions.some((s) => s.running)

                  bodyRows.push(
                    jsx(TreeContainerRow, {
                      key: wtKey,
                      depth: 1,
                      expanded: isWtOpen,
                      leadIcon: icon('branch'),
                      label: wtLabel,
                      ...(sublabel !== undefined ? { sublabel } : {}),
                      ...(wt.isMain ? { badge: '主' } : {}),
                      title: wt.path,
                      runningHighlight: wtRunning,
                      dimmed: isError,
                      onToggle: () => toggleNode(wtKey),
                      renderActions: (hovered: boolean) =>
                        isConnected
                          ? [
                              jsx('button', {
                                key: 'new',
                                type: 'button',
                                title: '新建会话',
                                disabled: creatingKey === wtKey,
                                style: iconButtonStyle(hovered),
                                onClick: (ev: Any) => {
                                  ev.stopPropagation()
                                  void handleCreateHarnessSession(host, {
                                    key: wtKey,
                                    ...(wt.workspaceId !== undefined || rt.workspaceByPath?.[wt.path] !== undefined
                                      ? { workspaceId: wt.workspaceId ?? rt.workspaceByPath?.[wt.path] }
                                      : {}),
                                    path: wt.path,
                                    title: `${proj.title} · ${wtLabel}`,
                                  })
                                },
                                children: icon('plus'),
                              }),
                            ]
                          : [],
                    }),
                  )

                  if (isWtOpen) {
                    bodyRows.push(
                      ...renderSessionRows(host, wtKey, 2, wt.sessions, {
                        backend: 'harness',
                        workspaceId: wtWsId,
                        workspaceTitle: `${proj.title} · ${wtLabel}`,
                        workspacePath: wt.path,
                      }),
                    )
                  }
                }

                if (proj.history.length > 0) {
                  const histKey = `${host.hostId}|h:${proj.key}`
                  const isHistOpen = expandedNodes[histKey] === true || searchQuery.trim() !== ''
                  bodyRows.push(
                    jsx(TreeContainerRow, {
                      key: histKey,
                      depth: 1,
                      expanded: isHistOpen,
                      leadIcon: icon('clock'),
                      label: 'history-worktree-session',
                      bold: false,
                      dimmed: true,
                      onToggle: () => toggleNode(histKey),
                    }),
                  )
                  if (isHistOpen) {
                    bodyRows.push(
                      ...renderSessionRows(host, histKey, 2, proj.history, {
                        backend: 'harness',
                        workspaceId: projFallbackWsId,
                        workspaceTitle: `${proj.title} · history`,
                        workspacePath: proj.mainPath ?? '',
                      }),
                    )
                  }
                }
              } else if (isProjOpen && !proj.isGit) {
                bodyRows.push(
                  ...renderSessionRows(host, projKey, 1, proj.flatSessions, {
                    backend: 'harness',
                    workspaceId: projFallbackWsId,
                    workspaceTitle: proj.title,
                    workspacePath: proj.mainPath ?? '',
                  }),
                )
              }
            }

            // 未分组
            if (visibleUngrouped.length > 0) {
              const ugKey = `${host.hostId}|ungrouped`
              const isUgOpen = expandedNodes[ugKey] === true || searchQuery.trim() !== ''
              const fallbackWs = rt.workspaces.find((w) => w.backend === 'harness')
              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: ugKey,
                  depth: 0,
                  expanded: isUgOpen,
                  leadIcon: icon(isUgOpen ? 'folderOpen' : 'folderClose'),
                  label: '未分组',
                  bold: false,
                  dimmed: true,
                  onToggle: () => toggleNode(ugKey),
                }),
              )
              if (isUgOpen) {
                bodyRows.push(
                  ...renderSessionRows(host, ugKey, 1, visibleUngrouped, {
                    backend: 'harness',
                    workspaceId: fallbackWs?.workspaceId ?? '',
                    workspaceTitle: '未分组',
                    workspacePath: fallbackWs?.path ?? '',
                  }),
                )
              }
            }

            // 非 Harness 后端（或 flat 回退）
            for (const ws of visibleFlatWorkspaces) {
              const wsKey = `${host.hostId}|${remoteWorkspaceKey(ws.backend, ws.workspaceId)}`
              const isWsOpen = expandedNodes[wsKey] === true
              const sessState = wsSessions[wsKey]
              const canCreate = ws.backend !== 'codex' && isConnected

              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: wsKey,
                  depth: 0,
                  expanded: isWsOpen,
                  leadIcon: icon(isWsOpen ? 'folderOpen' : 'folderClose'),
                  label: ws.title,
                  ...(ws.backend !== 'harness' ? { badge: backendBadgeText(ws.backend) } : {}),
                  title: ws.path,
                  dimmed: isError,
                  onToggle: () => {
                    const nextOpen = !isWsOpen
                    toggleNode(wsKey)
                    if (nextOpen && isConnected && !sessState?.loaded && !sessState?.loading) {
                      void loadWorkspaceSessions(host.hostId, ws)
                    }
                  },
                  renderActions: (hovered: boolean) =>
                    canCreate
                      ? [
                          jsx('button', {
                            key: 'new',
                            type: 'button',
                            title: '新建会话',
                            disabled: creatingKey === wsKey,
                            style: iconButtonStyle(hovered),
                            onClick: (ev: Any) => {
                              ev.stopPropagation()
                              void handleCreateFlatSession(host, ws)
                            },
                            children: icon('plus'),
                          }),
                        ]
                      : [],
                }),
              )

              if (isWsOpen) {
                if (sessState?.loading && (sessState.sessions?.length ?? 0) === 0) {
                  bodyRows.push(
                    jsx('div', {
                      key: `${wsKey}:loading`,
                      style: { ...dimText(12), padding: '3px 6px', marginLeft: Math.max(0, indentOf(1) - 6) },
                      children: '加载会话中…',
                    }),
                  )
                } else if (sessState?.error !== undefined) {
                  bodyRows.push(
                    jsx('div', {
                      key: `${wsKey}:err`,
                      style: {
                        fontSize: 12,
                        color: 'var(--dsw-alias-state-error-primary, #EF4444)',
                        padding: '3px 6px',
                        marginLeft: Math.max(0, indentOf(1) - 6),
                      },
                      children: sessState.error,
                    }),
                  )
                } else {
                  bodyRows.push(
                    ...renderSessionRows(host, wsKey, 1, sessState?.sessions ?? [], {
                      backend: ws.backend,
                      workspaceId: ws.workspaceId,
                      workspaceTitle: ws.title,
                      workspacePath: ws.path,
                    }),
                  )
                }
              }
            }
          }
        }

        return jsxs(
          'div',
          {
            key: `ds-remote-host:${host.hostId}`,
            children: [
              jsx(HostSectionHeaderRow, {
                hostName: host.name,
                collapsed: host.collapsed,
                phase: rt.phase,
                onToggle: () => updatePinned((prev) => togglePinnedHostCollapsed(prev, host.hostId)),
                onConnectOrDisconnect: () => {
                  if (isConnected) void disconnectHost(host.hostId)
                  else void connectHost(host.hostId)
                },
                onToggleMenu: () => setMenuHostId((prev) => (prev === host.hostId ? null : host.hostId)),
                menuNode,
              }),
              ...bodyRows,
            ],
          },
        )
      }),

      // 添加远程主机入口
      jsx('div', {
        style: { padding: '4px 6px', marginLeft: Math.max(0, indentOf(0) - 6) },
        children: jsx('button', {
          type: 'button',
          onClick: () => void openHostPicker(),
          style: {
            border: 'none',
            background: 'transparent',
            ...dimText(12),
            cursor: 'pointer',
            padding: '2px 4px',
            borderRadius: 6,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          },
          children: '+ 添加远程主机',
        }),
      }),

      // 添加远程主机弹窗
      pickerOpen
        ? jsx('div', {
            onClick: () => setPickerOpen(false),
            style: {
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              background: 'rgba(0,0,0,0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            children: jsxs('div', {
              onClick: (ev: Any) => ev.stopPropagation(),
              style: {
                width: 360,
                maxWidth: '90vw',
                borderRadius: 10,
                padding: 16,
                background: 'var(--dsw-alias-bg-elevated, #ffffff)',
                border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
                boxShadow: '0 12px 32px rgba(0,0,0,0.28)',
                color: 'var(--dsw-alias-label-primary, inherit)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              },
              children: [
                jsxs('div', {
                  style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
                  children: [
                    jsx('strong', { style: { fontSize: 14 }, children: '添加远程主机分区（ds-harness-remote）' }),
                    jsx('button', {
                      type: 'button',
                      onClick: () => setPickerOpen(false),
                      style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 14 },
                      children: '✕',
                    }),
                  ],
                }),
                pickerLoading ? jsx('div', { style: dimText(12), children: '正在查询远程主机…' }) : null,
                pickerError !== null
                  ? jsx('div', {
                      style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #EF4444)' },
                      children: pickerError,
                    })
                  : null,
                !pickerLoading && pickerError === null && discoveredHosts.length === 0
                  ? jsx('div', { style: dimText(12), children: '当前账号下暂无可用远程主机。' })
                  : null,
                ...discoveredHosts.map((host) => {
                  const alreadyPinned = pinnedIdSet.has(host.hostId)
                  return jsxs(
                    'div',
                    {
                      key: host.hostId,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.2))',
                      },
                      children: [
                        jsxs('div', {
                          style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
                          children: [
                            jsxs('span', {
                              style: { fontSize: 13, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 },
                              children: [
                                jsx('span', {
                                  style: {
                                    width: 7,
                                    height: 7,
                                    borderRadius: '50%',
                                    background: host.online ? '#22C55E' : '#9CA3AF',
                                  },
                                }),
                                host.name,
                              ],
                            }),
                            jsx('span', {
                              style: dimText(11),
                              children: `${host.platform ?? 'unknown'} · ${host.online ? '在线' : '离线'}`,
                            }),
                          ],
                        }),
                        jsx('button', {
                          type: 'button',
                          disabled: alreadyPinned,
                          onClick: () => {
                            updatePinned((prev) =>
                              pinRemoteHost(prev, {
                                hostId: host.hostId,
                                name: host.name,
                                ...(host.platform !== undefined ? { platform: host.platform } : {}),
                              }),
                            )
                            setPickerOpen(false)
                          },
                          style: {
                            border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
                            background: 'transparent',
                            color: 'inherit',
                            borderRadius: 6,
                            padding: '4px 10px',
                            fontSize: 12,
                            cursor: 'pointer',
                            opacity: alreadyPinned ? 0.5 : 1,
                          },
                          children: alreadyPinned ? '已添加' : '添加',
                        }),
                      ],
                    },
                  )
                }),
              ],
            }),
          })
        : null,
    ],
  })
}

const menuItemStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-label-primary, inherit)',
  textAlign: 'left',
  padding: '6px 8px',
  borderRadius: 6,
  fontSize: 12,
  cursor: 'pointer',
}
