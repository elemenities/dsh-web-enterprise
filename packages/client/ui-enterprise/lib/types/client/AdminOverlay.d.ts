/** Enterprise administration workspace for users, roles, and groups. */
import { type ReactNode } from 'react';
import type { EnterpriseApi } from './api.ts';
/** Administration Settings page. Every mutation is re-authorized by the Host. */
export declare function AdminSettings({ api, selfUsername }: {
    api: EnterpriseApi;
    selfUsername: string;
}): ReactNode;
//# sourceMappingURL=AdminOverlay.d.ts.map