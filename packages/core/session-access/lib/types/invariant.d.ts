/** Package-owned invariant companion for the Session-access definition. */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "session-access-invariant";
export declare const inject: string[];
/** Register this package's invariant companion. */
export declare const apply: (ctx: Context) => Promise<() => void>;
//# sourceMappingURL=invariant.d.ts.map