/** Enterprise account, sharing, and administration controls inside Settings. */
import { type ReactNode } from 'react';
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { EnterpriseApi } from './api.ts';
import { type IdentityState } from './identity.ts';
/** Services injected by the enterprise browser plugin. */
export interface EnterpriseSettingsInjected {
    hooks: {
        identity: HostObservable<IdentityState>;
    };
    api: EnterpriseApi;
    loadIdentity: () => Promise<void>;
    signOut: () => Promise<void>;
    redirectToLogin: () => void;
    openSession: (sessionId: string) => void;
}
/** Settings owner props plus the enterprise services. */
export type EnterpriseSettingsSectionProps = PropsRuntime<'settings.section'> & InjectFace<EnterpriseSettingsInjected>;
/** One Settings page that owns every enterprise control. */
export declare function EnterpriseSettingsSection({ api, close, loadIdentity, openSession, redirectToLogin, signOut, useIdentity, }: EnterpriseSettingsSectionProps): ReactNode;
//# sourceMappingURL=EnterpriseSettingsSection.d.ts.map