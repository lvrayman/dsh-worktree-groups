/** Dialogs shared by the local sidebar and fixed remote sections. */
import * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { jsx as jsxRaw, jsxs as jsxsRaw } from 'react/jsx-runtime'
import type { Translate } from './locales.js'
import { iconSize, resolveIcon, type IconName } from './icons.js'
import {
  applyWorktreeFormChange,
  createInitialWorktreeForm,
  defaultProjectNameFor,
  evaluateWorktreeForm,
  type WorktreeFormBranch,
  type WorktreeFormHint,
  type WorktreeFormState,
} from './worktree-form.js'

type Any = any
const P: Any = Primitives
type JsxLike = (type: Any, props?: Any, key?: Any) => ReactNode

/**
 * 把 `key` 从 props 里摘出来交给 `jsx` 的第三参。
 *
 * React 19 起对"props 里带 key"发警告（`key` 必须直接传给 jsx，不能 spread）；
 * 本文件为了让 `children` 与 `key` 一处在源码里可见，历史上把两者都写在 props 里，
 * 这里统一在边界处拆开，源码写法不变、运行时形态正确。
 */
function splitKey(props: Any, key: Any): { rest: Any; key: Any } {
  if (props === null || typeof props !== 'object') return { rest: props, key }
  if (!Object.prototype.hasOwnProperty.call(props, 'key')) return { rest: props, key }
  const { key: innerKey, ...rest } = props as Record<string, unknown>
  return { rest, key: key ?? innerKey }
}

const jsx: JsxLike = ((type: Any, props?: Any, key?: Any) => {
  const split = splitKey(props, key)
  return jsxRaw(type, split.rest, split.key)
}) as Any

const jsxs: JsxLike = ((type: Any, props?: Any, key?: Any) => {
  const split = splitKey(props, key)
  return jsxsRaw(type, split.rest, split.key)
}) as Any

function icon(name: IconName, props?: Any): ReactNode {
  const resolved = resolveIcon(P, name)
  return jsx(resolved.Component, { size: iconSize(name), ...props })
}

const ROUTE_WORKTREE_BRANCHES = '/dsh-worktree-groups/worktree-branches'
const ROUTE_WORKTREE_CREATE = '/dsh-worktree-groups/worktree-create'
const ROUTE_WORKTREE_REMOVE = '/dsh-worktree-groups/worktree-remove'

/** 目录 basename（接受 `/` 与 `\`，忽略尾分隔符）。 */
function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(cut + 1)
}

/** 存在性判定（`undefined` / `null` 都算缺失）。 */
function present<T>(value: T | undefined | null): value is T {
  return value !== undefined && value !== null
}

/** 输入控件统一样式。 */
export function fieldStyle(): CSSProperties {
  return {
    width: '100%',
    minWidth: 0,
    height: 34,
    boxSizing: 'border-box',
    border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
    borderRadius: 10,
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: 13.5,
    padding: '0 12px',
    outline: 'none',
  }
}

/** 次要文字（三级灰）。 */
function dimText(size = 12): CSSProperties {
  return { fontSize: size, color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-dimmed))' }
}

/** 重命名弹窗的入参。 */
export interface RenameState {
  kind: 'workspace' | 'session'
  id: string
  value: string
}

/** 新建 worktree 弹窗的入参。 */
export interface CreateState {
  /** 主仓路径（`worktree-create.repoPath`）。 */
  repoPath: string
  /** 分支候选（同仓 worktree 的分支名）。 */
  baseCandidates: string[]
  /** 由当前树视图派生的初始分支种子（含已检出 worktree 信息，拉取 `/worktree-branches` 前立即可用）。 */
  initialBranches?: WorktreeFormBranch[]
  /** 弹窗标题里显示的名字。 */
  label: string
}

/** 弹窗底部按钮行。 */
export function DialogActions(props: {
  t: Translate
  busy: boolean
  confirmText: string
  disabled?: boolean
  onCancel(): void
  onConfirm(): void
}): ReactNode {
  return jsxs('div', {
    style: { display: 'flex', justifyContent: 'flex-end', gap: 8 },
    children: [
      jsx(P.Button, {
        key: 'cancel',
        variant: 'outline',
        size: 'sm',
        disabled: props.busy,
        onClick: props.onCancel,
        children: props.t('dialog.cancel'),
      }),
      jsx(P.Button, {
        key: 'confirm',
        variant: 'primary',
        size: 'sm',
        disabled: props.busy || props.disabled === true,
        onClick: props.onConfirm,
        children: props.confirmText,
      }),
    ],
  })
}

