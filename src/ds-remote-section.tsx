/** Fixed remote host sections share the sidebar's layout and dialog controls. */

import * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createT, type Translate } from './locales.js'
import type { DsRemoteHostSummary } from './ds-remote-bridge.js'
import { ConfirmActionDialog, CreateWorktreeDialog, RemoveWorktreeDialog, RenameDialog } from './sidebar-dialogs.js'
import { jsx as jsxRaw, jsxs as jsxsRaw } from 'react/jsx-runtime'

import { iconSize, resolveIcon, type IconName } from './icons.js'
import { renderRemoteFolderIcon } from './remote-badge.js'
import {
  applyRemoteLiveSessions,
  buildRemoteMenuItems,
  collectRemoteRecentSessions,
  remoteRecentSnapshotsEqual,
  type DsRemoteRecentSnapshot,
  createPinnedRemoteHostsStorage,
  createRemoteUiStorage,
  remoteSessionProjection,
  sortRemoteSessions,
  remoteSessionRunning,
  DEFAULT_NEW_REMOTE_SESSION_TITLE,
  PINNED_REMOTE_HOSTS_KEY,
  REMOTE_UI_KEY,
  type RemoteMenuAction,
  type RemoteMenuTarget,
  type RemoteUiBackend,
  type RemoteUiHost,
  type RemoteUiNode,
  filterRemoteProjects,
  filterRemoteWorkspaces,
  filterVisibleRemoteTreeSessions,
  findRemoteHostForSession,
  insertOptimisticRemoteSession,
  pinRemoteHost,
  remoteSessionNeedsSync,
  remoteWorkspaceKey,
  resolveRemoteSessionDisplayTitle,
  sharedRemoteViewStore,
  togglePinnedHostNonHarness,
  unpinRemoteHost,
  visibleRemoteSessions,
  type LiveRemoteProjectionsBySession,
  type LiveRemoteSessionStatusMap,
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

function StateDotView(props: { running?: boolean; pending?: boolean; completed?: boolean }): ReactNode {
  const state = props.pending ? 'warning' : props.running ? 'ongoing' : props.completed ? 'done' : 'idle'
  if (typeof P?.StateDot === 'function' || (typeof P?.StateDot === 'object' && P.StateDot !== null)) {
    return jsx(P.StateDot, { state, size: 10 })
  }
  const color = {
    warning: 'var(--dsw-alias-state-warn-primary, #d19a2f)',
    ongoing: 'var(--dsw-alias-state-business-primary, #4176e6)',
    done: 'var(--dsw-alias-state-success-primary, #22c55e)',
    idle: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.45))',
  }[state]
  return jsx('span', { style: { width: 6, height: 6, borderRadius: '50%', background: color } })
}

function PinIcon(): ReactNode {
  const Pin = P.IconPinFilledRegular ?? P.IconPinOutlineRegular ?? P.IconPinOutline16
  return Pin ? jsx(Pin, { size: 12 }) : '📌'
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

type MenuAnchor = { x: number; y: number; trigger?: HTMLElement }
type OpenRowMenu = (anchor: MenuAnchor) => void
type RowMenuTarget = RemoteMenuTarget & { nodeKey?: string; workspaceTitle?: string; sessionTarget?: RemoteSessionTarget }

function menuAnchorAt(element: HTMLElement): MenuAnchor {
  const rect = element.getBoundingClientRect()
  return { x: rect.left, y: rect.bottom, trigger: element }
}

function rowInteraction(activate: () => void, openMenu?: OpenRowMenu) {
  return {
    tabIndex: 0,
    onContextMenu: openMenu === undefined ? undefined : (event: MouseEvent & { currentTarget: HTMLElement }) => {
      event.preventDefault()
      event.stopPropagation()
      openMenu(event.clientX === 0 && event.clientY === 0
        ? menuAnchorAt(event.currentTarget)
        : { x: event.clientX, y: event.clientY, trigger: event.currentTarget })
    },
    onKeyDown: (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
      if (event.target !== event.currentTarget) return
      if (openMenu && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
        event.preventDefault()
        event.stopPropagation()
        openMenu(menuAnchorAt(event.currentTarget))
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        activate()
      }
    },
  }
}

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
  onMenu?: OpenRowMenu
  renderActions?: (hovered: boolean) => ReactNode[]
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const chevron = props.expanded ? icon('chevronDown') : icon('chevronRight')
  const actionNodes = props.renderActions?.(hovered || focused) ?? []

  return jsxs('div', {
    role: 'treeitem',
    ...rowInteraction(props.onToggle, props.onMenu),
    onFocus: () => setFocused(true),
    onBlur: (event: Any) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) },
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
  pending?: boolean
  completed?: boolean
  pinned?: boolean
  subagentCount?: number
  sessionId: string
  t: Translate
  isCurrent: boolean
  onOpen(): void
  onMenu: OpenRowMenu
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  return jsxs('div', {
    role: 'treeitem',
    ...rowInteraction(props.onOpen, props.onMenu),
    onFocus: () => setFocused(true),
    onBlur: (event: Any) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) },
    'aria-selected': props.isCurrent,
    'data-session-id': props.sessionId,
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
        title: props.pending ? props.t('dsRemote.pending') : props.running ? props.t('a11y.runningTask') : props.completed ? props.t('dsRemote.completed') : undefined,
        children: jsx(StateDotView, { running: props.running, pending: props.pending, completed: props.completed }),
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
      props.pinned ? jsx('span', { key: 'pin', title: props.t('dsRemote.pinned'), style: { ...dimText(), display: 'inline-flex' }, children: jsx(PinIcon, {}) }) : null,
      (props.subagentCount ?? 0) > 0 ? jsx('span', {
        key: 'subagents', title: props.t('a11y.subagents', { n: props.subagentCount ?? 0 }),
        style: { ...pillStyle(), fontSize: 11, lineHeight: '16px', padding: '0 6px', borderRadius: 8 },
        children: props.subagentCount,
      }) : null,
      jsx('button', {
        key: 'menu', type: 'button', title: props.t('dsRemote.rowMenu'), 'aria-label': props.t('dsRemote.rowMenu'),
        style: iconButtonStyle(hovered || focused),
        onClick: (event: MouseEvent & { currentTarget: HTMLElement }) => { event.stopPropagation(); props.onMenu(menuAnchorAt(event.currentTarget)) },
        children: icon('ellipsis'),
      }),
    ],
  })
}

function TreeMoreRow(props: {
  t: Translate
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
      props.hiddenCount > 0 ? renderBtn('expand', props.t('sessions.expandMore', { n: props.nextBatchCount }), props.onExpand, {}) : null,
      props.canCollapse ? renderBtn('collapse', props.t('sessions.collapse'), props.onCollapse, { marginLeft: 'auto' }) : null,
    ],
  })
}

function HostSectionHeaderRow(props: {
  hostName: string
  collapsed: boolean
  phase: HostPhase
  onToggle(): void
  onConnectOrDisconnect(): void
  onMenu: OpenRowMenu
  t: Translate
}): ReactNode {
  const [hovered, setHovered] = useState(false)
  const isConnected = props.phase === 'connected'
  const isConnecting = props.phase === 'connecting'
  const isDiscovering = props.phase === 'discovering'
  const chevron = !props.collapsed ? icon('chevronDown') : icon('chevronRight')

  return jsxs('div', {
    role: 'treeitem',
    ...rowInteraction(props.onToggle, props.onMenu),
    title: 'Remote-' + props.hostName,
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
        disabled: isDiscovering,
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
        children: props.t(isDiscovering ? 'dsRemote.loadingHosts' : isConnecting ? 'dsRemote.cancelConnection' : isConnected ? 'dsRemote.disconnect' : 'dsRemote.connect'),
      }),
      jsx('button', {
        key: 'menu',
        type: 'button',
        title: props.t('dsRemote.hostMenu'),
        'aria-label': props.t('dsRemote.hostMenu'),
        onClick: (ev: Any) => {
          ev.stopPropagation()
          props.onMenu(menuAnchorAt(ev.currentTarget))
        },
        style: iconButtonStyle(true),
        children: icon('ellipsis'),
      }),
    ],
  })
}

// ── API 与状态辅助 ──────────────────────────────────────────────────────

const remoteApi = '/dsh-worktree-groups/ds-remote'
const API = {
  hosts: '/dsh-worktree-groups/ds-remote/hosts',
  connect: '/dsh-worktree-groups/ds-remote/connect',
  disconnect: '/dsh-worktree-groups/ds-remote/disconnect',
  workspaceOpen: '/dsh-worktree-groups/ds-remote/workspace-open',
  sessionBind: '/dsh-worktree-groups/ds-remote/session/bind',
  sessions: '/dsh-worktree-groups/ds-remote/sessions',
  sessionCreate: '/dsh-worktree-groups/ds-remote/session/create',
  switchFull: remoteApi + '/switch-full',
  worktreeBranches: remoteApi + '/worktree/branches',
  worktreeCreate: remoteApi + '/worktree/create',
  worktreeRemove: remoteApi + '/worktree/remove',
  workspaceRename: remoteApi + '/workspace/rename',
  workspaceArchive: remoteApi + '/workspace/archive',
  workspaceUnarchive: remoteApi + '/workspace/unarchive',
  sessionArchive: remoteApi + '/session/archive',
  sessionUnarchive: remoteApi + '/session/unarchive',
  sessionRename: remoteApi + '/session/rename',
  sessionPin: remoteApi + '/session/pin',
  sessionFork: remoteApi + '/session/fork',
} as const

type HostPhase = 'discovering' | 'disconnected' | 'connecting' | 'connected' | 'error'
type TreeMode = 'tier1' | 'tier2' | 'flat'

interface HostRuntimeState extends DsRemoteHostSummary {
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

function sessionsInSnapshot(state: HostRuntimeState): SessionRow[] {
  return [
    ...(state.ungrouped ?? []),
    ...(state.projects ?? []).flatMap(project => [
      ...(project.flatSessions ?? []), ...(project.history ?? []), ...(project.worktrees ?? []).flatMap(worktree => worktree.sessions ?? []),
    ]),
  ]
}

interface DiscoveredHost extends Partial<DsRemoteHostSummary> {
  hostId: string
  name: string
  platform?: string
  online: boolean
}

function isDiscoveredHost(host: unknown): host is DiscoveredHost {
  return host !== null && typeof host === 'object' && !Array.isArray(host) &&
    'hostId' in host && typeof host.hostId === 'string' && host.hostId.trim().length > 0 &&
    'name' in host && typeof host.name === 'string' &&
    (!('platform' in host) || typeof host.platform === 'string')
}

interface HostRefresh {
  request: Promise<HostRuntimeState | undefined>
  afterMutation?: Promise<HostRuntimeState | undefined>
  notify: boolean
  explicit: boolean
  previousDisconnectVersion?: string | null
}

interface HostFeedback {
  message: string
  undo?: () => Promise<void>
  error?: boolean
  kind?: 'availability' | 'connection' | 'operation'
  requiresLegacyRoutes?: boolean
}

interface WorkspaceSessionState {
  loading: boolean
  loaded: boolean
  sessions: RemoteSessionItem[]
  error?: string
}

type RemoteResponse = Record<string, Any>
type RouteDiscovery = { kind: 'unknown' | 'legacy' } | { kind: 'known'; routes: ReadonlySet<string> }

function hasConnectedActions(state: Partial<HostRuntimeState> | undefined): boolean {
  return (state?.connected === true || state?.phase === 'connected') &&
    state.actions != null && typeof state.actions === 'object' && !Array.isArray(state.actions)
}

async function parseJsonResponse(res: Response, checkActionRoute = true): Promise<RemoteResponse> {
  if (checkActionRoute && res.status === 404) return { ok: false, code: 'HOST_ROUTE_NOT_LOADED' }
  const text = await res.text()
  if (text.trim() === '') return { ok: false, code: 'EMPTY_RESPONSE', status: res.status }
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return res.ok ? value : { ...value, ok: false, status: res.status }
    }
  } catch { /* Malformed HTTP body. */ }
  return { ok: false, code: 'INVALID_RESPONSE', status: res.status }
}

