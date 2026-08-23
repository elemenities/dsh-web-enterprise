/** Fail-closed Enterprise write-access projection into the standard composer block registry. */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client';
/**
 * Disable the selected Session's composer until the Host confirms write access.
 * Selection changes invalidate older responses; transport failures remain
 * blocked until refresh, while the Host authorization policy remains final.
 * @param ctx - Enterprise client context.
 * @returns disposer removing subscriptions and the active Enterprise block.
 */
export declare function installComposerAccessGuard(ctx: ClientContext): () => void;
//# sourceMappingURL=composer-access.d.ts.map