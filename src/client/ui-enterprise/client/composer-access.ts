// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Fail-closed Enterprise write-access projection into the standard composer block registry. */

import type { ClientContext, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
import type { IConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'

type ComposerBlock = ReturnType<IConversation['blocks']['storeFor']> extends {
  getSnapshot(): infer Block
} ? Block : never

const CHECKING_REASON = '正在确认发送权限…'
const READ_ONLY_REASON = '此会话为只读，只有创建者可以继续发送消息'
const UNAVAILABLE_REASON = '非对话创建者，无法进行对话'

/**
 * One dominant block that preserves the latest block published underneath it.
 * This lets Enterprise access compose with model availability without changing
 * the single-value registry owned by the standard conversation package.
 */
class ComposerBlockOverlay {
  private readonly store
  private underlying: ComposerBlock
  private overlay: Exclude<ComposerBlock, undefined>
  private readonly unsubscribe: () => void
  private writing = false

  constructor(
    private readonly blocks: IConversation['blocks'],
    private readonly sessionId: SessionId,
    reason: string,
  ) {
    this.store = blocks.storeFor(sessionId)
    this.underlying = this.store.getSnapshot()
    this.overlay = { reason }
    this.unsubscribe = this.store.subscribe(() => {
      if (this.writing) return
      const current = this.store.getSnapshot()
      if (current === this.overlay) return
      this.underlying = current
      this.write(this.overlay)
    })
    this.write(this.overlay)
  }

  /** Replace the visible reason without disturbing the preserved lower block. */
  setReason(reason: string): void {
    const next = { reason }
    this.overlay = next
    this.write(next)
  }

  /** Remove this overlay and restore the latest lower block. */
  dispose(): void {
    this.unsubscribe()
    if (this.store.getSnapshot() === this.overlay) this.write(this.underlying)
  }

  private write(block: ComposerBlock): void {
    this.writing = true
    try {
      this.blocks.set(this.sessionId, block)
    } finally {
      this.writing = false
    }
  }
}

/**
 * Disable the selected Session's composer until the Host confirms write access.
 * Selection changes invalidate older responses; transport failures remain
 * blocked until refresh, while the Host authorization policy remains final.
 * @param ctx - Enterprise client context.
 * @returns disposer removing subscriptions and the active Enterprise block.
 */
export function installComposerAccessGuard(ctx: ClientContext): () => void {
  let observed: SessionId | undefined
  let generation = 0
  let overlay: ComposerBlockOverlay | undefined
  let disposed = false

  const release = (): void => {
    overlay?.dispose()
    overlay = undefined
  }
  const sync = (): void => {
    const sessionId = ctx.sessions.list.getSnapshot().current
    if (sessionId === observed) return
    observed = sessionId
    generation += 1
    const currentGeneration = generation
    release()
    if (sessionId === undefined) return

    overlay = new ComposerBlockOverlay(ctx.conversation.blocks, sessionId, CHECKING_REASON)
    void ctx.remote.sessionAccessRemote.sessionAccess(sessionId).then(
      (result) => {
        if (disposed || generation !== currentGeneration || observed !== sessionId) return
        if (!result.ok) {
          overlay?.setReason(UNAVAILABLE_REASON)
          return
        }
        if (result.value.writable) release()
        else overlay?.setReason(READ_ONLY_REASON)
      },
      () => {
        if (disposed || generation !== currentGeneration || observed !== sessionId) return
        overlay?.setReason(UNAVAILABLE_REASON)
      },
    )
  }

  const unsubscribe = ctx.sessions.list.subscribe(sync)
  sync()
  return () => {
    disposed = true
    generation += 1
    unsubscribe()
    release()
  }
}
