/**
 * 主区域内置远端会话视图（`Remote Session View`），注册于 `main` 槽位（key: `ds-remote-session`）。
 *
 * 在保持本地 DSH 不切换的前提下，依托宿主 `/dsh-worktree-groups/ds-remote/*` 端点，
 * 提供远端会话历史读取与分页、运行中自动刷新、审批等待提示条、发消息/中断、
 * 空白会话 Preset 选择，以及一键切入完整 `ds-harness-remote` 模式的逃生舱。
 */

import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { jsx as jsxRaw, jsxs as jsxsRaw } from 'react/jsx-runtime'

import {
  doesRemoteSessionNeedInput,
  isRemoteSessionRunning,
  parseRemoteSessionRecords,
  PENDING_REMOTE_WORKSPACE_KEY,
  sharedRemoteViewStore,
  type RemoteChatMessage,
  type RemoteSessionTarget,
} from './ds-remote-model.js'

type Any = any
type JsxLike = (type: Any, props?: Any, key?: Any) => ReactNode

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

const API = {
  sessionRead: '/dsh-worktree-groups/ds-remote/session/read',
  sessionSend: '/dsh-worktree-groups/ds-remote/session/send',
  sessionInterrupt: '/dsh-worktree-groups/ds-remote/session/interrupt',
  presets: '/dsh-worktree-groups/ds-remote/presets',
  sessionPreset: '/dsh-worktree-groups/ds-remote/session/preset',
  switchFull: '/dsh-worktree-groups/ds-remote/switch-full',
} as const

interface ReadCursor {
  beforeSeq: number
  throughSeq: number
}

interface PresetItem {
  id: string
  name: string
}

async function postJson(url: string, body: Record<string, unknown>): Promise<Record<string, Any>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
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

export interface RemoteSessionPanelProps {
  readonly onClosePanel?: () => void
}

class RemotePanelBoundary extends Component<{ children?: ReactNode }, { error?: string }> {
  override state: { error?: string } = {}

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) }
  }

  override render(): ReactNode {
    if (this.state.error !== undefined) {
      return jsxs('div', {
        style: { padding: 24, fontSize: 13, color: 'var(--dsw-alias-state-error-primary, #EF4444)' },
        children: [
          jsx('strong', { children: '远端会话视图渲染异常：' }),
          jsx('span', { children: this.state.error }),
        ],
      })
    }
    return this.props.children ?? null
  }
}