function remoteError(body: RemoteResponse, t: Translate, fallback = 'error.load'): string {
  switch (body['code']) {
    case 'HOST_ROUTE_NOT_LOADED': return t('dsRemote.restartRequired')
    case 'EMPTY_RESPONSE': return t('dsRemote.emptyResponse', { status: body['status'] })
    case 'INVALID_RESPONSE': return t('dsRemote.invalidResponse', { status: body['status'] })
    case 'REMOTE_PLUGIN_UNAVAILABLE': return t('dsRemote.pluginUnavailable')
    case 'REMOTE_CLIENT_UNAVAILABLE': return t('dsRemote.clientUnavailable')
    case 'REMOTE_CAPABILITY_UNAVAILABLE': return t('dsRemote.capabilityUnavailable')
    case 'REMOTE_NOT_SIGNED_IN': return t('dsRemote.notSignedIn')
    default: return body['error'] || body['message'] || t(fallback)
  }
}

function hasSessionReceipt(body: RemoteResponse): boolean {
  return typeof body['sessionId'] === 'string' && body['sessionId'].trim() !== ''
}

function bindingErrorMessage(body: RemoteResponse, t: Translate): string {
  const message = body['bindingError']
  return typeof message === 'string' && message.trim() ? message : t('dsRemote.bindFailed')
}

function bindNeedsConnection(body: RemoteResponse): boolean {
  // The bridge uses REMOTE_CALL_FAILED for both disconnects and permanent refusals.
  return body['nativeRouting'] === false && (
    body['message'] === '目标远端主机未建立持久连接' ||
    (body['ok'] === true && body['hasLiveGateway'] === false)
  )
}

function bareSessionId(id: string): string {
  return id.replace(/^session-/, '')
}

function sameSessionId(first: string, second?: string): boolean {
  return second !== undefined && bareSessionId(first) === bareSessionId(second)
}

function scopedRemoteLiveEntries(
  sessions: Readonly<Record<string, Record<string, unknown>>> | undefined,
  hostId: string,
  nativeTarget: RemoteSessionTarget | null,
): Record<string, Record<string, unknown>> {
  if (!sessions) return {}
  const entries = Object.entries(sessions)
  const kept = new Map<string, Record<string, unknown>>()
  const ownedBare = new Set<string>()
  for (const [id, entry] of entries) {
    if (!entry) continue
    const belongs =
      entry['hostId'] !== undefined
        ? entry['hostId'] === hostId
        : nativeTarget?.hostId === hostId && sameSessionId(id, nativeTarget.sessionId)
    if (belongs) {
      kept.set(id, entry)
      ownedBare.add(bareSessionId(id))
    }
  }
  if (kept.size === 0) return {}
  // 保留归属于上述远端会话的子代理实时行（由宿主 projectList 从 subagentCatalog 生成，不带 hostId）
  let progressed = true
  while (progressed) {
    progressed = false
    for (const [id, entry] of entries) {
      if (!entry || kept.has(id) || entry['origin'] !== 'subagent') continue
      const parentRaw =
        typeof entry['parentId'] === 'string'
          ? entry['parentId']
          : typeof entry['parentSessionId'] === 'string'
            ? entry['parentSessionId']
            : ''
      if (parentRaw !== '' && ownedBare.has(bareSessionId(parentRaw))) {
        kept.set(id, entry)
        ownedBare.add(bareSessionId(id))
        progressed = true
      }
    }
  }
  return Object.fromEntries(kept)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function postJson(url: string, body: Record<string, unknown>): Promise<Record<string, Any>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return parseJsonResponse(res)
}

function readBrowserStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

const disconnectVersionPrefix = REMOTE_UI_KEY + ':disconnect:'
const reconnectVersionPrefix = REMOTE_UI_KEY + ':reconnect:'

function readConnectionVersion(key: string): string | null {
  try { return readBrowserStorage()?.getItem(key) ?? null } catch { return null }
}

function hostRuntime(st: Record<string, Any>, phase: HostPhase = 'connected'): HostRuntimeState {
  return {
    ...st,
    phase,
    connected: st['connected'] === true || (st['connected'] === undefined && phase === 'connected'),
    tier: st['tier'] === 1 || st['tier'] === 2 ? st['tier'] : null,
    ...(st['treeMode'] === undefined && phase === 'connected' ? { treeMode: 'flat' } : {}),
    workspaces: Array.isArray(st['workspaces']) ? st['workspaces'] : [],
  }
}

const disconnectedRuntime: HostRuntimeState = { phase: 'disconnected', connected: false, tier: null, workspaces: [] }
const fallbackT = createT()

async function copyRemoteText(text: string): Promise<void> {
  if (typeof P.writeClipboard === 'function') await P.writeClipboard(text)
  else await navigator.clipboard.writeText(text)
}

function isDocumentFullRemote(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement?.classList?.contains('dshRemoteTargetActive') === true
}

