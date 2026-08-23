/** Host-side WebSocket carrier for the two server-to-browser event streams. */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Principal } from '@duiba/dsh-auth/types';
import type { ApiProxy, HostFrame, MuxFrame, RpcRequest } from '@deepseek-ai/dsh-host-apiproxy/api';
type Frame = MuxFrame | HostFrame;
/** enterprise: Per-connection admission control for the two downlinks. */
export interface DownlinkAdmission {
    /**
     * Resolve one upgrade request's principal.
     * @param req - HTTP upgrade request.
     * @returns the authenticated principal, or `undefined` to reject the upgrade.
     */
    authenticate(req: IncomingMessage): Promise<Principal | undefined>;
    /**
     * Project one frame for an authenticated connection.
     * @param principal - principal captured at upgrade time.
     * @param frame - candidate server-to-browser frame.
     * @returns the caller-visible frame, or `undefined` to suppress it.
     */
    project(principal: Principal, frame: RpcRequest<Frame>): RpcRequest<Frame> | undefined;
}
/**
 * Owns WebSocket negotiation and frame pumping for the connection plugin's
 * two downlinks. Client messages are a protocol violation: upstream traffic
 * remains on HTTP. enterprise: with an admission policy mounted, upgrades
 * without a resolvable principal are rejected and each connection only
 * receives frames its principal is entitled to, evaluated against the
 * principal captured at upgrade time.
 */
export declare class WebSocketDownlinks {
    private readonly api;
    private readonly admission?;
    private readonly server;
    private readonly pumps;
    /**
     * @param api - host API supplying the typed event streams.
     * @param admission - enterprise per-connection admission policy; omitted,
     * the downlinks behave exactly like the upstream carrier.
     */
    constructor(api: ApiProxy, admission?: DownlinkAdmission | undefined);
    /**
     * Upgrade one socket and pump the mux stream until either side closes.
     * @param req - HTTP upgrade request.
     * @param socket - Raw socket transferred by the HTTP server.
     * @param head - Bytes already read after the upgrade headers.
     */
    handleMux(req: IncomingMessage, socket: Duplex, head: Buffer): void;
    /**
     * Upgrade one socket and pump the host stream until either side closes.
     * @param req - HTTP upgrade request.
     * @param socket - Raw socket transferred by the HTTP server.
     * @param head - Bytes already read after the upgrade headers.
     */
    handleHost(req: IncomingMessage, socket: Duplex, head: Buffer): void;
    /**
     * Terminate owned sockets and await the no-server acceptor plus frame pumps.
     * @returns A promise resolving after every socket and source iterator stops.
     */
    close(): Promise<void>;
    private upgrade;
    private acceptUpgrade;
    private pump;
}
/**
 * Reject an untrusted upgrade before protocol negotiation.
 * @param socket - Raw HTTP socket that remains owned by the caller.
 */
export declare function rejectWebSocketUpgrade(socket: Duplex): void;
export {};
//# sourceMappingURL=websocket-downlink.d.ts.map