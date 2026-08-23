/**
 * Plugin configuration. Security invariants (scrypt cost, lock thresholds,
 * cookie attributes) are fixed in code; only deployment-varying lifetimes
 * and the bootstrap secret are configurable.
 * @module @duiba/dsh-host-auth-local/src/config
 */
import z from '@deepseek-ai/schemastery';
/** Minimum password length enforced for bootstrap and account mutations. */
export declare const MIN_PASSWORD_LENGTH = 8;
/** Configurable fields of the local auth provider. */
export interface Config {
    /** Idle lifetime of one login session, in seconds. */
    sessionIdleSeconds: number;
    /** Absolute lifetime of one login session, in seconds. */
    sessionAbsoluteSeconds: number;
    /** Bootstrap password on a fresh domain; at least eight characters, or omitted to generate one. */
    bootstrapAdminPassword?: string;
}
/** Seven idle days, thirty absolute days. */
export declare const Config: z<Config>;
//# sourceMappingURL=config.d.ts.map