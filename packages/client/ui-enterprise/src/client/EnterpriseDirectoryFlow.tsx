/** Enterprise group selection wrapped around the composed directory picker. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconFolderClose16, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import css from './EnterpriseDirectoryFlow.module.css'

/** One group that accepts new Workspaces for the acting principal. */
export interface WorkspaceCreationScope {
  readonly scopeId: string
  readonly label: string
}

/** Enterprise services composed around the standard directory-flow owner. */
export interface EnterpriseDirectoryFlowInjected {
  readonly scopes: readonly WorkspaceCreationScope[]
  readonly beginWorkspaceCreation: (scopeId: string) => Promise<void>
  readonly cancelWorkspaceCreation: () => Promise<void>
  readonly renderDelegate: (owner: DirectoryFlowOwnerProps) => ReactNode | undefined
}

type FlowStatus = 'selecting' | 'starting' | 'picking'

/**
 * Require an explicit writable group before delegating directory selection to
 * the lower-priority native or browse occupant.
 * @param props - standard owner conversation plus Enterprise creation services.
 * @returns the group dialog or the delegated directory picker.
 */
export function EnterpriseDirectoryFlow(
  props: DirectoryFlowOwnerProps & EnterpriseDirectoryFlowInjected,
): ReactNode {
  const {
    open, busy, scopes, beginWorkspaceCreation, cancelWorkspaceCreation, renderDelegate,
  } = props
  const [status, setStatus] = useState<FlowStatus>('selecting')
  const [selectedScopeId, setSelectedScopeId] = useState(scopes[0]?.scopeId ?? '')
  const [failure, setFailure] = useState<string | null>(null)
  const run = useRef(0)
  const reservation = useRef(false)
  const openRef = useRef(open)
  openRef.current = open

  const cancelReservation = useCallback((): void => {
    if (!reservation.current) return
    reservation.current = false
    void cancelWorkspaceCreation()
  }, [cancelWorkspaceCreation])

  const reset = useCallback((): void => {
    run.current += 1
    cancelReservation()
    setStatus('selecting')
    setFailure(null)
  }, [cancelReservation])

  useEffect(() => {
    if (!open) reset()
  }, [open, reset])

  useEffect(() => () => {
    run.current += 1
    cancelReservation()
  }, [cancelReservation])

  const start = useCallback(async (scopeId: string): Promise<void> => {
    const currentRun = ++run.current
    setFailure(null)
    setStatus('starting')
    try {
      await beginWorkspaceCreation(scopeId)
      if (currentRun !== run.current || !openRef.current) {
        await cancelWorkspaceCreation()
        return
      }
      reservation.current = true
      setStatus('picking')
    } catch (error) {
      if (currentRun !== run.current) return
      const message = error instanceof Error ? error.message : String(error)
      setFailure(message)
      setStatus('selecting')
    }
  }, [beginWorkspaceCreation, cancelWorkspaceCreation])

  useEffect(() => {
    const [onlyScope] = scopes
    if (open && onlyScope !== undefined && scopes.length === 1 && status === 'selecting') {
      void start(onlyScope.scopeId)
    }
  }, [open, scopes, start, status])

  const cancel = useCallback((): void => {
    reset()
    props.onCancel()
  }, [props.onCancel, reset])
  const reportError = useCallback((message: string): void => {
    reset()
    props.onError(message)
  }, [props.onError, reset])
  const delegated = status === 'picking'
    ? renderDelegate({
      open,
      busy,
      onPicked: props.onPicked,
      onCancel: cancel,
      onError: reportError,
    })
    : undefined

  useEffect(() => {
    if (status === 'picking' && delegated === undefined) {
      reportError('当前部署没有可用的文件夹选择器。')
    }
  }, [delegated, reportError, status])

  if (!open || scopes.length === 1 || status === 'picking') return delegated ?? null

  return (
    <Modal
      open
      onClose={status === 'starting' ? () => {} : cancel}
      closeLabel="关闭"
      title="选择工作区群组"
      description="新工作区将永久属于所选群组。"
      footer={(
        <>
          <Button variant="outline" disabled={status === 'starting'} onClick={cancel}>取消</Button>
          <Button
            variant="primary"
            icon={<IconFolderClose16 size={16} />}
            disabled={selectedScopeId === '' || status === 'starting'}
            onClick={() => { void start(selectedScopeId) }}
          >
            {status === 'starting' ? '正在准备…' : '选择文件夹'}
          </Button>
        </>
      )}
    >
      <label className={css.field}>
        <span>目标群组</span>
        <select
          value={selectedScopeId}
          disabled={status === 'starting'}
          onChange={(event) => { setSelectedScopeId(event.target.value) }}
        >
          {scopes.map(scope => <option key={scope.scopeId} value={scope.scopeId}>{scope.label}</option>)}
        </select>
      </label>
      {failure !== null && <div className={css.error} role="alert">{failure}</div>}
    </Modal>
  )
}
