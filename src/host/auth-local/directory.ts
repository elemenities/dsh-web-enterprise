// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** `ctx.authDirectory` Provider backed by the local account domain. */

import { Service, type Context } from '@deepseek-ai/cordis'
import { AuthDirectoryService } from '@duiba/dsh-auth'
import type { AuthDirectoryGroup, AuthDirectoryUser, UserId } from '@duiba/dsh-auth'
import { LocalAuthService } from './service.ts'

/** Local account projection for access-policy Consumers. */
export class LocalAuthDirectoryProvider extends AuthDirectoryService {
  static inject = ['auth']

  private readonly auth: LocalAuthService

  constructor(ctx: Context) {
    super(ctx)
    const auth = ctx.get('auth')
    if (!(auth instanceof LocalAuthService)) {
      throw new Error('host-auth-local: authDirectory requires the local auth Provider')
    }
    this.auth = auth
  }

  /** Wait for bootstrap seeding before publishing directory reads. */
  protected async [Service.init](): Promise<void> {
    await this.auth.whenReady()
  }

  /** @inheritdoc */
  override listUsers(): readonly AuthDirectoryUser[] {
    return this.auth.listUsers().map(({ userId, displayName }) => ({ userId, displayName }))
  }

  /** @inheritdoc */
  override listGroupsOf(userId: UserId): readonly AuthDirectoryGroup[] {
    return this.auth.listGroupsOf(userId)
  }

  /** @inheritdoc */
  override listAllGroups(): readonly AuthDirectoryGroup[] {
    return this.auth.listAllGroups()
  }
}