// ────────────────────────────────────────────────────────────────────────────
// 三个弹窗
// ────────────────────────────────────────────────────────────────────────────

/** 重命名弹窗（会话 / 工作区共用；D10 的"重命名"，D14 的"重命名工作区"）。 */
export function RenameDialog(props: {
  state: Pick<RenameState, 'kind' | 'value'> | null
  t: Translate
  onClose(): void
  onSubmit(value: string): void
}): ReactNode {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const state = props.state

  useEffect(() => {
    if (state === null) return
    setDraft(state.value)
    inputRef.current?.focus()
  }, [state])

  if (state === null) return null
  const title = state.kind === 'session' ? props.t('dialog.renameSession') : props.t('dialog.renameWorkspace')
  const submit = (): void => {
    const value = draft.trim()
    if (value === '') return
    props.onSubmit(value)
  }
  return jsx(P.Modal, {
    open: true,
    onClose: props.onClose,
    title,
    closeLabel: props.t('dialog.cancel'),
    children: jsxs('div', {
      style: { display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box' },
      children: [
        jsx('input', {
          key: 'input',
          ref: inputRef,
          value: draft,
          'aria-label': title,
          onChange: (event: Any) => { setDraft(String(event?.target?.value ?? '')) },
          onKeyDown: (event: Any) => { if (event.key === 'Enter') submit() },
          style: { ...fieldStyle(), fontSize: 14 },
        }),
        jsx(DialogActions, {
          key: 'actions',
          t: props.t,
          busy: false,
          confirmText: props.t('dialog.confirm'),
          disabled: draft.trim() === '',
          onCancel: props.onClose,
          onConfirm: submit,
        }),
      ],
    }),
  })
}

/** 把 `WorktreeFormHint` 渲染为中文提示文案。 */
function formatWorktreeHint(hint: WorktreeFormHint | null, t: Translate): string | null {
  if (hint === null) return null
  switch (hint.code) {
    case 'branchCheckedOut':
      return t('worktree.hint.branchCheckedOut', { branch: hint.branch, worktreeName: hint.worktreeName })
    case 'branchExists':
      return t('worktree.hint.branchExists', { branch: hint.branch })
    case 'newBranchRequired':
      return t('worktree.hint.newBranchRequired')
    case 'invalidProjectName':
      return t('worktree.hint.invalidProjectName')
    case 'invalidLocation':
      return t('worktree.hint.invalidLocation')
    case 'sameAsMainRepo':
      return t('worktree.hint.sameAsMainRepo')
  }
}

/** 从 `state.baseCandidates` 构造拉取 `/worktree-branches` 前的初始分支种子。 */
function seedBranchesFromCandidates(repoPath: string, candidates: readonly string[]): WorktreeFormBranch[] {
  return candidates.map((name, index) => ({
    name,
    kind: 'local',
    ...(index === 0 ? { isCurrent: true, checkedOutWorktreeName: baseName(repoPath), checkedOutWorktreePath: repoPath } : {}),
  }))
}

/** 校验并归一化 `/worktree-branches` 返回的分支数组。 */
function parseBranchesResponse(raw: unknown): WorktreeFormBranch[] {
  if (!Array.isArray(raw)) return []
  const out: WorktreeFormBranch[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = typeof rec['name'] === 'string' ? rec['name'].trim() : ''
    if (name === '') continue
    const kind = rec['kind'] === 'remote' ? 'remote' : 'local'
    const entry: WorktreeFormBranch = { name, kind }
    if (rec['isCurrent'] === true) entry.isCurrent = true
    if (typeof rec['checkedOutWorktreeName'] === 'string' && rec['checkedOutWorktreeName'] !== '') {
      entry.checkedOutWorktreeName = rec['checkedOutWorktreeName']
    }
    if (typeof rec['checkedOutWorktreePath'] === 'string' && rec['checkedOutWorktreePath'] !== '') {
      entry.checkedOutWorktreePath = rec['checkedOutWorktreePath']
    }
    out.push(entry)
  }
  return out
}

/**
 * 新建 worktree 弹窗（2026-11-26 IDEA 风格重构）：
 * - 基于分支（`From branch`）：全量本地/远端分支下拉，标出已在 worktree 检出的分支；
 * - `[ ] 新建分支`（`New branch`）：复选框 + 输入框，默认不勾选；
 * - 目录名（`Project name`）：默认 `<主仓名>-<有效分支>`，未手动编辑前自动联动；
 * - 位置（`Location`）：默认 `<主仓父目录>`，可手动编辑或点目录图标调用 `pickDirectory()`；
 * - 底部预览 `worktree 将创建在：<Location>/<Project name>` + 内联校验提示；
 * - 布局彻底响应式（`width: '100%'`, `minWidth: 0`, `boxSizing: 'border-box'`），绝不被 `P.Modal` 裁切。
 */
export function CreateWorktreeDialog(props: {
  state: CreateState | null
  t: Translate
  onClose(): void
  onCreated(worktreePath: string | undefined, workspaceId: string | undefined): void
  /** **D10**：`ok:true` 但注册工作区失败时的可见提示（`null` 表示清除）。 */
  onWarning(message: string | null): void
  onError(message: string): void
  onBusy(text: string | null): void
  post(route: string, body: Record<string, unknown>): Promise<Any>
  pickDirectory?: () => Promise<string | null>
  remoteRoutes?: { branches: string; create: string }
}): ReactNode {
  const state = props.state
  const stateKey = state === null ? '' : `${state.repoPath}\u0000${state.label}`
  const [branches, setBranches] = useState<WorktreeFormBranch[]>([])
  const [loadingBranches, setLoadingBranches] = useState(false)
  const [form, setForm] = useState<WorktreeFormState>(() =>
    createInitialWorktreeForm(state?.repoPath ?? '', []),
  )
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const newBranchInputRef = useRef<HTMLInputElement | null>(null)
  const postRef = useRef(props.post)
  postRef.current = props.post

  useEffect(() => {
    if (state === null) return
    const seed =
      state.initialBranches !== undefined && state.initialBranches.length > 0
        ? state.initialBranches
        : seedBranchesFromCandidates(state.repoPath, state.baseCandidates)
    setBranches(seed)
    setForm(createInitialWorktreeForm(state.repoPath, seed))
    setBusy(false)
    setSubmitError(null)
    setLoadingBranches(true)

    let cancelled = false
    void (async () => {
      try {
        const res = await postRef.current(props.remoteRoutes?.branches ?? ROUTE_WORKTREE_BRANCHES, { repoPath: state.repoPath })
        if (cancelled) return
        if (props.remoteRoutes && res?.ok !== true) throw new Error(res?.error ?? res?.message ?? props.t('error.load'))
        const fetched = res?.ok === true ? parseBranchesResponse(res.branches) : []
        if (fetched.length > 0) {
          setBranches(fetched)
          setForm((prev) => {
            const hasCurrent = fetched.some((b) => b.name === prev.fromBranch)
            const nextFrom = hasCurrent
              ? prev.fromBranch
              : (fetched.find((b) => b.isCurrent)?.name ?? fetched[0]?.name ?? prev.fromBranch)
            const next: WorktreeFormState = { ...prev, fromBranch: nextFrom }
            if (!prev.projectNameTouched) {
              next.projectName = defaultProjectNameFor(state.repoPath, next, fetched)
            }
            return next
          })
        }
      } catch (error) {
        if (!cancelled && props.remoteRoutes) props.onError(error instanceof Error ? error.message : props.t('error.load'))
      } finally {
        if (!cancelled) setLoadingBranches(false)
      }
    })()

    return () => {
      cancelled = true
    }
    // stateKey 是 state 的身份；用它做依赖避免每次渲染都重置表单。
  }, [stateKey])

  if (state === null) return null

  const t = props.t
  const repoPath = state.repoPath
  const evaluation = evaluateWorktreeForm(form, repoPath, branches)
  const hintText = formatWorktreeHint(evaluation.hint, t)
  const canSubmit = !busy && evaluation.canSubmit && evaluation.payload !== null

  const localBranches = branches.filter((b) => b.kind === 'local')
  const remoteBranches = branches.filter((b) => b.kind === 'remote')

  const updateForm = (patch: Partial<WorktreeFormState>): void => {
    setSubmitError(null)
    setForm((prev) => applyWorktreeFormChange(prev, patch, repoPath, branches))
  }

  const handleSubmit = (): void => {
    const payload = evaluation.payload
    if (busy || !evaluation.canSubmit || payload === null) return
    setBusy(true)
    setSubmitError(null)
    props.onBusy(t('worktree.creating'))
    void (async () => {
      try {
        const body = await props.post(props.remoteRoutes?.create ?? ROUTE_WORKTREE_CREATE, { ...payload })
        if (body?.ok !== true) {
          throw new Error(typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : t('error.load'))
        }
        props.onClose()
        if (typeof body.workspaceWarning === 'string' && body.workspaceWarning !== '') {
          props.onWarning(t('worktree.workspaceWarning', { message: body.workspaceWarning }))
        } else {
          props.onWarning(null)
        }
        props.onCreated(
          typeof body.worktreePath === 'string' ? body.worktreePath : undefined,
          typeof body.workspaceId === 'string' ? body.workspaceId : undefined,
        )
      } catch (error: unknown) {
        setSubmitError(error instanceof Error ? error.message : t('error.load'))
      } finally {
        setBusy(false)
        props.onBusy(null)
      }
    })()
  }

  const handlePickLocation = (): void => {
    if (busy || typeof props.pickDirectory !== 'function') return
    void (async () => {
      try {
        const picked = await props.pickDirectory!()
        if (typeof picked === 'string' && picked.trim() !== '') {
          updateForm({ location: picked.trim() })
        }
      } catch {
        // 原生目录选择器不可用时静默忽略，用户仍可手动输入路径
      }
    })()
  }

  const onInputKeyDown = (event: Any): void => {
    if (event?.key === 'Enter' && canSubmit) {
      event.preventDefault?.()
      handleSubmit()
    }
  }

  const labelCellStyle: CSSProperties = {
    fontSize: 12.5,
    color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary))',
    whiteSpace: 'nowrap',
    userSelect: 'none',
  }

  const optionLabel = (b: WorktreeFormBranch): string =>
    b.checkedOutWorktreeName !== undefined ? `${b.name} (${b.checkedOutWorktreeName})` : b.name

  return jsx(P.Modal, {
    open: true,
    onClose: props.onClose,
    title: t('worktree.createTitle', { name: state.label }),
    closeLabel: t('worktree.cancel'),
    className: 'wtg-worktree-modal',
    contentClassName: 'wtg-worktree-modal-content',
    children: jsxs('div', {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
      },
      children: [
        jsx('style', {
          key: 'modal-width-style',
          children:
            '.wtg-worktree-modal{width:min(740px,calc(100vw - 48px)) !important;max-width:calc(100vw - 48px) !important;box-sizing:border-box !important;}' +
            '.wtg-worktree-modal-content{width:100% !important;max-width:100% !important;box-sizing:border-box !important;}',
        }),
        jsxs('div', {
          key: 'grid',
          style: {
            display: 'grid',
            gridTemplateColumns: '96px minmax(0, 1fr)',
            columnGap: 12,
            rowGap: 12,
            alignItems: 'center',
            width: '100%',
            minWidth: 0,
          },
          children: [
            // Row 1: From branch
            jsx('label', {
              key: 'from-label',
              htmlFor: 'wtg-from-branch',
              style: labelCellStyle,
              children: `${t('worktree.fromBranch')}:`,
            }),
            jsx('select', {
              key: 'from-select',
              id: 'wtg-from-branch',
              value: form.fromBranch,
              disabled: busy || (branches.length === 0 && loadingBranches),
              'aria-label': t('worktree.fromBranch'),
              onChange: (event: Any) => { updateForm({ fromBranch: String(event?.target?.value ?? '') }) },
              style: { ...fieldStyle(), padding: '0 8px' },
              children:
                branches.length === 0
                  ? [
                      jsx('option', {
                        key: 'loading',
                        value: '',
                        children: loadingBranches ? t('worktree.loadingBranches') : '—',
                      }),
                    ]
                  : [
                      ...(localBranches.length > 0
                        ? [
                            jsx('optgroup', {
                              key: 'local-group',
                              label: t('worktree.localBranches'),
                              children: localBranches.map((b) =>
                                jsx('option', { key: `local:${b.name}`, value: b.name, children: optionLabel(b) }),
                              ),
                            }),
                          ]
                        : []),
                      ...(remoteBranches.length > 0
                        ? [
                            jsx('optgroup', {
                              key: 'remote-group',
                              label: t('worktree.remoteBranches'),
                              children: remoteBranches.map((b) =>
                                jsx('option', { key: `remote:${b.name}`, value: b.name, children: b.name }),
                              ),
                            }),
                          ]
                        : []),
                    ],
            }),

            // Row 2: [ ] New branch + input
            jsxs('label', {
              key: 'new-branch-check',
              htmlFor: 'wtg-new-branch-check',
              style: {
                ...labelCellStyle,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
              },
              children: [
                jsx('input', {
                  key: 'checkbox',
                  id: 'wtg-new-branch-check',
                  type: 'checkbox',
                  checked: form.newBranchChecked,
                  disabled: busy,
                  onChange: (event: Any) => {
                    const checked = Boolean(event?.target?.checked)
                    updateForm({ newBranchChecked: checked })
                    if (checked) {
                      setTimeout(() => { newBranchInputRef.current?.focus() }, 0)
                    }
                  },
                  style: {
                    accentColor: 'var(--dsw-alias-brand-primary)',
                    width: 14,
                    height: 14,
                    margin: 0,
                    cursor: 'pointer',
                    flex: 'none',
                  },
                }),
                `${t('worktree.newBranch')}:`,
              ],
            }),
            jsx('input', {
              key: 'new-branch-input',
              ref: newBranchInputRef,
              value: form.newBranch,
              disabled: busy,
              'aria-label': t('worktree.newBranch'),
              placeholder: t('worktree.newBranchPlaceholder'),
              onChange: (event: Any) => { updateForm({ newBranch: String(event?.target?.value ?? '') }) },
              onKeyDown: onInputKeyDown,
              style: fieldStyle(),
            }),

            // Row 3: Project name
            jsx('label', {
              key: 'project-name-label',
              htmlFor: 'wtg-project-name',
              style: labelCellStyle,
              children: `${t('worktree.projectName')}:`,
            }),
            jsx('input', {
              key: 'project-name-input',
              id: 'wtg-project-name',
              value: form.projectName,
              disabled: busy,
              'aria-label': t('worktree.projectName'),
              onChange: (event: Any) => { updateForm({ projectName: String(event?.target?.value ?? '') }) },
              onKeyDown: onInputKeyDown,
              style: fieldStyle(),
            }),

            // Row 4: Location + folder picker button
            jsx('label', {
              key: 'location-label',
              htmlFor: 'wtg-location',
              style: labelCellStyle,
              children: `${t('worktree.location')}:`,
            }),
            jsxs('div', {
              key: 'location-input-wrap',
              style: { display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0 },
              children: [
                jsx('input', {
                  key: 'location-input',
                  id: 'wtg-location',
                  value: form.location,
                  disabled: busy,
                  'aria-label': t('worktree.location'),
                  onChange: (event: Any) => { updateForm({ location: String(event?.target?.value ?? '') }) },
                  onKeyDown: onInputKeyDown,
                  style: { ...fieldStyle(), flex: 1, minWidth: 0 },
                }),
                typeof props.pickDirectory === 'function'
                  ? jsx('button', {
                      key: 'pick-location',
                      type: 'button',
                      disabled: busy,
                      title: t('worktree.chooseLocation'),
                      'aria-label': t('worktree.chooseLocation'),
                      onClick: handlePickLocation,
                      style: {
                        flex: 'none',
                        width: 34,
                        height: 34,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxSizing: 'border-box',
                        border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
                        borderRadius: 10,
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary))',
                        cursor: busy ? 'not-allowed' : 'pointer',
                      },
                      children: icon('folderOpen', { size: 15 }),
                    })
                  : null,
              ].filter(present),
            }),
          ],
        }),

        // Preview path ("The worktree will be created in:")
        jsxs('div', {
          key: 'preview',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            padding: '8px 10px',
            borderRadius: 8,
            background: 'var(--dsw-alias-bg-multi-select, rgba(127,127,127,0.08))',
            minWidth: 0,
            boxSizing: 'border-box',
          },
          children: [
            jsx('span', { key: 'preview-label', style: dimText(11.5), children: t('worktree.willCreateIn') }),
            jsx('code', {
              key: 'preview-path',
              style: {
                fontSize: 12,
                color: 'var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary))',
                wordBreak: 'break-all',
                lineHeight: 1.4,
              },
              children: evaluation.targetPath || '—',
            }),
          ],
        }),

        // Inline hint (e.g. branch already checked out)
        hintText !== null
          ? jsx('div', {
              key: 'hint',
              style: {
                fontSize: 12,
                color: 'var(--dsw-alias-state-warn-primary, #d19a2f)',
                lineHeight: 1.4,
                wordBreak: 'break-word',
              },
              children: hintText,
            })
          : null,

        // Submit error
        submitError !== null
          ? jsx('div', {
              key: 'error',
              style: {
                fontSize: 12,
                color: 'var(--dsw-alias-state-error-primary, #d9534f)',
                lineHeight: 1.4,
                wordBreak: 'break-word',
              },
              children: submitError,
            })
          : null,

        jsx(DialogActions, {
          key: 'actions',
          t,
          busy,
          confirmText: busy ? t('worktree.creating') : t('worktree.createAction'),
          disabled: !canSubmit,
          onCancel: props.onClose,
          onConfirm: handleSubmit,
        }),
      ].filter(present),
    }),
  })
}

