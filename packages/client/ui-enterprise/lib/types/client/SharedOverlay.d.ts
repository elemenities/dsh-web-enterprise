/** Read-only library of group-shared Sessions visible to the current identity. */
import { type ReactNode } from 'react';
import type { EnterpriseApi } from './api.ts';
/** Group-shared Session library. Group assignment is immutable and has no sharing controls. */
export declare function SharedSettings({ api, openSession, onOpenSession }: {
    api: Pick<EnterpriseApi, 'sharedSessions'>;
    openSession: (sessionId: string) => void;
    onOpenSession: () => void;
}): ReactNode;
//# sourceMappingURL=SharedOverlay.d.ts.map