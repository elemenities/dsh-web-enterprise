/** Package-owned invariant companion for the Session-access definition. */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@duiba/dsh-session-access'
export const name = 'session-access-invariant'
export const inject = ['invariants']
/** No runtime invariant: the selected provider owns the authoritative records. */
const install: InvariantInstaller = () => {}
/** Register this package's invariant companion. */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