function pluginAvailabilityFromResponse(res: RemoteResponse): 'available' | 'unavailable' | 'unknown' {
  if (res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE') return 'unavailable'
  if (
    res['ok'] === true ||
    res['available'] === true ||
    res['code'] === 'REMOTE_CLIENT_UNAVAILABLE' ||
    res['code'] === 'REMOTE_CAPABILITY_UNAVAILABLE'
  ) {
    return 'available'
  }
  return 'unknown'
}

function statusDotColor(phase: HostPhase): string {
  switch (phase) {
    case 'connected':
      return 'var(--dsw-alias-state-success-primary, #22C55E)'
    case 'discovering':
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

function primaryWorkspaceIdForProject(proj: ProjectNode, workspaceByPath?: Record<string, string>): string | undefined {
  if (proj.key.startsWith('ws:')) return proj.key.slice('ws:'.length)
  if (proj.mainPath !== undefined && workspaceByPath?.[proj.mainPath]) return workspaceByPath[proj.mainPath]
  const registered = proj.worktrees
    .map(wt => ({ isMain: wt.isMain, id: wt.workspaceId ?? workspaceByPath?.[wt.path] }))
    .filter((entry): entry is { isMain: boolean; id: string } => typeof entry.id === 'string' && entry.id !== '')
  return registered.find(entry => entry.isMain)?.id ?? (registered.length === 1 ? registered[0]?.id : undefined)
}

function pathForProject(proj: ProjectNode & { repoPath?: string; path?: string }, rt: HostRuntimeState, workspaceId: string): string | undefined {
  const workspacePath = rt.workspaces.find(ws => ws.backend === 'harness' && ws.workspaceId === workspaceId)?.path
  const indexedPath = Object.keys(rt.workspaceByPath ?? {}).find(path => rt.workspaceByPath?.[path] === workspaceId)
  const mainWorktreePath = proj.worktrees.find(worktree => worktree.isMain)?.path
  return [proj.mainPath, proj.repoPath, proj.path, mainWorktreePath, workspacePath, indexedPath]
    .find(path => typeof path === 'string' && path.trim() !== '')
}

function projectHasRunning(proj: ProjectNode): boolean {
  if (proj.flatSessions.some((s) => remoteSessionRunning(s))) return true
  if (proj.history.some((s) => remoteSessionRunning(s))) return true
  return proj.worktrees.some((wt) => wt.sessions.some((s) => remoteSessionRunning(s)))
}

export interface DsRemoteRecentActions {
  openSession(target: RemoteSessionTarget): void
  openSessionMenu(
    target: {
      hostId: string
      backend: string
      sessionId: string
      title: string
      pinned?: boolean
      sessionTarget: RemoteSessionTarget
    },
    anchor: { x: number; y: number; trigger?: HTMLElement },
  ): void
}

export type { DsRemoteRecentSnapshot }

export interface DsRemoteSectionsProps {
  readonly t?: Translate
  readonly pluginAvailable?: boolean
  readonly onRemoteMenuOpen?: () => void
  readonly closeMenuSignal?: number
  readonly searchQuery: string
  readonly activeSessionId?: string
  readonly activeSessionIsLocal?: boolean
  readonly liveSessionsById?: Readonly<Record<string, Record<string, unknown>>>
  readonly sessionStatus?: LiveRemoteSessionStatusMap
  readonly liveProjectionsBySession?: LiveRemoteProjectionsBySession
  readonly onOpenNativeRemoteSession: (target: RemoteSessionTarget) => void
  readonly onOpenRemoteSession: (target: RemoteSessionTarget) => void
  readonly onRecentSessionsChange?: (snapshot: DsRemoteRecentSnapshot) => void
  readonly recentActionsRef?: { current: DsRemoteRecentActions | null }
}

export function DsRemoteSections(props: DsRemoteSectionsProps): ReactNode {
  const t = props.t ?? fallbackT
  const {
    searchQuery,
    activeSessionId,
    activeSessionIsLocal,
    liveSessionsById,
    sessionStatus,
    liveProjectionsBySession,
    onOpenNativeRemoteSession,
    onOpenRemoteSession,
    onRecentSessionsChange,
    recentActionsRef,
  } = props

  const [fullRemoteMode, setFullRemoteMode] = useState<boolean>(() => isDocumentFullRemote())
  const fullRemoteModeRef = useRef(fullRemoteMode)
  fullRemoteModeRef.current = fullRemoteMode
  const [pluginUnavailable, setPluginUnavailable] = useState<boolean>(() => props.pluginAvailable === false)
  const pluginUnavailableRef = useRef(pluginUnavailable)
  pluginUnavailableRef.current = pluginUnavailable
  const prevPluginAvailablePropRef = useRef<boolean | undefined>(props.pluginAvailable)
  const [pluginRecoverySeq, setPluginRecoverySeq] = useState(0)
  const [pinnedStore] = useState(() => createPinnedRemoteHostsStorage(readBrowserStorage()))
  const [pinnedHosts, setPinnedHosts] = useState(pinnedStore.read)
  const [discovering, setDiscovering] = useState(() => pinnedHosts.length > 0)
  const [runtimeByHost, setRuntimeByHost] = useState<Record<string, HostRuntimeState>>({})
  const [uiStore] = useState(() => createRemoteUiStorage(readBrowserStorage()))
  const [ui, setUi] = useState(() => uiStore.read())
  const [explicitlyDisconnected] = useState(() => new Set(
    Object.keys(ui.hosts).filter(hostId => ui.hosts[hostId]?.connectionIntent === 'disconnect'),
  ))
  const [wsSessions, setWsSessions] = useState<Record<string, WorkspaceSessionState>>({})
  const [feedbackByHost, setFeedbackByHost] = useState<Record<string, HostFeedback>>({})
  const [activeArchive, setActiveArchive] = useState<Extract<RemoteMenuTarget, { kind: 'session' }> | null>(null)
  const actionInFlight = useRef(new Set<string>())
  const [removeWorktree, setRemoveWorktree] = useState<Extract<RemoteMenuTarget, { kind: 'worktree' }> | null>(null)
  const [createWorktree, setCreateWorktree] = useState<Extract<RemoteMenuTarget, { kind: 'project' }> | null>(null)
  const [rename, setRename] = useState<Extract<RemoteMenuTarget, { kind: 'project' | 'workspace' | 'worktree' | 'session' }> | null>(null)
  const [routeDiscovery, setRouteDiscovery] = useState<RouteDiscovery>({ kind: 'unknown' })
  const routeDiscoveryRef = useRef(routeDiscovery)
  const connectedActionsSeen = useRef(false)
  const supportedRoutes = routeDiscovery.kind === 'known' ? routeDiscovery.routes : undefined
  const probingRoutes = useRef(false)
  const [menu, setMenu] = useState<{ target: RowMenuTarget; anchor: MenuAnchor } | null>(null)
  const [creating, setCreating] = useState<ReadonlySet<string>>(() => new Set())
  const [unopenedSessions, setUnopenedSessions] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map())
  const creatingRef = useRef(new Set<string>())
  const lastNativeTarget = useRef<RemoteSessionTarget | null>(null)
  const [activeSession, setActiveSession] = useState<RemoteSessionTarget | null>(() =>
    sharedRemoteViewStore.getActive(),
  )

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerError, setPickerError] = useState<string | null>(null)
  const pickerRequestSeqRef = useRef(0)
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredHost[]>([])

  const restoredHosts = useRef(new Set<string>())
  const pinnedHostsRef = useRef(pinnedHosts)
  pinnedHostsRef.current = pinnedHosts
  const hostsReadSeqRef = useRef(0)
  const hostsSnapshotSeqRef = useRef(0)
  const focusRestoreSeqRef = useRef(0)
  const appliedHostsReadSeqRef = useRef(0)
  const appliedKnownRoutesSeqRef = useRef(0)
  const connectSeqRef = useRef<Record<string, number>>({})
  const runtimeByHostRef = useRef<Record<string, HostRuntimeState>>(runtimeByHost)
  runtimeByHostRef.current = runtimeByHost
  const liveSessionsByIdRef = useRef<Readonly<Record<string, Record<string, unknown>>> | undefined>(liveSessionsById)
  liveSessionsByIdRef.current = liveSessionsById
  const sessionStatusRef = useRef<LiveRemoteSessionStatusMap | undefined>(sessionStatus)
  sessionStatusRef.current = sessionStatus
  const liveProjectionsRef = useRef<LiveRemoteProjectionsBySession | undefined>(liveProjectionsBySession)
  liveProjectionsRef.current = liveProjectionsBySession
  const connections = useRef(new Map<string, HostRefresh>())
  const mounted = useRef(true)
  const disconnects = useRef(new Map<string, Promise<void>>())
  const localDisconnectVersions = useRef(new Map<string, string>())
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

  useEffect(() => { setMenu(null) }, [props.closeMenuSignal])

  const applyPluginUnavailable = useCallback((unavailable: boolean) => {
    if (pluginUnavailableRef.current === unavailable) return
    pluginUnavailableRef.current = unavailable
    setPluginUnavailable(unavailable)
    if (unavailable) {
      setPickerOpen(false)
      setMenu(null)
    }
  }, [])

  useEffect(() => {
    const prev = prevPluginAvailablePropRef.current
    prevPluginAvailablePropRef.current = props.pluginAvailable
    if (prev === props.pluginAvailable) return
    if (props.pluginAvailable === false) {
      applyPluginUnavailable(true)
    } else if (props.pluginAvailable === true && pluginUnavailableRef.current) {
      applyPluginUnavailable(false)
      setPluginRecoverySeq(seq => seq + 1)
    }
  }, [props.pluginAvailable, applyPluginUnavailable])

  const feedback = useCallback((hostId: string, message: string, options: Omit<HostFeedback, 'message'> = {}) => {
    setFeedbackByHost(prev => ({ ...prev, [hostId]: { message, kind: options.kind ?? 'operation', ...options } }))
  }, [])
  const clearFeedback = useCallback((hostId: string, kinds: readonly HostFeedback['kind'][]) => {
    setFeedbackByHost(prev => {
      const current = prev[hostId]
      if (!current || !kinds.includes(current.kind)) return prev
      const next = { ...prev }
      delete next[hostId]
      return next
    })
  }, [])
  const clearRecoveredHostsFeedback = useCallback((states: Record<string, HostRuntimeState>) => {
    setFeedbackByHost(prev => {
      let next = prev
      for (const [id, current] of Object.entries(prev)) {
        const connected = states[id]?.phase === 'connected' || states[id]?.connected === true
        if (current.kind === 'availability' || (connected && current.kind === 'connection')) {
          if (next === prev) next = { ...prev }
          delete next[id]
        }
      }
      return next
    })
  }, [])
  const dismissFeedback = (hostId: string) => setFeedbackByHost(prev => {
    const next = { ...prev }
    delete next[hostId]
    return next
  })

  const updateRouteDiscovery = useCallback((discovery: RouteDiscovery) => {
    routeDiscoveryRef.current = discovery
    setRouteDiscovery(discovery)
  }, [])

  const noteConnectedActions = useCallback(() => {
    connectedActionsSeen.current = true
    if (routeDiscoveryRef.current.kind === 'legacy') updateRouteDiscovery({ kind: 'unknown' })
  }, [updateRouteDiscovery])

  const applyHostsRouteDiscovery = useCallback((res: RemoteResponse, hosts: DiscoveredHost[], seq: number) => {
    const routes: unknown = res['supportedRoutes']
    if (Array.isArray(routes) && routes.every(route => typeof route === 'string' && route.trim().startsWith('/'))) {
      if (seq <= appliedKnownRoutesSeqRef.current) return 'unknown'
      appliedKnownRoutesSeqRef.current = seq
      appliedHostsReadSeqRef.current = Math.max(appliedHostsReadSeqRef.current, seq)
      updateRouteDiscovery({ kind: 'known', routes: new Set(routes.map(route => route.trim())) })
      return 'known'
    }
    if (seq <= appliedHostsReadSeqRef.current) return 'unknown'
    const states: Record<string, Partial<HostRuntimeState>> = res['states'] ?? {}
    if (Object.values(states).some(hasConnectedActions) || hosts.some(hasConnectedActions)) {
      appliedHostsReadSeqRef.current = seq
      noteConnectedActions()
    }
    if (routeDiscoveryRef.current.kind !== 'known' && !connectedActionsSeen.current &&
      res['ok'] === true && routes === undefined && Array.isArray(res['hosts']) &&
      hosts.length === res['hosts'].length) {
      appliedHostsReadSeqRef.current = seq
      if (routeDiscoveryRef.current.kind !== 'legacy') updateRouteDiscovery({ kind: 'legacy' })
      return 'legacy'
    }
    return 'unknown'
  }, [noteConnectedActions, updateRouteDiscovery])

  const readHosts = useCallback(async (isCurrent?: () => boolean, snapshot = true) => {
    const seq = ++hostsReadSeqRef.current
    const snapshotSeq = snapshot ? ++hostsSnapshotSeqRef.current : hostsSnapshotSeqRef.current
    const response = await parseJsonResponse(await fetch(API.hosts, { method: 'GET', cache: 'no-store' }), false)
    const rawHosts: unknown = response['hosts']
    const hosts = Array.isArray(rawHosts) ? rawHosts.filter(isDiscoveredHost) : []
    const current = mounted.current && !fullRemoteModeRef.current && !isDocumentFullRemote()
      && (isCurrent?.() ?? true)
    const latest = current && snapshot && snapshotSeq === hostsSnapshotSeqRef.current
    if (latest && response['globalMode'] !== 'remote') {
      const availability = pluginAvailabilityFromResponse(response)
      if (availability === 'unavailable') {
        applyPluginUnavailable(true)
      } else if (availability === 'available') {
        applyPluginUnavailable(false)
      }
      if (response['ok'] === true && response['available'] === true) {
        clearRecoveredHostsFeedback({ ...runtimeByHostRef.current, ...(response['states'] ?? {}) })
      }
    }
    const discovery = current
      ? applyHostsRouteDiscovery(response, hosts, seq)
      : 'unknown'
    return { response, hosts, discovery, seq, current, latest }
  }, [applyHostsRouteDiscovery, applyPluginUnavailable, clearRecoveredHostsFeedback])

  const probeHostRoutes = useCallback(() => {
    if (routeDiscoveryRef.current.kind !== 'unknown' || probingRoutes.current) return
    probingRoutes.current = true
    void readHosts(undefined, false)
      .catch(() => { /* A failed probe leaves discovery unknown. */ })
      .finally(() => { probingRoutes.current = false })
  }, [readHosts])

  const ensureActionRoute = (route: string) => {
    if (supportedRoutes && route !== API.workspaceOpen && !supportedRoutes.has(route)) throw new Error(t('dsRemote.restartRequired'))
  }

  const postAction = async (hostId: string, route: string, body: Record<string, unknown> = {}) => {
    ensureActionRoute(route)
    const result = await postJson(route, { ...body, hostId })
    if (result['code'] === 'HOST_ROUTE_NOT_LOADED') throw new Error(t('dsRemote.restartRequired'))
    return result
  }

  const requireSuccess = (body: RemoteResponse, fallback?: string) => {
    if (body['ok'] !== true) throw new Error(remoteError(body, t, fallback))
  }

  const closeMenu = () => {
    menu?.anchor.trigger?.focus?.()
    setMenu(null)
  }

  const openRowMenu = (target: RowMenuTarget): OpenRowMenu => anchor => {
    props.onRemoteMenuOpen?.()
    setMenu({ target, anchor })
    probeHostRoutes()
  }

  const updatePinned = useCallback((updater: (prev: PinnedRemoteHost[]) => PinnedRemoteHost[]) => {
    setPinnedHosts(pinnedStore.update(updater))
  }, [pinnedStore])

  const updateHostUi = useCallback((hostId: string, update: (host: RemoteUiHost) => RemoteUiHost) => {
    setUi(uiStore.updateHost(hostId, update))
  }, [uiStore])

  const backendOf = (backend: string): RemoteUiBackend => backend === 'harness' || backend === 'codex' ? backend : 'acp'
  const flatNodeKey = (ws: RemoteWorkspaceItem) => 'workspace:' + remoteWorkspaceKey(ws.backend, ws.workspaceId)
  const nodeState = (hostId: string, backend: string, nodeKey: string) => ui.hosts[hostId]?.backends?.[backendOf(backend)]?.nodes[nodeKey]
  const updateNode = (hostId: string, backend: string, nodeKey: string, patch: Partial<RemoteUiNode>) => {
    const key = backendOf(backend)
    updateHostUi(hostId, host => {
      const nodes = host.backends?.[key]?.nodes ?? {}
      return { ...host, backends: { ...host.backends, [key]: { nodes: { ...nodes, [nodeKey]: { ...nodes[nodeKey], ...patch } } } } }
    })
  }
  const toggleNode = (hostId: string, backend: string, nodeKey: string) => {
    const collapsed = nodeState(hostId, backend, nodeKey)?.collapsed === false
    updateNode(hostId, backend, nodeKey, { collapsed, ...(collapsed ? { expandLevel: 0 } : {}) })
  }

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
            error: remoteError(res, t, 'dsRemote.listSessionsFailed'),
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
  }, [t])

  const connectHost = useCallback(function connect(hostId: string, options?: { silent?: boolean; afterMutation?: boolean; notify?: boolean; followStorage?: boolean }): Promise<HostRuntimeState | undefined> {
    if (fullRemoteModeRef.current || isDocumentFullRemote()) return Promise.resolve(undefined)
    const silent = options?.silent === true
    const disconnectVersionKey = disconnectVersionPrefix + hostId
    const reconnectVersionKey = reconnectVersionPrefix + hostId
    const disconnectVersion = readConnectionVersion(disconnectVersionKey)
    const wasExplicitlyDisconnected = uiStore.read().hosts[hostId]?.connectionIntent === 'disconnect'
    if (silent && wasExplicitlyDisconnected) return Promise.resolve(undefined)
    const pending = connections.current.get(hostId)
    if (pending) {
      if (options?.afterMutation) {
        const seq = connectSeqRef.current[hostId]
        pending.afterMutation ??= pending.request.then(() => {
          if (connectSeqRef.current[hostId] === seq) return connect(hostId, { silent: true, notify: pending.notify })
        })
        return pending.afterMutation
      }
      pending.notify ||= options?.notify === true || !silent
      pending.explicit ||= !silent
      return pending.afterMutation ?? pending.request
    }

    if (!silent && disconnectVersion !== null) {
      // Share in-flight reconnect intent without making other tabs hydrate before success.
      try { readBrowserStorage()?.setItem(reconnectVersionKey, disconnectVersion) } catch {
        // Local requests can still proceed without shared storage.
      }
    }
    const seq = (connectSeqRef.current[hostId] ?? 0) + 1
    connectSeqRef.current[hostId] = seq
    clearFeedback(hostId, ['availability', 'connection'])
    const wasConnected = runtimeByHostRef.current[hostId]?.phase === 'connected'
    if (!wasConnected) {
      setRuntimeByHost(prev => ({ ...prev, [hostId]: { ...(prev[hostId] ?? disconnectedRuntime), phase: 'connecting', connected: false } }))
    }
    const entry: HostRefresh = {
      request: Promise.resolve(undefined),
      notify: options?.notify === true || !silent || !wasConnected,
      explicit: !silent,
      previousDisconnectVersion: wasExplicitlyDisconnected ? disconnectVersion : undefined,
    }
    const current = () => mounted.current && !fullRemoteModeRef.current && !isDocumentFullRemote()
      && connectSeqRef.current[hostId] === seq
      && (wasExplicitlyDisconnected ? disconnectVersion === readConnectionVersion(disconnectVersionKey) : uiStore.read().hosts[hostId]?.connectionIntent !== 'disconnect')
    const fail = (message: string, lostConnection = false) => {
      if (!current()) return
      if (!wasConnected || lostConnection) {
        setRuntimeByHost(prev => ({ ...prev, [hostId]: { ...(prev[hostId] ?? disconnectedRuntime), phase: 'error', connected: false } }))
      }
      if (entry.notify) feedback(hostId, message, { error: true, kind: 'connection' })
    }
    lastSilentRefreshAtRef.current[hostId] = Date.now()
    entry.request = (async () => {
      try {
        const disconnecting = disconnects.current.get(hostId)
        if (disconnecting) await disconnecting
        if (!current()) return
        let res
        if (options?.followStorage) {
          // Storage announces a completed connect. Only read the server snapshot here so
          // a restart or another handshake cannot turn this notification into a competing POST.
          const deadline = Date.now() + 50_000
          for (;;) {
            if (!current()) return
            const { response: hosts, hosts: summaries, latest: hostsCurrent } = await readHosts(current)
            if (!hostsCurrent || !current()) return
            if (hosts['globalMode'] === 'remote') {
              setFullRemoteMode(true)
              return
            }
            const summary = summaries.find(host => host.hostId === hostId)
            const snapshot = hosts['states']?.[hostId]
            if (snapshot?.phase === 'connected' || (snapshot?.connected ?? summary?.connected)) {
              res = { ok: true, state: { ...summary, ...snapshot } }
              break
            }
            if (snapshot?.phase !== 'connecting') {
              if (hosts['ok'] !== true) throw new Error(remoteError(hosts, t, 'dsRemote.listHostsFailed'))
              setRuntimeByHost(prev => ({ ...prev, [hostId]: disconnectedRuntime }))
              return
            }
            if (Date.now() >= deadline) throw new Error(t('dsRemote.connectFailed'))
            await new Promise<void>(resolve => setTimeout(resolve, 500))
          }
        } else {
          res = await postJson(API.connect, { hostId })
        }
        if (!current()) {
          const replacement = connections.current.get(hostId)
          const latestDisconnect = readConnectionVersion(disconnectVersionKey)
          const expectedConnectionGen = res['connectionGen']
          if (!options?.followStorage && res['ok'] === true && (replacement === undefined || replacement === entry)
            && uiStore.read().hosts[hostId]?.connectionIntent === 'disconnect'
            && latestDisconnect !== null && latestDisconnect !== disconnectVersion
            && localDisconnectVersions.current.get(hostId) !== latestDisconnect
            && readConnectionVersion(reconnectVersionKey) !== latestDisconnect) {
            // The stale POST may have connected after the newer disconnect was processed.
            if (mounted.current) setRuntimeByHost(prev => ({ ...prev, [hostId]: disconnectedRuntime }))
            // An older server without a generation cannot safely compensate this response.
            if (typeof expectedConnectionGen === 'number' && Number.isSafeInteger(expectedConnectionGen) && expectedConnectionGen > 0) {
              await postJson(API.disconnect, { hostId, expectedConnectionGen })
            }
          }
          return
        }
        const st = res['state']
        if (res['ok'] === true && st) {
          const snapshot = hostRuntime(st)
          clearFeedback(hostId, ['availability', 'connection'])
          if (hasConnectedActions(snapshot)) noteConnectedActions()
          if (snapshot.connected) probeHostRoutes()
          if (!options?.followStorage && entry.explicit && snapshot.connected) {
            // A following tab must be able to hydrate the acknowledged connection with GET /hosts.
            explicitlyDisconnected.delete(hostId)
            updateHostUi(hostId, host => ({ ...host, connectionIntent: 'connect', collapsed: false }))
          }
          if (entry.afterMutation) return snapshot
          const next = { ...snapshot }
          const merged = applyRemoteLiveSessions(
            next.projects ?? [],
            next.ungrouped ?? [],
            scopedRemoteLiveEntries(liveSessionsByIdRef.current, hostId, lastNativeTarget.current),
            sessionStatusRef.current,
            liveProjectionsRef.current,
          )
          if (next.projects) next.projects = merged.projects
          if (next.ungrouped) next.ungrouped = merged.ungrouped
          setRuntimeByHost(prev => ({ ...prev, [hostId]: next }))
          return snapshot
        } else if (res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE') {
          applyPluginUnavailable(true)
        } else if (!entry.afterMutation) {
          const lostConnection = st?.['phase'] === 'disconnected' || st?.['phase'] === 'error'
          fail(remoteError(res, t, 'dsRemote.connectFailed'), lostConnection)
        }
      } catch (error) {
        if (!entry.afterMutation) fail(errorText(error))
      } finally {
        if (connections.current.get(hostId) === entry) connections.current.delete(hostId)
      }
    })()
    connections.current.set(hostId, entry)
    return entry.request
  }, [feedback, clearFeedback, t, uiStore, updateHostUi, explicitlyDisconnected, noteConnectedActions, probeHostRoutes, readHosts, applyPluginUnavailable])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== readBrowserStorage()) return
      if (event.key === PINNED_REMOTE_HOSTS_KEY || event.key === null) setPinnedHosts(pinnedStore.read())
      const disconnectHostId = event.key?.startsWith(disconnectVersionPrefix) ? event.key.slice(disconnectVersionPrefix.length) : undefined
      if (event.key !== REMOTE_UI_KEY && event.key !== null && disconnectHostId === undefined) return
      const next = uiStore.read()
      setUi(next)
      for (const { hostId } of pinnedHostsRef.current) {
        if (disconnectHostId !== undefined && disconnectHostId !== hostId) continue
        if (next.hosts[hostId]?.connectionIntent === 'disconnect') {
          explicitlyDisconnected.add(hostId)
          const pending = connections.current.get(hostId)
          if (pending?.previousDisconnectVersion !== undefined && pending.previousDisconnectVersion === readConnectionVersion(disconnectVersionPrefix + hostId)) continue
          if (connections.current.delete(hostId)) connectSeqRef.current[hostId] = (connectSeqRef.current[hostId] ?? 0) + 1
          setRuntimeByHost(prev => prev[hostId] === disconnectedRuntime ? prev : { ...prev, [hostId]: disconnectedRuntime })
        } else if (explicitlyDisconnected.delete(hostId)) {
          void connectHost(hostId, { silent: true, followStorage: true })
        }
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [uiStore, pinnedStore, connectHost, explicitlyDisconnected])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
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
        if (connections.current.has(hostId)) return
        void connectHost(hostId, { silent: true })
      }, delayMs) as unknown as number
      refreshTimersRef.current.push(timerId)
    },
    [connectHost],
  )

  const hasConnectedHost = pinnedHosts.some(({ hostId }) => runtimeByHost[hostId]?.phase === 'connected')
  // 1. 将宿主 sessionsSnapshot.byId 实时状态叠加并回写至 runtimeByHost，
  //    同时在远端会话从 blank -> 非空白 或 running -> 结束时触发静默刷新同步远端标题。
  useEffect(() => {
    if (fullRemoteMode || !hasConnectedHost || pluginUnavailable) return
    if (liveSessionsById === undefined && sessionStatus === undefined && liveProjectionsBySession === undefined) return

    setRuntimeByHost((prev) => {
      let next: Record<string, HostRuntimeState> | undefined
      for (const [hostId, rt] of Object.entries(prev)) {
        if (rt.phase !== 'connected') continue
        if (!Array.isArray(rt.projects) && !Array.isArray(rt.ungrouped)) continue
        const curProjects = rt.projects ?? []
        const curUngrouped = rt.ungrouped ?? []
        const patched = applyRemoteLiveSessions(
          curProjects,
          curUngrouped,
          scopedRemoteLiveEntries(liveSessionsById, hostId, lastNativeTarget.current),
          sessionStatus,
          liveProjectionsBySession,
        )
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

    if (liveSessionsById !== undefined) {
      for (const [id, entry] of Object.entries(liveSessionsById)) {
        if (entry === null || typeof entry !== 'object') continue
        const nativeTarget = lastNativeTarget.current
        const hostId = typeof entry['hostId'] === 'string' ? entry['hostId'] : nativeTarget && sameSessionId(id, nativeTarget.sessionId) ? nativeTarget.hostId : undefined
        if (hostId === undefined) continue
        const curBlank = typeof entry['blank'] === 'boolean' ? entry['blank'] : undefined
        const statusEntry = sessionStatus?.get(id) ?? sessionStatus?.get(bareSessionId(id)) ?? sessionStatus?.get(`session-${bareSessionId(id)}`)
        const curRunning = typeof statusEntry?.running === 'boolean' ? statusEntry.running : typeof entry['running'] === 'boolean' ? entry['running'] : undefined
        const flagKey = JSON.stringify([hostId, id])
        const prevFlags = prevLiveFlagsRef.current[flagKey]
        if (prevFlags?.blank === true && curBlank === false) {
          scheduleSilentRefresh(hostId, 2500)
        }
        if (prevFlags?.running === true && curRunning === false) {
          scheduleSilentRefresh(hostId, 350)
        }
        prevLiveFlagsRef.current[flagKey] = {
          ...(curBlank !== undefined ? { blank: curBlank } : {}),
          ...(curRunning !== undefined ? { running: curRunning } : {}),
        }
      }
    }
  }, [fullRemoteMode, hasConnectedHost, pluginUnavailable, liveSessionsById, sessionStatus, liveProjectionsBySession, scheduleSilentRefresh])

  // 2. 从远端会话切换到其他会话时，静默刷新原远端主机树，确保远端标题与非空白状态落盘同步。
  useEffect(() => {
    const prevId = prevActiveSessionIdRef.current
    prevActiveSessionIdRef.current = activeSessionId
    if (fullRemoteMode || prevId === undefined || prevId === activeSessionId) return
    const prevHostId = findRemoteHostForSession(runtimeByHostRef.current, prevId)
    if (prevHostId !== undefined && !connections.current.has(prevHostId)) {
      void connectHost(prevHostId, { silent: true })
    }
  }, [activeSessionId, connectHost, fullRemoteMode])

  // 3. 当前激活的远端会话若仍为空白、无标题或运行中，按 4s 轻量轮询静默刷新，同步完成后自动停止。
  const activeRemoteHostId = activeSessionIsLocal === true
    ? undefined
    : lastNativeTarget.current && sameSessionId(lastNativeTarget.current.sessionId, activeSessionId)
      ? lastNativeTarget.current.hostId
      : findRemoteHostForSession(runtimeByHost, activeSessionId)
  const activeRemoteNeedsSync = useMemo(
    () =>
      activeRemoteHostId !== undefined &&
      remoteSessionNeedsSync(runtimeByHost[activeRemoteHostId], activeSessionId),
    [runtimeByHost, activeRemoteHostId, activeSessionId],
  )

  useEffect(() => {
    if (fullRemoteMode || !activeRemoteNeedsSync || activeRemoteHostId === undefined) return
    if (typeof setInterval !== 'function') return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (runtimeByHostRef.current[activeRemoteHostId]?.phase !== 'connected') return
      if (connections.current.has(activeRemoteHostId)) return
      void connectHost(activeRemoteHostId, { silent: true })
    }, 4000)
    return () => clearInterval(timer)
  }, [activeRemoteNeedsSync, activeRemoteHostId, connectHost, fullRemoteMode])

  // 4. 窗口重新聚焦时刷新已连接远端主机，并恢复可用性错误的固定主机。
  const pinnedHostsForFocus = JSON.stringify(pinnedHosts.map(host => host.hostId))
  useEffect(() => {
    if (fullRemoteMode || typeof window === 'undefined') return
    let active = true
    const refreshConnected = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const availabilityErrors = pinnedHostsRef.current.filter(({ hostId }) => feedbackByHost[hostId]?.kind === 'availability')
      const wasPluginUnavailable = pluginUnavailableRef.current
      if (availabilityErrors.length > 0 || wasPluginUnavailable) {
        const requestSeq = ++focusRestoreSeqRef.current
        const current = () => active && mounted.current && requestSeq === focusRestoreSeqRef.current
          && !fullRemoteModeRef.current && !isDocumentFullRemote()
          && JSON.stringify(pinnedHostsRef.current.map(host => host.hostId)) === pinnedHostsForFocus
        void readHosts(current).then(({ response, hosts, latest: hostsLatest }) => {
          if (!hostsLatest || !current() || response['globalMode'] === 'remote'
            || response['ok'] !== true || response['available'] !== true) return
          setDiscovering(false)
          setDiscoveredHosts(hosts)
          const hydrated: Record<string, HostRuntimeState> = {}
          const targets = wasPluginUnavailable ? pinnedHostsRef.current : availabilityErrors
          for (const { hostId } of targets) {
            if (!current()) return
            if (!pinnedHostsRef.current.some(host => host.hostId === hostId)) continue
            if (!wasPluginUnavailable && feedbackByHost[hostId]?.kind !== 'availability') continue
            if (explicitlyDisconnected.has(hostId) || uiStore.read().hosts[hostId]?.connectionIntent === 'disconnect') continue
            const summary = hosts.find(host => host.hostId === hostId)
            const snapshot = response['states']?.[hostId]
            const connected = snapshot?.connected ?? summary?.connected ?? snapshot?.phase === 'connected'
            if (wasPluginUnavailable && (connected || snapshot?.phase === 'connected')) {
              hydrated[hostId] = hostRuntime({ ...summary, ...snapshot })
              restoredHosts.current.add(hostId)
              continue
            }
            const state = runtimeByHostRef.current[hostId]
            if (state?.phase === 'connected' || state?.phase === 'connecting') continue
            if (summary?.online && !connections.current.has(hostId)) {
              void connectHost(hostId, { silent: true })
            }
          }
          if (Object.keys(hydrated).length > 0) {
            setRuntimeByHost(prev => ({ ...prev, ...hydrated }))
            if (Object.values(hydrated).some(hasConnectedActions)) probeHostRoutes()
          }
        }).catch(() => undefined)
      }
      const now = Date.now()
      for (const [hostId, rt] of Object.entries(runtimeByHostRef.current)) {
        if (rt.phase !== 'connected') continue
        if (connections.current.has(hostId)) continue
        if (now - (lastSilentRefreshAtRef.current[hostId] ?? 0) < 5000) continue
        void connectHost(hostId, { silent: true })
      }
    }
    window.addEventListener('focus', refreshConnected)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refreshConnected)
    return () => {
      active = false
      focusRestoreSeqRef.current += 1
      window.removeEventListener('focus', refreshConnected)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refreshConnected)
    }
  }, [connectHost, fullRemoteMode, feedbackByHost, readHosts, pinnedHostsForFocus, explicitlyDisconnected, uiStore, probeHostRoutes])

  const disconnectHost = useCallback((hostId: string): Promise<void> => {
    const pending = disconnects.current.get(hostId)
    const seq = (connectSeqRef.current[hostId] ?? 0) + 1
    connectSeqRef.current[hostId] = seq
    connections.current.delete(hostId)
    explicitlyDisconnected.add(hostId)
    // A repeated disconnect can leave the serialized UI unchanged, so signal it separately.
    try {
      const version = crypto.getRandomValues(new Uint32Array(4)).join('.')
      localDisconnectVersions.current.set(hostId, version)
      readBrowserStorage()?.setItem(disconnectVersionPrefix + hostId, version)
    } catch {
      // This tab still cancels its local request when storage is unavailable.
    }
    updateHostUi(hostId, host => ({ ...host, connectionIntent: 'disconnect', collapsed: true }))
    setRuntimeByHost(prev => ({ ...prev, [hostId]: disconnectedRuntime }))
    if (pending) return pending
    const request = postJson(API.disconnect, { hostId })
      .then(result => {
        if (result['ok'] !== true) throw new Error(remoteError(result, t, 'dsRemote.disconnectFailed'))
      })
      .catch(error => {
        if (connectSeqRef.current[hostId] === seq) feedback(hostId, errorText(error), { error: true, kind: 'connection' })
      })
      .finally(() => { disconnects.current.delete(hostId) })
    disconnects.current.set(hostId, request)
    return request
  }, [feedback, t, updateHostUi, explicitlyDisconnected])

  const pinnedHostIds = JSON.stringify(pinnedHosts.map(host => host.hostId))
  useEffect(() => {
    if (fullRemoteMode) return
    if (pinnedHostsRef.current.length > 0) setDiscovering(true)
    const startingSeq = { ...connectSeqRef.current }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const retryDelays = [500, 1000, 1500, 2000, 3000, 3000]
    let lastRequestSeq = 0
    const load = async () => {
      let res: RemoteResponse
      let hosts: DiscoveredHost[]
      for (let attempt = 0; ; attempt += 1) {
        lastRequestSeq = hostsSnapshotSeqRef.current + 1
        const result = await readHosts(() => !cancelled)
        res = result.response
        hosts = result.hosts
        if (cancelled || !result.current || !result.latest) return
        const notReady = res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE' || res['code'] === 'REMOTE_CLIENT_UNAVAILABLE'
        if (!notReady || attempt >= retryDelays.length) break
        await new Promise<void>(resolve => { timer = setTimeout(resolve, retryDelays[attempt]) })
        timer = undefined
        if (cancelled || hostsSnapshotSeqRef.current !== lastRequestSeq) return
      }
      if (cancelled) return
      if (res['globalMode'] === 'remote' || isDocumentFullRemote()) { setFullRemoteMode(true); return }
      if (res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE') { applyPluginUnavailable(true); return }
      setDiscoveredHosts(hosts)
      const hydrated: Record<string, HostRuntimeState> = {}
      for (const host of pinnedHostsRef.current) {
        const id = host.hostId
        if (connectSeqRef.current[id] !== startingSeq[id] || connections.current.has(id) || uiStore.read().hosts[id]?.connectionIntent === 'disconnect') continue
        const summary = hosts.find(entry => entry.hostId === id)
        const snapshot = res['states']?.[id]
        const connected = snapshot?.connected ?? summary?.connected ?? snapshot?.phase === 'connected'
        if (connected || snapshot?.phase === 'connected') {
          hydrated[id] = hostRuntime({ ...summary, ...snapshot })
          restoredHosts.current.add(id)
        } else if (res['ok'] === true && summary?.online && !restoredHosts.current.has(id)) {
          restoredHosts.current.add(id)
          void connectHost(id, { silent: true })
        } else if (snapshot?.phase === 'disconnected' || snapshot?.phase === 'error') {
          hydrated[id] = hostRuntime(snapshot, snapshot.phase)
        }
        if (res['ok'] !== true && !connected) {
          const unavailable = res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE' || res['code'] === 'REMOTE_CLIENT_UNAVAILABLE'
          feedback(id, remoteError(res, t, 'dsRemote.listHostsFailed'), { error: true, kind: unavailable ? 'availability' : 'connection' })
        }
      }
      setRuntimeByHost(prev => ({ ...prev, ...hydrated }))
      if (Object.values(hydrated).some(hasConnectedActions)) probeHostRoutes()
    }
    void load().catch(error => {
      if (cancelled || !mounted.current || fullRemoteModeRef.current || hostsSnapshotSeqRef.current !== lastRequestSeq) return
      for (const { hostId } of pinnedHostsRef.current) {
        if (runtimeByHostRef.current[hostId]?.phase !== 'connected' && uiStore.read().hosts[hostId]?.connectionIntent !== 'disconnect') {
          feedback(hostId, errorText(error), { error: true, kind: 'availability' })
        }
      }
    }).finally(() => {
      if (!cancelled && mounted.current && !fullRemoteModeRef.current && hostsSnapshotSeqRef.current === lastRequestSeq) setDiscovering(false)
    })
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer) }
  }, [fullRemoteMode, pinnedHostIds, pluginRecoverySeq, uiStore, connectHost, feedback, clearRecoveredHostsFeedback, t, readHosts, probeHostRoutes, applyPluginUnavailable])

  const openHostPicker = useCallback(async () => {
    const pickerSeq = ++pickerRequestSeqRef.current
    setPickerOpen(true)
    setPickerLoading(true)
    setPickerError(null)
    const requestSeq = hostsSnapshotSeqRef.current + 1
    try {
      const { response: res, hosts, latest } = await readHosts()
      if (!latest || !mounted.current || fullRemoteModeRef.current || isDocumentFullRemote()) return
      if (res['globalMode'] === 'remote') {
        setFullRemoteMode(true)
        setPickerOpen(false)
        return
      }
      if (res['code'] === 'REMOTE_PLUGIN_UNAVAILABLE') {
        applyPluginUnavailable(true)
        return
      }
      setDiscovering(false)
      if (res['ok'] === true && Array.isArray(res['hosts'])) {
        setDiscoveredHosts(hosts)
        const hydrated: Record<string, HostRuntimeState> = {}
        for (const { hostId } of pinnedHostsRef.current) {
          if (connections.current.has(hostId) || uiStore.read().hosts[hostId]?.connectionIntent === 'disconnect') continue
          const summary = hosts.find(host => host.hostId === hostId)
          const snapshot = res['states']?.[hostId]
          if (snapshot?.phase === 'connected' || snapshot?.connected === true || summary?.connected === true) {
            hydrated[hostId] = hostRuntime({ ...summary, ...snapshot })
          } else if (snapshot?.phase === 'disconnected' || snapshot?.phase === 'error') {
            hydrated[hostId] = hostRuntime(snapshot, snapshot.phase)
          }
        }
        if (Object.keys(hydrated).length > 0) setRuntimeByHost(prev => ({ ...prev, ...hydrated }))
      } else {
        setDiscoveredHosts([])
        setPickerError(remoteError(res, t, 'dsRemote.listHostsFailed'))
      }
    } catch (err) {
      if (mounted.current && !fullRemoteModeRef.current && pickerRequestSeqRef.current === pickerSeq && hostsSnapshotSeqRef.current === requestSeq) {
        setPickerError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mounted.current && !fullRemoteModeRef.current && pickerRequestSeqRef.current === pickerSeq) setPickerLoading(false)
    }
  }, [t, readHosts, uiStore, applyPluginUnavailable])

  const canOpenNative = (hostId: string) =>
    !fullRemoteModeRef.current && !isDocumentFullRemote() && uiStore.read().hosts[hostId]?.connectionIntent !== 'disconnect'

  const openNative = (target: RemoteSessionTarget) => {
    if (!canOpenNative(target.hostId)) throw new Error(t('dsRemote.bindFailed'))
    const placeholder = target.blank && target.sessionTitle === t('dsRemote.newSession')
    onOpenNativeRemoteSession(placeholder ? { ...target, sessionTitle: DEFAULT_NEW_REMOTE_SESSION_TITLE } : target)
    lastNativeTarget.current = target
  }

  const retainUnopenedSession = (hostId: string, sessionId: string) => {
    setUnopenedSessions(prev => new Map(prev).set(hostId, new Set([...(prev.get(hostId) ?? []), bareSessionId(sessionId)])))
  }

  const openTargetSession = async (target: RemoteSessionTarget) => {
    if (target.backend !== 'harness') { onOpenRemoteSession(target); return }
    if (!canOpenNative(target.hostId)) return
    try {
      const request = { hostId: target.hostId, sessionId: target.sessionId, ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}) }
      let bound = await postJson(API.sessionBind, request)
      if (!canOpenNative(target.hostId)) return
      if (bindNeedsConnection(bound)) {
        const state = await connectHost(target.hostId)
        if (!state || !canOpenNative(target.hostId)) return
        if (!state.connected) throw new Error(t('dsRemote.bindFailed'))
        bound = await postJson(API.sessionBind, request)
      }
      if (!canOpenNative(target.hostId)) return
      requireSuccess(bound, 'dsRemote.bindFailed')
      if (bound['nativeRouting'] !== true) throw new Error(t('dsRemote.bindFailed'))
      const boundRunning = typeof bound['running'] === 'boolean' ? bound['running'] : undefined
      openNative(boundRunning !== undefined ? { ...target, running: boundRunning } : target)
    } catch (error) {
      feedback(target.hostId, errorText(error), { error: true })
    }
  }

  const creationKey = (target: RowMenuTarget) => JSON.stringify([target.hostId, target.kind === 'workspace' || target.kind === 'worktree' ? target.backend : '', target.nodeKey])

  const createSession = async (target: RowMenuTarget) => {
    if ((target.kind !== 'workspace' && target.kind !== 'worktree') || !target.nodeKey) return
    const { hostId, backend, nodeKey, path = '', title } = target
    const key = creationKey(target)
    if (creatingRef.current.has(key)) return
    creatingRef.current.add(key)
    setCreating(new Set(creatingRef.current))
    try {
      let workspaceId = target.workspaceId
      if (!workspaceId && backend === 'harness' && path) {
        const opened = await writeMutation(hostId, API.workspaceOpen, { path }, {
          verify(snapshot) {
            const workspaceId = snapshot.workspaceByPath?.[path] ?? snapshot.workspaces.find(ws => ws.backend === 'harness' && ws.path === path)?.workspaceId
            if (workspaceId) return { ok: true, workspaceId }
          },
        })
        requireSuccess(opened, 'dsRemote.createFailed')
        workspaceId = typeof opened['workspaceId'] === 'string' ? opened['workspaceId'] : undefined
      }
      if (!workspaceId) throw new Error(t('dsRemote.createFailed'))
      const result = await writeMutation(hostId, API.sessionCreate, {
        backend, workspaceId,
        ...(backend === 'harness' ? { reuseBlank: true, ...(activeRemoteHostId === hostId && activeSessionId ? { currentSessionId: activeSessionId } : {}) } : {}),
      }, { hasReceipt: hasSessionReceipt })
      requireSuccess(result, 'dsRemote.createFailed')
      const sessionId: string = result['sessionId']
      if (fullRemoteModeRef.current || isDocumentFullRemote() || uiStore.read().hosts[hostId]?.connectionIntent === 'disconnect') return
      updateNode(hostId, backend, nodeKey, { collapsed: false })
      const snapshot = runtimeByHostRef.current[hostId]
      const existing = snapshot && sessionsInSnapshot(snapshot).find(row => sameSessionId(row.sessionId, sessionId))
      const now = Date.now()
      const updatedAt = existing ? (typeof existing.updatedAt === 'number' && Number.isFinite(existing.updatedAt) ? existing.updatedAt : undefined) : result['reusedBlank'] === true ? undefined : now
      const openTarget: RemoteSessionTarget = {
        hostId, hostName: pinnedHostsRef.current.find(host => host.hostId === hostId)?.name ?? hostId,
        backend, workspaceId, workspaceTitle: target.workspaceTitle ?? title, workspacePath: path,
        sessionId, sessionTitle: t('dsRemote.newSession'), blank: true, updatedAt, running: existing?.running ?? false,
      }
      if (backend === 'harness') {
        setRuntimeByHost(prev => {
          const host = prev[hostId]
          if (!host?.projects || existing) return prev
          return { ...prev, [hostId]: { ...host, projects: insertOptimisticRemoteSession(host.projects, { workspaceId, path, sessionId, now: updatedAt }) } }
        })
        if (result['nativeRouting'] === true) {
          openNative(openTarget)
        } else {
          retainUnopenedSession(hostId, sessionId)
          feedback(hostId, bindingErrorMessage(result, t), { error: true })
        }
      } else {
        onOpenRemoteSession(openTarget)
      }
      if (backend !== 'harness' || !runtimeByHostRef.current[hostId]?.projects) {
        void loadWorkspaceSessions(hostId, { backend, workspaceId, path, title })
      }
    } catch (error) {
      feedback(hostId, errorText(error), { error: true })
    } finally {
      creatingRef.current.delete(key)
      setCreating(new Set(creatingRef.current))
    }
  }

  useEffect(() => {
    if (fullRemoteMode) return
    for (const [hostId, rt] of Object.entries(runtimeByHost)) {
      if (rt.phase !== 'connected') continue
      for (const ws of rt.workspaces) {
        if (rt.projects && ws.backend === 'harness') continue
        const state = wsSessions[hostId + '|' + remoteWorkspaceKey(ws.backend, ws.workspaceId)]
        if (!state && nodeState(hostId, ws.backend, flatNodeKey(ws))?.collapsed === false) void loadWorkspaceSessions(hostId, ws)
      }
    }
  }, [fullRemoteMode, runtimeByHost, ui, wsSessions, loadWorkspaceSessions])

  const refreshHost = (hostId: string) => connectHost(hostId, { silent: true, afterMutation: true })
  const writeMutation = async (
    hostId: string,
    route: string,
    body: Record<string, unknown>,
    options?: { verify?: (snapshot: HostRuntimeState) => RemoteResponse | undefined; hasReceipt?: (result: RemoteResponse) => boolean },
  ): Promise<RemoteResponse> => {
    ensureActionRoute(route)
    let result: RemoteResponse | undefined
    try {
      result = await postJson(route, { ...body, hostId })
    } catch {
      // The request may have reached the remote before the response was lost.
    }
    if (result?.['code'] === 'HOST_ROUTE_NOT_LOADED') throw new Error(t('dsRemote.restartRequired'))
    if (result?.['ok'] === true && (options?.hasReceipt?.(result) ?? true)) {
      void refreshHost(hostId)
      return result
    }
    if (result?.['ok'] === false && result['uncertainOutcome'] === true) {
      void refreshHost(hostId)
      throw new Error(remoteError(result, t))
    }
    if (result?.['ok'] === false && !(result['status'] >= 500) && result['code'] !== 'EMPTY_RESPONSE' && result['code'] !== 'INVALID_RESPONSE') return result
    const snapshot = await refreshHost(hostId)
    const verified = snapshot?.connected ? options?.verify?.(snapshot) : undefined
    if (verified) return verified
    throw new Error(t(snapshot?.connected ? 'dsRemote.mutationUnconfirmed' : 'dsRemote.mutationRefreshFailed'))
  }
  const performAction = async (hostId: string, key: string, action: () => Promise<void>) => {
    const operation = JSON.stringify([hostId, key])
    if (actionInFlight.current.has(operation)) return
    actionInFlight.current.add(operation)
    try {
      await action()
    } catch (error) {
      feedback(hostId, errorText(error), { error: true })
    } finally {
      actionInFlight.current.delete(operation)
    }
  }

  const archiveSession = async (target: Extract<RemoteMenuTarget, { kind: 'session' }>, stopActivity = false) => {
    const { hostId, sessionId } = target
    await performAction(hostId, 'archive:' + sessionId, async () => {
      const archiveState = (archived: boolean) => (snapshot: HostRuntimeState) => {
        const ids = snapshot.archivedSessionIds
        if (ids && ids.some(id => sameSessionId(id, sessionId)) === archived) return { ok: true }
      }
      const body = await writeMutation(hostId, API.sessionArchive, { sessionId, ...(stopActivity ? { stopActivity } : {}) }, { verify: archiveState(true) })
      if (body['sessionActive'] === true && !stopActivity) { setActiveArchive(target); return }
      requireSuccess(body)
      setRuntimeByHost(prev => {
        const rt = prev[hostId]
        if (!rt) return prev
        return { ...prev, [hostId]: { ...rt, archivedSessionIds: [...new Set([...(rt.archivedSessionIds ?? []), sessionId])] } }
      })
      feedback(hostId, t('dsRemote.sessionArchived', { name: target.title }), {
        undo: () => performAction(hostId, 'unarchive:' + sessionId, async () => {
          requireSuccess(await writeMutation(hostId, API.sessionUnarchive, { sessionId }, { verify: archiveState(false) }))
          dismissFeedback(hostId)
        }),
      })
    })
  }

  const archiveWorkspace = async (hostId: string, projectKey: string, title: string) => {
    await performAction(hostId, 'archive-workspace:' + projectKey, async () => {
      const archiveState = (archived: boolean) => (snapshot: HostRuntimeState) => {
        if (snapshot.archivedProjects && snapshot.archivedProjects.some(project => project.key === projectKey) === archived) return { ok: true }
      }
      requireSuccess(await writeMutation(hostId, API.workspaceArchive, { projectKey }, { verify: archiveState(true) }))
      feedback(hostId, t('dsRemote.workspaceArchived', { name: title }), {
        undo: () => performAction(hostId, 'unarchive-workspace:' + projectKey, async () => {
          requireSuccess(await writeMutation(hostId, API.workspaceUnarchive, { projectKey }, { verify: archiveState(false) }))
          dismissFeedback(hostId)
        }),
      })
    })
  }

  const recheckRestartRequired = async (hostId: string) => {
    const seq = connectSeqRef.current[hostId]
    try {
      const isCurrent = () => connectSeqRef.current[hostId] === seq
      const { response: res, hosts, discovery, seq: hostsSeq, latest } = await readHosts(isCurrent)
      if (!latest || !mounted.current || !isCurrent() || hostsSeq < appliedHostsReadSeqRef.current) return
      if (discovery === 'legacy') {
        feedback(hostId, t('dsRemote.restartRequired'), { requiresLegacyRoutes: true })
        return
      }
      const summary = hosts.find(host => host.hostId === hostId)
      const snapshot: Partial<HostRuntimeState> = { ...summary, ...res['states']?.[hostId] }
      if (hasConnectedActions(snapshot)) {
        appliedHostsReadSeqRef.current = hostsSeq
        setRuntimeByHost(prev => {
          const runtime = prev[hostId]
          if (runtime?.phase !== 'connected' || connectSeqRef.current[hostId] !== seq) return prev
          return { ...prev, [hostId]: { ...runtime, actions: snapshot.actions } }
        })
      } else if (discovery === 'known') {
        const runtime = runtimeByHostRef.current[hostId]
        if (runtime?.phase === 'connected' && !hasConnectedActions(runtime)) {
          void connectHost(hostId, { silent: true })
        }
      }
    } catch { /* The restart notice requires a successful legacy response. */ }
  }

  const selectRemoteAction = (target: RowMenuTarget, id: RemoteMenuAction) => {
    const { hostId } = target
    switch (id) {
      case 'connect': void connectHost(hostId); break
      case 'disconnect': void disconnectHost(hostId); break
      case 'refresh': void connectHost(hostId, { silent: true, notify: true }); break
      case 'toggleBackends': updatePinned(prev => togglePinnedHostNonHarness(prev, hostId)); break
      case 'unpinHost':
        restoredHosts.current.delete(hostId)
        void disconnectHost(hostId)
        updatePinned(prev => unpinRemoteHost(prev, hostId))
        break
      case 'switchFull':
        void performAction(hostId, id, async () => {
          requireSuccess(await postJson(API.switchFull, { hostId }))
          setFullRemoteMode(true)
        })
        break
      case 'restartRequired': void recheckRestartRequired(hostId); break
      case 'copyPath':
        if ('path' in target && target.path) {
          const path = target.path
          void performAction(hostId, id, () => copyRemoteText(path))
        }
        break
      case 'copySessionId':
        if (target.kind === 'session') void performAction(hostId, id, () => copyRemoteText(target.sessionId))
        break
      case 'sessionCreate': void createSession(target); break
      case 'workspaceRename':
        if ((target.kind === 'project' || target.kind === 'worktree' || target.kind === 'workspace') && target.workspaceId) setRename(target)
        break
      case 'sessionRename':
        if (target.kind === 'session') setRename(target)
        break
      case 'worktreeCreate':
        if (target.kind === 'project' && target.path) setCreateWorktree(target)
        break
      case 'worktreeRemove':
        if (target.kind === 'worktree') setRemoveWorktree(target)
        break
      case 'workspaceArchive':
        if ((target.kind === 'project' || target.kind === 'workspace') && target.projectKey) void archiveWorkspace(hostId, target.projectKey, target.title)
        break
      case 'sessionArchive':
        if (target.kind === 'session') void archiveSession(target)
        break
      case 'sessionPin':
      case 'sessionUnpin':
        if (target.kind === 'session') {
          void performAction(hostId, 'pin:' + target.sessionId, async () => {
            const { sessionId } = target
            const pinned = id === 'sessionPin'
            requireSuccess(await writeMutation(hostId, API.sessionPin, { sessionId, pinned }, {
              verify(snapshot) {
                if (snapshot.pinnedSessionIds && snapshot.pinnedSessionIds.some(id => sameSessionId(id, sessionId)) === pinned) return { ok: true }
              },
            }))
          })
        }
        break
      case 'sessionFork': {
        const source = target.sessionTarget
        if (!source) break
        void performAction(hostId, 'fork:' + source.sessionId, async () => {
          const previous = runtimeByHostRef.current[hostId]
          const knownIds = new Set(previous && sessionsInSnapshot(previous).map(session => bareSessionId(session.sessionId)))
          const result = await writeMutation(hostId, API.sessionFork, { sessionId: source.sessionId }, {
            hasReceipt: hasSessionReceipt,
            verify(snapshot) {
              const candidates = sessionsInSnapshot(snapshot).filter(session => session.origin === 'fork' &&
                sameSessionId(source.sessionId, session.parentSessionId) && !knownIds.has(bareSessionId(session.sessionId)))
              if (candidates.length === 1) {
                return { ok: true, sessionId: candidates[0]!.sessionId, nativeRouting: false, bindingError: t('dsRemote.forkReceiptLost') }
              }
            },
          })
          requireSuccess(result)
          const sessionId: string = result['sessionId']
          if (result['nativeRouting'] !== true) {
            retainUnopenedSession(hostId, sessionId)
            throw new Error(bindingErrorMessage(result, t))
          }
          openNative({ ...source, sessionId, blank: false, updatedAt: undefined, running: false })
        })
        break
      }
    }
  }

  const renameState = useMemo(() => rename ? {
    kind: rename.kind === 'session' ? 'session' : 'workspace', value: rename.title,
  } : null, [rename])
  const pinnedIdSet = useMemo(() => new Set(pinnedHosts.map((h) => h.hostId)), [pinnedHosts])

  const recentSnapshot = useMemo<DsRemoteRecentSnapshot>(() => {
    if (fullRemoteMode || pluginUnavailable) {
      return { sessions: [], hasInlineActiveSession: false }
    }
    const wsMap: Record<string, readonly RemoteSessionItem[] | undefined> = {}
    for (const [k, st] of Object.entries(wsSessions)) {
      wsMap[k] = st.sessions
    }
    const hostsInput = pinnedHosts.map((host) => {
      const rt = runtimeByHost[host.hostId] ?? disconnectedRuntime
      return {
        hostId: host.hostId,
        hostName: host.name,
        includeNonHarness: host.includeNonHarness,
        phase: rt.phase,
        treeMode: rt.treeMode,
        projects: rt.projects,
        ungrouped: rt.ungrouped,
        workspaces: rt.workspaces,
        workspaceByPath: rt.workspaceByPath,
        archivedSessionIds: rt.archivedSessionIds,
        pinnedSessionIds: rt.pinnedSessionIds,
      }
    })
    const sessions = collectRemoteRecentSessions({
      hosts: hostsInput,
      wsSessions: wsMap,
      activeRemoteHostId,
      activeSessionId,
      activeInlineSession: activeSession,
      fullRemoteMode,
      fallbackNewSessionTitle: t('dsRemote.newSession'),
    })
    return {
      sessions,
      ...(activeRemoteHostId !== undefined ? { activeRemoteHostId } : {}),
      hasInlineActiveSession: activeSession !== null,
    }
  }, [
    fullRemoteMode,
    pluginUnavailable,
    pinnedHosts,
    runtimeByHost,
    wsSessions,
    activeRemoteHostId,
    activeSessionId,
    activeSession,
    t,
  ])

  const lastPublishedRecentRef = useRef<DsRemoteRecentSnapshot | undefined>(undefined)
  useEffect(() => {
    if (typeof onRecentSessionsChange !== 'function') return
    if (
      lastPublishedRecentRef.current !== undefined &&
      remoteRecentSnapshotsEqual(lastPublishedRecentRef.current, recentSnapshot)
    ) {
      return
    }
    lastPublishedRecentRef.current = recentSnapshot
    onRecentSessionsChange(recentSnapshot)
  }, [onRecentSessionsChange, recentSnapshot])

  if (recentActionsRef !== undefined) {
    recentActionsRef.current = {
      openSession: (target) => {
        void openTargetSession(target)
      },
      openSessionMenu: (target, anchor) => {
        openRowMenu({
          kind: 'session',
          hostId: target.hostId,
          backend: target.backend,
          sessionId: target.sessionId,
          title: target.title,
          ...(target.pinned === true ? { pinned: true } : {}),
          sessionTarget: target.sessionTarget,
        })(anchor)
      },
    }
  }

  if (fullRemoteMode || pluginUnavailable) return null

  function menuItems(target: RemoteMenuTarget) {
    const rt = runtimeByHost[target.hostId] ?? disconnectedRuntime
    if (target.kind === 'host') return buildRemoteMenuItems(target, { ...rt, connected: rt.phase === 'connected', connecting: rt.phase === 'connecting' }, t)
    const actions = { ...rt.actions }
    if (!rt.actions) {
      actions.sessionCreate = true
      actions.acpSessionCreate = true
    }
    if (supportedRoutes) {
      for (const action of ['workspaceRename', 'workspaceArchive', 'worktreeBranches', 'worktreeCreate', 'worktreeRemove', 'sessionPin', 'sessionRename', 'sessionFork', 'sessionArchive'] as const) {
        if (!supportedRoutes.has(API[action])) actions[action] = false
      }
      if (!supportedRoutes.has(API.sessionCreate)) {
        actions.sessionCreate = false
        actions.acpSessionCreate = false
      }
    }
    return buildRemoteMenuItems(target, { ...rt, actions, legacyRoutes: routeDiscovery.kind === 'legacy' }, t)
  }

  const containerMenu = (target: RowMenuTarget) => {
    const items = menuItems(target)
    if (!items.length) return {}
    const onMenu = openRowMenu(target)
    return {
      onMenu,
      renderActions: (visible: boolean) => [
        ...(items.some(item => item.id === 'sessionCreate') ? [jsx('button', {
          key: 'new', type: 'button', title: t('menu.newSession'), 'aria-label': t('menu.newSession'),
          disabled: creating.has(creationKey(target)), style: iconButtonStyle(visible),
          onClick: (event: MouseEvent & { currentTarget: HTMLElement }) => { event.stopPropagation(); void createSession(target) },
          children: icon('plus'),
        })] : []),
        jsx('button', {
          key: 'menu', type: 'button', title: t('dsRemote.rowMenu'), 'aria-label': t('dsRemote.rowMenu'),
          style: iconButtonStyle(visible),
          onClick: (event: MouseEvent & { currentTarget: HTMLElement }) => { event.stopPropagation(); onMenu(menuAnchorAt(event.currentTarget)) },
          children: icon('ellipsis'),
        }),
      ],
    }
  }

  const renderSessionRows = (
    host: PinnedRemoteHost,
    nodeKey: string,
    depth: number,
    sessions: readonly RemoteSessionItem[],
    ctxInfo: { backend: string; workspaceId: string; workspaceTitle: string; workspacePath: string },
  ): ReactNode[] => {
    const steps = nodeState(host.hostId, ctxInfo.backend, nodeKey)?.expandLevel ?? 0
    const sessView = visibleRemoteSessions(sortRemoteSessions(sessions), steps)
    if (sessView.visible.length === 0) {
      return [
        jsx('div', {
          key: `${nodeKey}:empty`,
          style: { ...dimText(12), padding: '3px 6px', marginLeft: Math.max(0, indentOf(depth) - 6) },
          children: t('dsRemote.noSessions'),
        }),
      ]
    }
    const nodes: ReactNode[] = sessView.visible.map((s) => {
      const isSelected = (activeRemoteHostId === host.hostId && sameSessionId(s.sessionId, activeSessionId))
        || (activeSession?.hostId === host.hostId && activeSession.backend === ctxInfo.backend && sameSessionId(s.sessionId, activeSession.sessionId))
      const title = resolveRemoteSessionDisplayTitle(s, t('dsRemote.newSession'))
      const target: RemoteSessionTarget = {
        hostId: host.hostId, hostName: host.name,
        backend: ctxInfo.backend, workspaceId: ctxInfo.workspaceId,
        workspaceTitle: ctxInfo.workspaceTitle, workspacePath: ctxInfo.workspacePath,
        sessionId: s.sessionId, sessionTitle: title, blank: s.blank === true,
        updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : undefined,
        running: remoteSessionRunning(s),
      }
      return jsx(TreeSessionRow, {
        key: nodeKey + ':s:' + s.sessionId, depth, label: title, t, sessionId: s.sessionId,
        running: remoteSessionRunning(s),
        pending: Boolean(s.pendingInteraction), completed: s.completed === true,
        pinned: s.pinned === true, subagentCount: s.runningSubagents, isCurrent: isSelected,
        onMenu: openRowMenu({ kind: 'session', hostId: host.hostId, backend: ctxInfo.backend, sessionId: s.sessionId, title, pinned: s.pinned, sessionTarget: target }),
        onOpen: () => { void openTargetSession(target) },
      })
    })
    if (sessView.hiddenCount > 0 || sessView.expandedAll) {
      nodes.push(
        jsx(TreeMoreRow, {
          key: `${nodeKey}:more`,
          t,
          depth,
          hiddenCount: sessView.hiddenCount,
          nextBatchCount: sessView.nextBatchCount,
          canCollapse: steps > 0 || sessView.expandedAll,
          onExpand: () => updateNode(host.hostId, ctxInfo.backend, nodeKey, { expandLevel: steps + 1 }),
          onCollapse: () => updateNode(host.hostId, ctxInfo.backend, nodeKey, { expandLevel: 0 }),
        }),
      )
    }
    return nodes
  }

  return jsxs('div', {
    'data-ds-remote-sections': 'true',
    children: [
      ...pinnedHosts.map((host) => {
        const waitingForHosts = discovering && ui.hosts[host.hostId]?.connectionIntent !== 'disconnect'
        const rt = runtimeByHost[host.hostId] ?? (waitingForHosts ? { ...disconnectedRuntime, phase: 'discovering' as const } : disconnectedRuntime)
        const collapsed = ui.hosts[host.hostId]?.collapsed ?? host.collapsed
        const isConnected = rt.phase === 'connected'
        const isConnecting = rt.phase === 'connecting'
        const isError = rt.phase === 'error'
        const hasWorktreeTree =
          (rt.treeMode === 'tier1' || rt.treeMode === 'tier2') && Array.isArray(rt.projects)

        const currentRemoteId = activeRemoteHostId === host.hostId ? activeSessionId : undefined
        const retainedBlankSessions = unopenedSessions.get(host.hostId)
        const visibleProjects = hasWorktreeTree
          ? filterRemoteProjects(rt.projects ?? [], searchQuery, rt.archivedSessionIds, currentRemoteId, { pinnedSessionIds: rt.pinnedSessionIds, ungrouped: rt.ungrouped, retainedBlankSessions })
          : []
        const archivedSet = new Set(rt.archivedSessionIds ?? [])
        const visibleUngrouped = hasWorktreeTree
          ? filterVisibleRemoteTreeSessions(rt.ungrouped ?? [], archivedSet, currentRemoteId, remoteSessionProjection(rt.projects ?? [], rt.ungrouped, rt.pinnedSessionIds), retainedBlankSessions).filter((s) => {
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

        const bodyRows: ReactNode[] = []
        if (!collapsed) {
          if (rt.phase === 'disconnected') {
            bodyRows.push(
              jsx('div', {
                key: 'disc',
                style: { ...dimText(12), padding: '4px 6px', marginLeft: indentOf(0) },
                children: t('dsRemote.connectHint', { host: host.name }),
              }),
            )
          }
          if (isConnecting && !hasAnyVisibleContent) {
            bodyRows.push(
              jsx('div', {
                key: 'conn-wait',
                style: { ...dimText(12), padding: '4px 6px', marginLeft: indentOf(0) },
                children: t('dsRemote.connectingTo', { host: host.name }),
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
                  jsx('span', { children: t('dsRemote.connectFailed') }),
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
                    children: t('dsRemote.retryConnection'),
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
                children: searchQuery.trim() !== '' ? t('dsRemote.noMatches') : t('dsRemote.noWorkspaces'),
              }),
            )
          }

          // ── 三级 Worktree 树（Harness）──
          if (isConnected || isError || (isConnecting && hasAnyVisibleContent)) {
            for (const proj of visibleProjects) {
              const projKey = `p:${proj.key}`
              const isProjOpen = nodeState(host.hostId, 'harness', projKey)?.collapsed === false || searchQuery.trim() !== ''
              const projFallbackWsId = fallbackWorkspaceIdForProject(proj, rt.workspaceByPath)
              const projectPath = pathForProject(proj, rt, proj.isGit ? '' : projFallbackWsId)
              const hasRunning = projectHasRunning(proj)
              const projRenameWsId = primaryWorkspaceIdForProject(proj, rt.workspaceByPath)
              const target: RemoteMenuTarget = proj.isGit
                ? { kind: 'project', hostId: host.hostId, projectKey: proj.key, ...(projRenameWsId ? { workspaceId: projRenameWsId } : {}), path: projectPath, title: proj.title }
                : { kind: 'workspace', hostId: host.hostId, backend: 'harness', projectKey: proj.key, workspaceId: projFallbackWsId, path: projectPath, title: proj.title }

              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: projKey,
                  depth: 0,
                  expanded: isProjOpen,
                  leadIcon: renderRemoteFolderIcon(icon(isProjOpen ? 'folderOpen' : 'folderClose')),
                  label: proj.title,
                  title: projectPath ?? proj.title,
                  runningHighlight: hasRunning,
                  dimmed: isError,
                  onToggle: () => toggleNode(host.hostId, 'harness', projKey),
                  ...containerMenu({ ...target, nodeKey: projKey }),
                }),
              )

              if (isProjOpen && proj.isGit) {
                for (const wt of proj.worktrees as WorktreeNode[]) {
                  const wtKey = `w:${wt.path}`
                  const isWtOpen = nodeState(host.hostId, 'harness', wtKey)?.collapsed === false || searchQuery.trim() !== ''
                  const wtWsId = wt.workspaceId ?? rt.workspaceByPath?.[wt.path]
                  const wtLabel = wt.branch || wt.title
                  const dirBase = basenameOf(wt.path)
                  const sublabel = dirBase !== '' && dirBase !== wtLabel ? dirBase : undefined
                  const wtRunning = wt.sessions.some((s) => remoteSessionRunning(s))

                  bodyRows.push(
                    jsx(TreeContainerRow, {
                      key: wtKey,
                      depth: 1,
                      expanded: isWtOpen,
                      leadIcon: icon('branch'),
                      label: wtLabel,
                      ...(sublabel !== undefined ? { sublabel } : {}),
                      ...(wt.isMain ? { badge: t('worktree.main') } : {}),
                      title: wt.path,
                      runningHighlight: wtRunning,
                      dimmed: isError,
                      onToggle: () => toggleNode(host.hostId, 'harness', wtKey),
                      ...containerMenu({ kind: 'worktree', hostId: host.hostId, backend: 'harness', workspaceId: wtWsId, path: wt.path, title: wt.title, isMain: wt.isMain, nodeKey: wtKey, workspaceTitle: proj.title + ' · ' + wtLabel }),
                    }),
                  )

                  if (isWtOpen) {
                    bodyRows.push(
                      ...renderSessionRows(host, wtKey, 2, wt.sessions, {
                        backend: 'harness',
                        workspaceId: wtWsId ?? '',
                        workspaceTitle: `${proj.title} · ${wtLabel}`,
                        workspacePath: wt.path,
                      }),
                    )
                  }
                }

                if (proj.history.length > 0) {
                  const histKey = `h:${proj.key}`
                  const isHistOpen = nodeState(host.hostId, 'harness', histKey)?.collapsed === false || searchQuery.trim() !== ''
                  bodyRows.push(
                    jsx(TreeContainerRow, {
                      key: histKey,
                      depth: 1,
                      expanded: isHistOpen,
                      leadIcon: icon('clock'),
                      label: t('history.label'),
                      bold: false,
                      dimmed: true,
                      onToggle: () => toggleNode(host.hostId, 'harness', histKey),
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
                    workspacePath: projectPath ?? '',
                  }),
                )
              }
            }

            // 未分组
            if (visibleUngrouped.length > 0) {
              const ugKey = 'ungrouped'
              const isUgOpen = nodeState(host.hostId, 'harness', ugKey)?.collapsed === false || searchQuery.trim() !== ''
              const fallbackWs = rt.workspaces.find((w) => w.backend === 'harness')
              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: ugKey,
                  depth: 0,
                  expanded: isUgOpen,
                  leadIcon: renderRemoteFolderIcon(icon(isUgOpen ? 'folderOpen' : 'folderClose')),
                  label: t('section.ungrouped'),
                  bold: false,
                  dimmed: true,
                  onToggle: () => toggleNode(host.hostId, 'harness', ugKey),
                }),
              )
              if (isUgOpen) {
                bodyRows.push(
                  ...renderSessionRows(host, ugKey, 1, visibleUngrouped, {
                    backend: 'harness',
                    workspaceId: fallbackWs?.workspaceId ?? '',
                    workspaceTitle: t('section.ungrouped'),
                    workspacePath: fallbackWs?.path ?? '',
                  }),
                )
              }
            }

            // 非 Harness 后端（或 flat 回退）
            for (const ws of visibleFlatWorkspaces) {
              const wsKey = `${host.hostId}|${remoteWorkspaceKey(ws.backend, ws.workspaceId)}`
              const nodeKey = flatNodeKey(ws)
              const isWsOpen = nodeState(host.hostId, ws.backend, nodeKey)?.collapsed === false
              const sessState = wsSessions[wsKey]

              bodyRows.push(
                jsx(TreeContainerRow, {
                  key: wsKey,
                  depth: 0,
                  expanded: isWsOpen,
                  leadIcon: renderRemoteFolderIcon(icon(isWsOpen ? 'folderOpen' : 'folderClose')),
                  label: ws.title,
                  ...(ws.backend !== 'harness' ? { badge: backendBadgeText(ws.backend) } : {}),
                  title: ws.path,
                  dimmed: isError,
                  onToggle: () => toggleNode(host.hostId, ws.backend, nodeKey),
                  ...containerMenu({ kind: 'workspace', hostId: host.hostId, ...ws, nodeKey, ...(ws.backend === 'harness' ? { projectKey: 'ws:' + ws.workspaceId } : {}) }),
                }),
              )

              if (isWsOpen) {
                if (sessState?.loading && (sessState.sessions?.length ?? 0) === 0) {
                  bodyRows.push(
                    jsx('div', {
                      key: `${wsKey}:loading`,
                      style: { ...dimText(12), padding: '3px 6px', marginLeft: Math.max(0, indentOf(1) - 6) },
                      children: t('dsRemote.loadingSessions'),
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
                    ...renderSessionRows(host, nodeKey, 1, ws.backend === 'harness'
                      ? filterVisibleRemoteTreeSessions(sessState?.sessions ?? [], archivedSet, currentRemoteId,
                          remoteSessionProjection([], sessState?.sessions, rt.pinnedSessionIds), retainedBlankSessions)
                      : sessState?.sessions ?? [], {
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

        const hostFeedback = feedbackByHost[host.hostId]
        const showFeedback = hostFeedback && (!hostFeedback.requiresLegacyRoutes || routeDiscovery.kind === 'legacy')
        return jsxs(
          'div',
          {
            key: `ds-remote-host:${host.hostId}`,
            children: [
              jsx(HostSectionHeaderRow, {
                hostName: host.name,
                collapsed,
                phase: rt.phase,
                t,
                onToggle: () => updateHostUi(host.hostId, current => ({ ...current, collapsed: !collapsed })),
                onConnectOrDisconnect: () => {
                  if (isConnected || isConnecting) void disconnectHost(host.hostId)
                  else void connectHost(host.hostId)
                },
                onMenu: openRowMenu({ kind: 'host', hostId: host.hostId, includeNonHarness: host.includeNonHarness, canSwitch: isConnected || discoveredHosts.some(entry => entry.hostId === host.hostId && entry.online) }),
              }),
              showFeedback ? jsxs('div', {
                key: 'feedback', role: hostFeedback.error ? 'alert' : 'status',
                style: { ...dimText(), display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px' },
                children: [
                  jsx('span', { key: 'message', style: { flex: 1, overflowWrap: 'anywhere' }, children: hostFeedback.message }),
                  hostFeedback.undo ? jsx('button', {
                    key: 'undo', type: 'button', onClick: () => { void hostFeedback.undo?.() }, children: t('dsRemote.undo'),
                  }) : null,
                  jsx('button', { key: 'dismiss', type: 'button', 'aria-label': t('dsRemote.dismiss'), onClick: () => dismissFeedback(host.hostId), children: '×' }),
                ],
              }) : null,
              ...bodyRows,
            ],
          },
        )
      }),

      menu ? jsx(P.Menu, {
        key: 'remote-menu', open: true, portal: true, anchor: null,
        anchorPoint: { x: menu.anchor.x, y: menu.anchor.y },
        items: menuItems(menu.target).map(item => ({ ...item, icon: item.id === 'sessionPin' || item.id === 'sessionUnpin' ? jsx(PinIcon, {}) : icon(item.icon) })),
        onClose: closeMenu,
        onSelect: (id: RemoteMenuAction) => {
          closeMenu()
          if (menuItems(menu.target).some(item => item.id === id)) selectRemoteAction(menu.target, id)
        },
      }) : null,

      jsx(RenameDialog, {
        key: 'remote-rename', t,
        state: renameState,
        onClose: () => setRename(null),
        onSubmit: async (title: string) => {
          if (!rename) return
          setRename(null)
          const isSession = rename.kind === 'session'
          const id = isSession ? rename.sessionId : rename.workspaceId
          if (!id) return
          await performAction(rename.hostId, 'rename:' + (isSession ? 'session:' : 'workspace:') + id, async () => {
            requireSuccess(await writeMutation(
              rename.hostId,
              isSession ? API.sessionRename : API.workspaceRename,
              isSession ? { sessionId: id, title } : { workspaceId: id, title },
              { verify(snapshot) {
                const confirmed = isSession
                  ? sessionsInSnapshot(snapshot).some(session => sameSessionId(session.sessionId, id) && session.title === title)
                  : snapshot.workspaces.some(workspace => workspace.backend === 'harness' && workspace.workspaceId === id && workspace.title === title) ||
                    snapshot.projects?.some(project => (project.key === 'ws:' + id && project.title === title) ||
                      (rename.kind === 'project' && project.key === rename.projectKey && project.title === title) ||
                      project.worktrees.some(worktree => (worktree.workspaceId ?? snapshot.workspaceByPath?.[worktree.path]) === id && worktree.title === title))
                if (confirmed) return { ok: true }
              } },
            ))
          })
        },
      }),

      activeArchive ? jsx(ConfirmActionDialog, {
        key: 'remote-archive-active', t,
        title: t('dsRemote.archiveActiveTitle'),
        message: t('dsRemote.archiveActiveMessage', { name: activeArchive.title }),
        confirmText: t('dsRemote.archiveActiveConfirm'),
        onClose: () => setActiveArchive(null),
        onConfirm: () => {
          setActiveArchive(null)
          void archiveSession(activeArchive, true)
        },
      }) : null,

      createWorktree?.path ? jsx(CreateWorktreeDialog, {
        key: 'remote-create-worktree', t,
        state: { repoPath: createWorktree.path, label: createWorktree.title, baseCandidates: [] },
        remoteRoutes: { branches: API.worktreeBranches, create: API.worktreeCreate },
        post: (route: string, body: Record<string, unknown>) => route === API.worktreeBranches
          ? postAction(createWorktree.hostId, route, body)
          : writeMutation(createWorktree.hostId, route, body, {
              hasReceipt: result => typeof result['worktreePath'] === 'string' && result['worktreePath'] !== '',
              verify(snapshot) {
                if (snapshot.tier !== 1) return
                const worktree = snapshot.projects?.find(project => project.key === createWorktree.projectKey)?.worktrees
                  .find(tree => tree.path === body['targetPath'] && tree.branch === body['branch'] && tree.exists)
                if (worktree) return { ok: true, worktreePath: worktree.path }
              },
            }),
        onClose: () => setCreateWorktree(null),
        onBusy: () => {},
        onError: (message: string) => feedback(createWorktree.hostId, message, { error: true }),
        onWarning: (message: string | null) => { if (message) feedback(createWorktree.hostId, message) },
        onCreated: (worktreePath: string | undefined, workspaceId: string | undefined) => {
          if (worktreePath) {
            const nodeKey = 'w:' + worktreePath
            updateNode(createWorktree.hostId, 'harness', 'p:' + createWorktree.projectKey, { collapsed: false })
            updateNode(createWorktree.hostId, 'harness', nodeKey, { collapsed: false })
            if (workspaceId) {
              void createSession({ kind: 'worktree', hostId: createWorktree.hostId, backend: 'harness', workspaceId, path: worktreePath, nodeKey, title: basenameOf(worktreePath), isMain: false })
            }
          }
        },
      }) : null,

      removeWorktree ? jsx(RemoveWorktreeDialog, {
        key: 'remote-remove-worktree', t,
        target: { path: removeWorktree.path, label: removeWorktree.title },
        remoteRoute: API.worktreeRemove,
        post: (route: string, body: Record<string, unknown>) => writeMutation(removeWorktree.hostId, route, body, {
          verify(snapshot) {
            if (snapshot.tier === 1 && snapshot.projects && !snapshot.projects.some(project =>
              project.worktrees.some(tree => tree.path === removeWorktree.path && tree.exists))) return { ok: true }
          },
        }),
        onClose: () => setRemoveWorktree(null),
        onBusy: () => {},
        onError: (message: string) => feedback(removeWorktree.hostId, message, { error: true }),
        onRemoved: () => {},
      }) : null,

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
          children: '+ ' + t('dsRemote.addHost'),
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
                    jsx('strong', { style: { fontSize: 14 }, children: t('dsRemote.pickerTitle') }),
                    jsx('button', {
                      type: 'button',
                      onClick: () => setPickerOpen(false),
                      style: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 14 },
                      'aria-label': t('dialog.cancel'),
                      children: '✕',
                    }),
                  ],
                }),
                pickerLoading ? jsx('div', { style: dimText(12), children: t('dsRemote.loadingHosts') }) : null,
                pickerError !== null
                  ? jsx('div', {
                      style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #EF4444)' },
                      children: pickerError,
                    })
                  : null,
                !pickerLoading && pickerError === null && discoveredHosts.length === 0
                  ? jsx('div', { style: dimText(12), children: t('dsRemote.noHosts') })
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
                              children: (host.platform ?? t('dsRemote.unknownPlatform')) + ' · ' + t(host.online ? 'dsRemote.online' : 'dsRemote.offline'),
                            }),
                          ],
                        }),
                        jsx('button', {
                          type: 'button',
                          disabled: alreadyPinned,
                          onClick: () => {
                            updateHostUi(host.hostId, current => ({ ...current, connectionIntent: undefined }))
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
                          children: t(alreadyPinned ? 'dsRemote.alreadyPinned' : 'dsRemote.add'),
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
