/** Browser assembly of the Remote namespaces supplied by the Enterprise providers. */
import authRemote from '@duiba/dsh-host-auth-local/remote';
import sessionAccessRemote from '@duiba/dsh-host-session-access-enterprise/remote';
/** Required service: the Client Remote contribution mount. */
export const inject = ['remote'];
/**
 * Mount the Remote namespaces selected by the Enterprise bundle.
 * @param ctx - Client Cordis root carrying the Remote service.
 * @returns disposer after both generated contributions are mounted.
 */
export async function apply(ctx) {
    const disposers = [];
    try {
        disposers.push(await ctx.remote.$mount(authRemote));
        disposers.push(await ctx.remote.$mount(sessionAccessRemote));
    }
    catch (error) {
        for (const dispose of disposers.reverse())
            await dispose();
        throw error;
    }
    return async () => {
        for (const dispose of disposers.reverse())
            await dispose();
    };
}
//# sourceMappingURL=index.js.map