function RemoteSessionPanelInner(props: RemoteSessionPanelProps): ReactNode {
  const [target, setTarget] = useState<RemoteSessionTarget | null>(() => sharedRemoteViewStore.getActive())
  const [loading, setLoading] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rawRecords, setRawRecords] = useState<unknown[]>([])
  const [olderMessages, setOlderMessages] = useState<RemoteChatMessage[]>([])
  const [status, setStatus] = useState<unknown>('idle')
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<ReadCursor | null>(null)
  const [agentPreset, setAgentPreset] = useState<string | undefined>(undefined)
  const [presets, setPresets] = useState<PresetItem[]>([])
  const [presetBusy, setPresetBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [interrupting, setInterrupting] = useState(false)
  const [switchingFull, setSwitchingFull] = useState(false)

  const scrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    return sharedRemoteViewStore.subscribe(() => {
      setTarget(sharedRemoteViewStore.getActive())
    })
  }, [])

  const fetchLatest = useCallback(async (t: RemoteSessionTarget, silent = false) => {
    if (!silent) {
      setLoading(true)
      setError(null)
    }
    try {
      const res = await postJson(API.sessionRead, {
        hostId: t.hostId,
        backend: t.backend,
        workspaceId: t.workspaceId,
        sessionId: t.sessionId,
        maxMessages: 30,
      })
      if (res['ok'] === true) {
        setRawRecords(Array.isArray(res['records']) ? (res['records'] as unknown[]) : [])
        setStatus(res['status'] ?? 'idle')
        setHasMore(res['hasMore'] === true)
        const nc = res['nextCursor']
        if (
          nc !== null &&
          typeof nc === 'object' &&
          typeof (nc as Record<string, unknown>)['beforeSeq'] === 'number' &&
          typeof (nc as Record<string, unknown>)['throughSeq'] === 'number'
        ) {
          setNextCursor(nc as ReadCursor)
        } else {
          setNextCursor(null)
        }
        if (typeof res['agentPreset'] === 'string') setAgentPreset(res['agentPreset'])
        setError(null)
      } else if (!silent) {
        setError(typeof res['message'] === 'string' ? res['message'] : '读取远端会话失败')
      }
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  // 切换目标会话时重置并加载
  useEffect(() => {
    setOlderMessages([])
    setRawRecords([])
    setHasMore(false)
    setNextCursor(null)
    setAgentPreset(undefined)
    setPresets([])
    setError(null)
    if (target === null) return
    void fetchLatest(target, false)
    if (target.backend === 'harness') {
      void postJson(API.presets, { hostId: target.hostId, workspaceId: target.workspaceId })
        .then((res) => {
          if (res['ok'] === true && Array.isArray(res['presets'])) {
            const list: PresetItem[] = []
            for (const p of res['presets']) {
              if (p !== null && typeof p === 'object' && typeof (p as Record<string, unknown>)['id'] === 'string') {
                const rec = p as Record<string, unknown>
                list.push({
                  id: rec['id'] as string,
                  name: typeof rec['name'] === 'string' && rec['name'] !== '' ? rec['name'] : (rec['id'] as string),
                })
              }
            }
            setPresets(list)
          }
        })
        .catch(() => undefined)
    }
  }, [target, fetchLatest])

  const latestMessages = useMemo(() => parseRemoteSessionRecords(rawRecords), [rawRecords])
  const allMessages = useMemo(() => {
    if (olderMessages.length === 0) return latestMessages
    const seenSeq = new Set(olderMessages.map((m) => `${m.role}:${m.seq}`))
    const tail = latestMessages.filter((m) => !seenSeq.has(`${m.role}:${m.seq}`))
    return [...olderMessages, ...tail]
  }, [olderMessages, latestMessages])

  const running = useMemo(() => isRemoteSessionRunning(status), [status])
  const needsInput = useMemo(() => doesRemoteSessionNeedInput(status, rawRecords), [status, rawRecords])

  // 运行中自动轮询刷新最新进展
  useEffect(() => {
    if (target === null || !running) return
    const timer = setInterval(() => {
      void fetchLatest(target, true)
    }, 3000)
    return () => clearInterval(timer)
  }, [target, running, fetchLatest])

  // 有新消息时滚动到底部
  useEffect(() => {
    const el = scrollRef.current
    if (el !== null) {
      el.scrollTop = el.scrollHeight
    }
  }, [latestMessages.length])

  const handleLoadOlder = useCallback(async () => {
    if (target === null || nextCursor === null || loadingOlder) return
    setLoadingOlder(true)
    try {
      const res = await postJson(API.sessionRead, {
        hostId: target.hostId,
        backend: target.backend,
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
        cursor: nextCursor,
        maxMessages: 30,
      })
      if (res['ok'] === true) {
        const pageMsgs = parseRemoteSessionRecords(res['records'])
        setOlderMessages((prev) => [...pageMsgs, ...prev])
        setHasMore(res['hasMore'] === true)
        const nc = res['nextCursor']
        setNextCursor(
          nc !== null &&
            typeof nc === 'object' &&
            typeof (nc as Record<string, unknown>)['beforeSeq'] === 'number' &&
            typeof (nc as Record<string, unknown>)['throughSeq'] === 'number'
            ? (nc as ReadCursor)
            : null,
        )
      }
    } finally {
      setLoadingOlder(false)
    }
  }, [target, nextCursor, loadingOlder])

  const handleSend = useCallback(async () => {
    if (target === null || sending || draft.trim() === '') return
    const text = draft.trim()
    setSending(true)
    setError(null)
    try {
      const res = await postJson(API.sessionSend, {
        hostId: target.hostId,
        backend: target.backend,
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
        message: text,
      })
      if (res['ok'] === true) {
        setDraft('')
        setStatus('running')
        void fetchLatest(target, true)
      } else {
        setError(typeof res['message'] === 'string' ? res['message'] : '发送消息失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }, [target, sending, draft, fetchLatest])

  const handleInterrupt = useCallback(async () => {
    if (target === null || interrupting) return
    setInterrupting(true)
    try {
      await postJson(API.sessionInterrupt, {
        hostId: target.hostId,
        backend: target.backend,
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
      })
      void fetchLatest(target, true)
    } finally {
      setInterrupting(false)
    }
  }, [target, interrupting, fetchLatest])

  const handleSelectPreset = useCallback(
    async (presetId: string) => {
      if (target === null || presetBusy || presetId === '') return
      setPresetBusy(true)
      try {
        const res = await postJson(API.sessionPreset, {
          hostId: target.hostId,
          workspaceId: target.workspaceId,
          sessionId: target.sessionId,
          preset: presetId,
        })
        if (res['ok'] === true) {
          setAgentPreset(presetId)
        } else {
          setError(typeof res['message'] === 'string' ? res['message'] : '切换预设失败')
        }
      } finally {
        setPresetBusy(false)
      }
    },
    [target, presetBusy],
  )

  const handleSwitchFullRemote = useCallback(async () => {
    if (target === null || switchingFull) return
    setSwitchingFull(true)
    setError(null)
    try {
      // 写入 ds-harness-remote 约定的待落位工作区键，切换后自动定位到对应工作区
      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.setItem(
            PENDING_REMOTE_WORKSPACE_KEY,
            JSON.stringify({
              targetDeviceId: target.hostId,
              workspaceId: target.workspaceId,
              path: target.workspacePath,
              backend: target.backend,
            }),
          )
        } catch {
          // 忽略存储异常
        }
      }
      const res = await postJson(API.switchFull, { hostId: target.hostId })
      if (res['ok'] === true) {
        sharedRemoteViewStore.setActive(null)
        props.onClosePanel?.()
      } else {
        setError(typeof res['message'] === 'string' ? res['message'] : '切换至完整 Remote 模式失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSwitchingFull(false)
    }
  }, [target, switchingFull, props])

  if (target === null) {
    return jsxs('div', {
      style: {
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        padding: 24,
        color: 'var(--dsw-alias-text-secondary, inherit)',
      },
      children: [
        jsx('div', { style: { fontSize: 14 }, children: '请在左侧 Remote 分区选择一个远端会话' }),
        jsx('button', {
          type: 'button',
          onClick: () => props.onClosePanel?.(),
          style: btnStyle,
          children: '返回本地',
        }),
      ],
    })
  }

  const canSend = target.backend !== 'codex'
  const showPresetPicker = target.backend === 'harness' && allMessages.length === 0 && presets.length > 0

  return jsxs('div', {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--dsw-alias-bg-canvas, transparent)',
      color: 'var(--dsw-alias-text-primary, inherit)',
    },
    children: [
      // 顶栏
      jsxs('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 16px',
          borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.2))',
          flexShrink: 0,
        },
        children: [
          jsxs('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 },
            children: [
              jsx('span', {
                style: {
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: 'rgba(59,130,246,0.16)',
                  color: 'var(--dsw-alias-brand-primary, #3B82F6)',
                  flexShrink: 0,
                },
                children: `Remote · ${target.hostName}`,
              }),
              jsx('span', {
                style: { fontSize: 12, opacity: 0.7, flexShrink: 0 },
                title: target.workspacePath,
                children: target.workspaceTitle,
              }),
              jsx('span', { style: { opacity: 0.4 }, children: '/' }),
              jsx('strong', {
                style: {
                  fontSize: 13,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
                children: target.sessionTitle,
              }),
              running
                ? jsx('span', {
                    style: {
                      fontSize: 11,
                      color: 'var(--dsw-alias-brand-primary, #3B82F6)',
                      flexShrink: 0,
                    },
                    children: '● 运行中',
                  })
                : null,
            ],
          }),
          jsxs('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 },
            children: [
              jsx('button', {
                type: 'button',
                onClick: () => void fetchLatest(target, false),
                disabled: loading,
                style: btnStyle,
                children: loading ? '刷新中…' : '刷新',
              }),
              jsx('button', {
                type: 'button',
                onClick: () => void handleSwitchFullRemote(),
                disabled: switchingFull,
                style: {
                  ...btnStyle,
                  borderColor: 'var(--dsw-alias-brand-primary, #3B82F6)',
                  color: 'var(--dsw-alias-brand-primary, #3B82F6)',
                },
                children: switchingFull ? '切换中…' : '在完整 Remote 模式打开',
              }),
              jsx('button', {
                type: 'button',
                onClick: () => {
                  sharedRemoteViewStore.setActive(null)
                  props.onClosePanel?.()
                },
                style: btnStyle,
                children: '返回本地',
              }),
            ],
          }),
        ],
      }),

      // 审批 / 等待用户输入提示条
      needsInput
        ? jsxs('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 16px',
              background: 'rgba(245,158,11,0.14)',
              borderBottom: '1px solid rgba(245,158,11,0.35)',
              fontSize: 12,
              flexShrink: 0,
            },
            children: [
              jsx('span', { children: '远端会话正在等待审批或人工确认，请切入完整 Remote 模式处理。' }),
              jsx('button', {
                type: 'button',
                onClick: () => void handleSwitchFullRemote(),
                disabled: switchingFull,
                style: { ...btnStyle, borderColor: '#F59E0B', color: '#F59E0B' },
                children: '立即切完整 Remote',
              }),
            ],
          })
        : null,

      // 错误条
      error !== null
        ? jsx('div', {
            style: {
              padding: '8px 16px',
              background: 'rgba(239,68,68,0.12)',
              color: 'var(--dsw-alias-state-error-primary, #EF4444)',
              fontSize: 12,
              flexShrink: 0,
            },
            children: error,
          })
        : null,

      // 消息列表
      jsxs('div', {
        ref: scrollRef,
        style: {
          flex: 1,
          overflowY: 'auto',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        },
        children: [
          hasMore && nextCursor !== null
            ? jsx('div', {
                style: { display: 'flex', justifyContent: 'center' },
                children: jsx('button', {
                  type: 'button',
                  onClick: () => void handleLoadOlder(),
                  disabled: loadingOlder,
                  style: btnStyle,
                  children: loadingOlder ? '加载更早消息中…' : '加载更早消息',
                }),
              })
            : null,

          loading && allMessages.length === 0
            ? jsx('div', { style: { fontSize: 13, opacity: 0.65, textAlign: 'center', paddingTop: 24 }, children: '正在加载远端会话记录…' })
            : null,

          !loading && allMessages.length === 0
            ? jsx('div', {
                style: { fontSize: 13, opacity: 0.65, textAlign: 'center', paddingTop: 32 },
                children: '这是一个空白远端会话，在下方输入消息即可开始对话。',
              })
            : null,

          ...allMessages.map((msg) => {
            const isUser = msg.role === 'user'
            const isTool = msg.role === 'tool'
            const isSystem = msg.role === 'system'
            return jsxs(
              'div',
              {
                key: msg.id,
                style: {
                  alignSelf: isUser ? 'flex-end' : 'stretch',
                  maxWidth: isUser ? '80%' : '100%',
                  padding: isTool ? '6px 10px' : '10px 14px',
                  borderRadius: 8,
                  fontSize: isTool ? 12 : 13,
                  lineHeight: 1.55,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  background: isUser
                    ? 'rgba(59,130,246,0.16)'
                    : isSystem
                      ? 'rgba(245,158,11,0.12)'
                      : isTool
                        ? 'rgba(128,128,128,0.1)'
                        : 'var(--dsw-alias-bg-surface, rgba(128,128,128,0.06))',
                  border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.16))',
                },
                children: [
                  jsxs('div', {
                    style: { fontSize: 11, opacity: 0.65, marginBottom: 4, display: 'flex', gap: 6 },
                    children: [
                      jsx('span', {
                        children: isUser
                          ? '你'
                          : isTool
                            ? `工具 · ${msg.toolName ?? 'tool'}`
                            : isSystem
                              ? '系统提示'
                              : '助手',
                      }),
                      msg.truncated ? jsx('span', { children: '（内容已截断）' }) : null,
                    ],
                  }),
                  jsx('div', { children: msg.text }),
                ],
              },
            )
          }),
        ],
      }),

      // 底部输入区
      jsxs('div', {
        style: {
          padding: '10px 16px 14px',
          borderTop: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.2))',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          flexShrink: 0,
        },
        children: [
          showPresetPicker
            ? jsxs('div', {
                style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 },
                children: [
                  jsx('span', { style: { opacity: 0.7 }, children: 'Agent Preset:' }),
                  jsx('select', {
                    value: agentPreset ?? '',
                    disabled: presetBusy,
                    onChange: (ev: Any) => void handleSelectPreset(ev.target.value),
                    style: {
                      background: 'var(--dsw-alias-bg-surface, transparent)',
                      color: 'inherit',
                      border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))',
                      borderRadius: 5,
                      padding: '2px 6px',
                      fontSize: 12,
                    },
                    children: [
                      jsx('option', { key: '__default', value: '', children: '默认预设' }),
                      ...presets.map((p) => jsx('option', { key: p.id, value: p.id, children: p.name })),
                    ],
                  }),
                ],
              })
            : null,

          canSend
            ? jsxs('div', {
                style: { display: 'flex', gap: 8, alignItems: 'flex-end' },
                children: [
                  jsx('textarea', {
                    value: draft,
                    onChange: (ev: Any) => setDraft(ev.target.value),
                    onKeyDown: (ev: Any) => {
                      if (ev.key === 'Enter' && !ev.shiftKey) {
                        ev.preventDefault()
                        void handleSend()
                      }
                    },
                    placeholder: `向 ${target.hostName} 发送消息（Enter 发送，Shift+Enter 换行）…`,
                    rows: 2,
                    style: {
                      flex: 1,
                      resize: 'vertical',
                      minHeight: 40,
                      maxHeight: 160,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))',
                      background: 'var(--dsw-alias-bg-surface, transparent)',
                      color: 'inherit',
                      fontSize: 13,
                      fontFamily: 'inherit',
                    },
                  }),
                  running
                    ? jsx('button', {
                        type: 'button',
                        onClick: () => void handleInterrupt(),
                        disabled: interrupting,
                        style: {
                          ...btnStyle,
                          padding: '8px 14px',
                          borderColor: 'var(--dsw-alias-state-error-primary, #EF4444)',
                          color: 'var(--dsw-alias-state-error-primary, #EF4444)',
                        },
                        children: interrupting ? '停止中…' : '停止',
                      })
                    : null,
                  jsx('button', {
                    type: 'button',
                    onClick: () => void handleSend(),
                    disabled: sending || draft.trim() === '',
                    style: {
                      ...btnStyle,
                      padding: '8px 16px',
                      background: 'var(--dsw-alias-brand-primary, #3B82F6)',
                      borderColor: 'var(--dsw-alias-brand-primary, #3B82F6)',
                      color: '#fff',
                      opacity: sending || draft.trim() === '' ? 0.55 : 1,
                    },
                    children: sending ? '发送中…' : '发送',
                  }),
                ],
              })
            : jsx('div', {
                style: { fontSize: 12, opacity: 0.7 },
                children: '当前后端暂不支持在内置视图直接发消息，请点击右上角「在完整 Remote 模式打开」。',
              }),
        ],
      }),
    ],
  })
}

export function RemoteSessionPanel(props: RemoteSessionPanelProps): ReactNode {
  return jsx(RemotePanelBoundary, {
    children: jsx(RemoteSessionPanelInner, props),
  })
}

const btnStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))',
  background: 'transparent',
  color: 'inherit',
  borderRadius: 6,
  padding: '4px 10px',
  fontSize: 12,
  cursor: 'pointer',
}
