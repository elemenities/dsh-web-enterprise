/** `ctx.authDirectory` Provider backed by the local account domain. */
import { Service, type Context } from '@deepseek-ai/cordis';
import { AuthDirectoryService } from '@duiba/dsh-auth';
import type { AuthDirectoryGroup, AuthDirectoryUser, UserId } from '@duiba/dsh-auth';
/** Local account projection for access-policy Consumers. */
export declare class LocalAuthDirectoryProvider extends AuthDirectoryService {
    static inject: string[];
    private readonly auth;
    constructor(ctx: Context);
    /** Wait for bootstrap seeding before publishing directory reads. */
    protected [Service.init](): Promise<void>;
    /** @inheritdoc */
    listUsers(): readonly AuthDirectoryUser[];
    /** @inheritdoc */
    listGroupsOf(userId: UserId): readonly AuthDirectoryGroup[];
    /** @inheritdoc */
    listAllGroups(): readonly AuthDirectoryGroup[];
}
//# sourceMappingURL=directory.d.ts.map