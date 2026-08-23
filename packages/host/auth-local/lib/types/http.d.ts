/**
 * The auth HTTP surface: the self-serve `/api/auth/*` endpoints and the
 * `/login` page. The transport admission fence itself (unauthenticated `/api`
 * requests answered 401, upgrade sockets without a principal rejected,
 * request-scoped principals around RPC dispatch) lives in the enterprise
 * connection carrier; this package owns only its own routes, so the
 * composition — not this package — orders startup.
 * @module @duiba/dsh-host-auth-local/src/http
 */
import type { Context } from '@deepseek-ai/cordis';
import type { LocalAuthService } from './service.ts';
/**
 * Mount the whole HTTP surface. Registers the `/api/auth` prefix route and
 * the `/login` page route; every registration is an effect under the calling
 * fiber.
 * @param ctx - context carrying `webServer` and the `auth` service.
 * @param service - the local auth service instance.
 * @returns the disposer removing every registration.
 */
export declare function mountAuthHttp(ctx: Context, service: LocalAuthService): () => void;
//# sourceMappingURL=http.d.ts.map