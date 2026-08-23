/** Account-security controls for every authenticated user. */
import { type ReactNode } from 'react';
import type { EnterpriseApi } from './api.ts';
/** Manage the acting user's password and current login session; password changes revoke every session. */
export declare function AccountSettings({ api, signOut, redirectToLogin }: {
    api: Pick<EnterpriseApi, 'changeOwnPassword'>;
    signOut: () => Promise<void>;
    redirectToLogin: () => void;
}): ReactNode;
//# sourceMappingURL=AccountOverlay.d.ts.map