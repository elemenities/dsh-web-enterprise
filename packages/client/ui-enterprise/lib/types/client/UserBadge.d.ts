/** Sidebar identity summary. */
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { type IdentityState } from './identity.ts';
/** Props assembled by the sidebar slot renderer. */
export interface UserBadgeInjected {
    hooks: {
        identity: HostObservable<IdentityState>;
    };
    loadIdentity: () => Promise<void>;
}
/** Props assembled by the sidebar slot renderer. */
export type UserBadgeProps = PropsRuntime<'sidebar.footer.action'> & InjectFace<UserBadgeInjected>;
/** Signed-in identity summary; account controls live in Settings. */
export declare function UserBadge({ wide, useIdentity, loadIdentity }: UserBadgeProps): React.ReactNode;
//# sourceMappingURL=UserBadge.d.ts.map