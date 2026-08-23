/** Host-side WebSocket carrier for the two server-to-browser event streams. */
import { randomUUID } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { RpcId } from '@deepseek-ai/dsh-host-apiproxy/api';
function serverRequest(frame) {
    return {
        type: 'server-request',
        rpcId: frame.rpcId,
        method: frame.payload.type,
        payload: frame.payload,
    };
}
function send(socket, frame) {
    return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
            reject(new Error('websocket downlink closed before frame delivery'));
            return;
        }
        socket.send(JSON.stringify(serverRequest(frame)), (error) => {
            if (error)
                reject(error);
            else
                resolve();
        });
    });
}
function failureFrame(error) {
    return {
        rpcId: RpcId(randomUUID()),
        payload: {
            type: 'stream/error',
            error: { code: 'internal', message: String(error), details: {} },
        },
    };
}
/**
 * Owns WebSocket negotiation and frame pumping for the connection plugin's
 * two downlinks. Client messages are a protocol violation: upstream traffic
 * remains on HTTP. enterprise: with an admission policy mounted, upgrades
 * without a resolvable principal are rejected and each connection only
 * receives frames its principal is entitled to, evaluated against the
 * principal captured at upgrade time.
 */
export class WebSocketDownlinks {
    api;
    admission;
    server = new WebSocketServer({ noServer: true });
    pumps = new Set();
    /**
     * @param api - host API supplying the typed event streams.
     * @param admission - enterprise per-connection admission policy; omitted,
     * the downlinks behave exactly like the upstream carrier.
     */
    constructor(api, admission) {
        this.api = api;
        this.admission = admission;
    }
    /**
     * Upgrade one socket and pump the mux stream until either side closes.
     * @param req - HTTP upgrade request.
     * @param socket - Raw socket transferred by the HTTP server.
     * @param head - Bytes already read after the upgrade headers.
     */
    handleMux(req, socket, head) {
        this.upgrade(req, socket, head, signal => this.api.events.mux({
            rpcId: RpcId(randomUUID()),
            payload: {},
        }, signal));
    }
    /**
     * Upgrade one socket and pump the host stream until either side closes.
     * @param req - HTTP upgrade request.
     * @param socket - Raw socket transferred by the HTTP server.
     * @param head - Bytes already read after the upgrade headers.
     */
    handleHost(req, socket, head) {
        this.upgrade(req, socket, head, signal => this.api.events.host({
            rpcId: RpcId(randomUUID()),
            payload: {},
        }, signal));
    }
    /**
     * Terminate owned sockets and await the no-server acceptor plus frame pumps.
     * @returns A promise resolving after every socket and source iterator stops.
     */
    async close() {
        for (const socket of this.server.clients)
            socket.terminate();
        await new Promise((resolve, reject) => {
            this.server.close((error) => {
                if (error === undefined)
                    resolve();
                else
                    reject(error);
            });
        });
        await Promise.all(this.pumps);
    }
    upgrade(req, socket, head, open) {
        // enterprise: The admission gate runs before protocol negotiation; an
        // unresolvable principal never reaches a socket.
        if (this.admission !== undefined) {
            void this.admission.authenticate(req).then((principal) => {
                if (principal === undefined) {
                    rejectWebSocketUpgrade(socket);
                    return;
                }
                this.acceptUpgrade(req, socket, head, open, principal);
            }, () => { rejectWebSocketUpgrade(socket); });
            return;
        }
        this.acceptUpgrade(req, socket, head, open, undefined);
    }
    acceptUpgrade(req, socket, head, open, principal) {
        this.server.handleUpgrade(req, socket, head, (websocket) => {
            const abort = new AbortController();
            websocket.once('close', () => { abort.abort(); });
            websocket.once('error', () => { abort.abort(); });
            websocket.once('message', () => {
                websocket.close(1008, 'downlink only');
            });
            const pump = this.pump(websocket, open(abort.signal), abort, principal);
            this.pumps.add(pump);
            void pump.then(() => { this.pumps.delete(pump); });
        });
    }
    async pump(socket, frames, abort, principal) {
        try {
            for await (const frame of frames) {
                // enterprise: Per-connection frame gate. The principal is captured at
                // upgrade time and does not track later sign-outs for the life of the
                // connection — the same lifetime rule the HTTP carrier's in-flight
                // requests follow.
                const projected = principal !== undefined && this.admission !== undefined
                    ? this.admission.project(principal, frame)
                    : frame;
                if (projected === undefined)
                    continue;
                await send(socket, projected);
            }
        }
        catch (error) {
            if (!abort.signal.aborted) {
                try {
                    await send(socket, failureFrame(error));
                }
                catch {
                    // Socket loss won the race; no downstream remains to receive the failure frame.
                }
            }
        }
        finally {
            abort.abort();
            if (socket.readyState === WebSocket.OPEN)
                socket.close();
        }
    }
}
/**
 * Reject an untrusted upgrade before protocol negotiation.
 * @param socket - Raw HTTP socket that remains owned by the caller.
 */
export function rejectWebSocketUpgrade(socket) {
    socket.end([
        'HTTP/1.1 403 Forbidden',
        'Connection: close',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Length: 9',
        '',
        'forbidden',
    ].join('\r\n'));
}
//# sourceMappingURL=websocket-downlink.js.map