/**
 * 移除 worktree 弹窗（D8）。
 *
 * 两段式：先普通确认（文案已含"分支会保留"）；`worktree-remove` 返回
 * `{ ok:false, needsForce:true }` 时切到第二段，明示"有未提交改动，强制删除将丢失
 * 改动"，用户显式确认后带 `force:true` 重试（PRD R5）。
 */
export function RemoveWorktreeDialog(props: {
  target: { path: string; label: string } | null
  t: Translate
  onClose(): void
  onRemoved(): void
  remoteRoute?: string
  onError(message: string): void
  onBusy(text: string | null): void
  post(route: string, body: Record<string, unknown>): Promise<Any>
}): ReactNode {
  const [needsForce, setNeedsForce] = useState(false)
  const [busy, setBusy] = useState(false)
  const target = props.target
  const targetPath = target?.path ?? ''

  useEffect(() => {
    setNeedsForce(false)
    setBusy(false)
  }, [targetPath])

  if (target === null) return null

  const t = props.t
  const run = (force: boolean): void => {
    setBusy(true)
    props.onBusy(t('worktree.removing'))
    void (async () => {
      try {
        const body = await props.post(props.remoteRoute ?? ROUTE_WORKTREE_REMOVE, {
          path: target.path,
          ...(force ? { force: true } : {}),
        })
        if (body?.ok === true) {
          props.onClose()
          props.onRemoved()
          return
        }
        if (body?.needsForce === true) {
          setNeedsForce(true)
          return
        }
        throw new Error(typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : t('error.load'))
      } catch (error: unknown) {
        props.onError(error instanceof Error ? error.message : t('error.load'))
      } finally {
        setBusy(false)
        props.onBusy(null)
      }
    })()
  }

  return jsx(P.Modal, {
    open: true,
    onClose: props.onClose,
    title: t('worktree.remove'),
    closeLabel: t('dialog.cancel'),
    children: jsxs('div', {
      style: { display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box' },
      children: [
        jsx('div', {
          key: 'confirm',
          style: { fontSize: 13 },
          children: t('worktree.removeConfirm', { name: target.label }),
        }),
        jsx('div', { key: 'path', style: { ...dimText(12), wordBreak: 'break-all' }, children: target.path }),
        jsx('div', { key: 'keep', style: dimText(12), children: t('worktree.removeKeepBranch') }),
        needsForce
          ? jsxs('div', {
              key: 'force',
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--dsw-alias-state-warn-primary, #d19a2f)',
              },
              children: [
                jsx('span', {
                  key: 'dirty',
                  style: { fontSize: 12.5, color: 'var(--dsw-alias-state-warn-primary, #d19a2f)' },
                  children: t('worktree.dirty'),
                }),
                jsx('span', { key: 'loss', style: dimText(12), children: t('worktree.forceRemove') }),
              ],
            })
          : null,
        jsx(DialogActions, {
          key: 'actions',
          t,
          busy,
          confirmText: needsForce ? t('worktree.forceRemove') : t('dialog.confirm'),
          onCancel: props.onClose,
          onConfirm: () => { run(needsForce) },
        }),
      ].filter(present),
    }),
  })
}

export function ConfirmActionDialog(props: {
  t: Translate
  title: string
  message: string
  confirmText: string
  onClose(): void
  onConfirm(): void
}): ReactNode {
  return jsx(P.Modal, {
    open: true,
    onClose: props.onClose,
    title: props.title,
    closeLabel: props.t('dialog.cancel'),
    children: jsxs('div', {
      style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 },
      children: [
        jsx('div', { key: 'message', children: props.message }),
        jsx(DialogActions, { key: 'actions', t: props.t, busy: false, confirmText: props.confirmText, onCancel: props.onClose, onConfirm: props.onConfirm }),
      ],
    }),
  })
}
