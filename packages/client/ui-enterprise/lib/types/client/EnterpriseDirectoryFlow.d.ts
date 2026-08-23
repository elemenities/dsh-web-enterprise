/** Enterprise group selection wrapped around the composed directory picker. */
import type { ReactNode } from 'react';
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client';
/** One group that accepts new Workspaces for the acting principal. */
export interface WorkspaceCreationScope {
    readonly scopeId: string;
    readonly label: string;
}
/** Enterprise services composed around the standard directory-flow owner. */
export interface EnterpriseDirectoryFlowInjected {
    readonly scopes: readonly WorkspaceCreationScope[];
    readonly beginWorkspaceCreation: (scopeId: string) => Promise<void>;
    readonly cancelWorkspaceCreation: () => Promise<void>;
    readonly renderDelegate: (owner: DirectoryFlowOwnerProps) => ReactNode | undefined;
}
/**
 * Require an explicit writable group before delegating directory selection to
 * the lower-priority native or browse occupant.
 * @param props - standard owner conversation plus Enterprise creation services.
 * @returns the group dialog or the delegated directory picker.
 */
export declare function EnterpriseDirectoryFlow(props: DirectoryFlowOwnerProps & EnterpriseDirectoryFlowInjected): ReactNode;
//# sourceMappingURL=EnterpriseDirectoryFlow.d.ts.map