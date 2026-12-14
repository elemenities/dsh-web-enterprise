import { WebSocket, WebSocketServer } from "ws";
import { parseRemoteStreamClientMessage } from "@deepseek-ai/dsh-api-gateway/stream-protocol";
import { createStreamAuthority } from "./stream-authority.js";
import { authorizeOpen, projectItem, StreamDenied } from "./stream-access.js";
import { EventDeliveries } from "./stream-events.js";
import { StreamPublication } from "./stream-publication.js";

const OUTBOX_LIMIT = 1_048_576;
const KNOWN = new Set([
	"workspace/follow",
	"session/control",
	"session/follow",
	"remoteAccess/follow",
	"sessionStatus/follow",
	"userQuestions/attachWait",
	"$events",
	"terminal/attach",
	"job/list",
	"session/observeEvent",
	"session/observeState",
	"session/observeProjections",
]);
const REFUSALS = new Set([
	"gateway/bad-request",
	"gateway/arguments-invalid",
	"remote-access/denied",
	"session/not-found",
	"session/agent-busy",
	"subagent/not-found",
	"subagent/unauthorized",
	"subagent/catalog-diagnostic",
]);

function denial(endpoint) {
	return {
		code: "remote-access/denied",
		message: "Stream access denied.",
		details: { action: KNOWN.has(endpoint) ? endpoint : "stream/open", reason: "no-allow" },
	};
}

async function* emptyUplink() {}

/** The stock gateway still owns the route, descriptors, controllers and event source. */
export function createEnterpriseMux(ctx) {
	const server = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 262144 });
	const connections = new Map();
	const admissions = new WeakMap();
	const tasks = new Set();
	const authority = createStreamAuthority(ctx, (binding, code) => connections.get(binding)?.close(code));
	const events = new EventDeliveries(ctx);
	const publication = new StreamPublication(ctx, connections);
	let closed = false;
	let heartbeat;
	return {
		events,
		admit(socket, token, peer) {
			if (closed || !socket) return false;
			const binding = authority.bind(token, peer);
			if (!binding) return false;
			admissions.set(socket, { binding, peer });
			socket.once("close", binding.release);
			return true;
		},
		upgrade(req, socket, head, peer) {
			const admission = admissions.get(socket);
			admissions.delete(socket);
			if (closed || !peer || admission?.peer !== peer || !admission.binding.read()) return socket.destroy();
			const { binding } = admission;
			socket.off("close", binding.release);
			// noServer without verifyClient completes the upgrade synchronously.
			try {
				server.handleUpgrade(req, socket, head, (ws) => {
					const connection = new MuxConnection(ctx, ws, peer, binding, events, publication, tasks, () =>
						connections.delete(binding),
					);
					connections.set(binding, connection);
					connection.principal();
					heartbeat ??= setInterval(() => {
						for (const client of connections.values()) client.heartbeat();
					}, 2000).unref();
				});
			} finally {
				if (!connections.has(binding)) binding.release();
			}
		},
		async close() {
			closed = true;
			clearInterval(heartbeat);
			for (const connection of connections.values()) connection.close();
			authority.close();
			for (const socket of server.clients) socket.terminate();
			await Promise.all([new Promise((resolve) => server.close(resolve)), ...tasks]);
		},
	};
}

/** One admitted socket, sharing a byte budget but not cancellation across its streams. */
export class MuxConnection {
	streams = new Map();
	queued = 0;
	missed = 0;
	closed = false;
	revoke = () => this.close(1001);

	constructor(ctx, ws, peer, binding, events, publication, tasks, release) {
		Object.assign(this, { ctx, ws, peer, binding, events, publication, tasks, release });
		peer.signal.addEventListener("abort", this.revoke, { once: true });
		ws.once("close", () => this.close());
		ws.once("error", () => this.close());
		ws.on("pong", () => {
			this.missed = 0;
		});
		ws.on("message", (data, binary) => {
			if (this.closed) return;
			this.missed = 0;
			if (binary) return this.close(1008);
			try {
				this.receive(parseRemoteStreamClientMessage(data.toString()));
			} catch {
				this.close(1008);
			}
		});
	}

	principal() {
		if (this.closed) return;
		const principal = !this.peer.signal.aborted && this.binding.read();
		if (principal) return principal;
		this.close(1001);
	}

	heartbeat() {
		if (!this.principal()) return;
		if (this.missed++ >= 2) return this.close();
		this.ws.ping();
	}

	close(code) {
		if (this.closed) return;
		this.closed = true;
		this.peer.signal.removeEventListener("abort", this.revoke);
		this.release();
		this.binding.release();
		for (const stream of this.streams.values()) this.stop(stream);
		if (code) this.ws.close(code);
		else this.ws.terminate();
	}

	stop(stream) {
		if (this.streams.get(stream.id) !== stream) return;
		this.streams.delete(stream.id);
		this.events.remove(stream);
		stream.abort.abort();
		stream.wake();
	}

	receive({ type, streamId: id, endpoint, payload }) {
		const active = this.streams.get(id);
		if (type !== "open") {
			if (!active || type === "end") return;
			if (type === "item") this.send({ type: "error", streamId: id, error: denial(active.endpoint) });
			this.stop(active);
			return;
		}
		if (active) return this.close(1008);
		const stream = {
			id,
			endpoint,
			connection: this,
			abort: new AbortController(),
			wake() {
				this.waiter?.resolve();
			},
			wait() {
				this.waiter = Promise.withResolvers();
				return this.waiter.promise;
			},
		};
		this.streams.set(id, stream);
		const task = this.pump(stream, payload);
		this.tasks.add(task);
		void task.finally(() => this.tasks.delete(task));
	}

	send(message) {
		if (this.closed || this.ws.readyState !== WebSocket.OPEN) return this.close();
		const text = JSON.stringify(message);
		const bytes = Buffer.byteLength(text);
		this.queued += bytes;
		try {
			this.ws.send(text, (error) => {
				if (error) return this.close();
				const paused = this.queued > OUTBOX_LIMIT;
				this.queued -= bytes;
				if (paused && this.queued <= OUTBOX_LIMIT) {
					for (const stream of this.streams.values()) stream.wake();
				}
			});
		} catch {
			this.close();
		}
	}

	async pump(stream, payload) {
		const {
			id: streamId,
			endpoint,
			abort: { signal },
		} = stream;
		let iterator;
		try {
			let principal = this.principal();
			if (!principal) return;
			const access = this.ctx.get("sessionAccess");
			const policy = (stream.policy = authorizeOpen(access, principal, endpoint, payload));
			if (!policy) throw new StreamDenied();
			if (endpoint === "workspace/follow") {
				await access.prepareWorkspaceList(principal);
				if (signal.aborted || !(principal = this.principal())) return;
			}
			const auth = this.ctx.get("auth");
			const source = await auth.withPrincipal(principal, () =>
				this.ctx
					.get("typertGateway")
					.wireStream.open(endpoint, policy.payload, emptyUplink(), this.peer, signal),
			);
			iterator = source[Symbol.asyncIterator]();
			// One pending pull at most. A ledger commit can wake this pump while
			// that pull is idle, without racing a second next() or buffering frames.
			let reading = false,
				result,
				failure;
			while (!signal.aborted) {
				if (failure) throw failure;
				if (endpoint === "$events" && result && !stream.clientId) {
					if (result.done) throw new StreamDenied();
					result = { value: this.events.register(stream, result.value) };
				}
				if (this.queued > OUTBOX_LIMIT) {
					await stream.wait();
					continue;
				}
				principal = this.principal();
				if (!principal) return;
				let value;
				if (stream.initialized && stream.pending?.size) {
					value = this.publication.refresh(stream, access, principal);
				} else if (result) {
					if (result.done) {
						if (!stream.initialized && endpoint !== "userQuestions/attachWait")
							throw new StreamDenied();
						this.send({ type: "end", streamId });
						return;
					}
					value = this.publication.current(stream, result.value);
					result = undefined;
				} else {
					if (!reading) {
						reading = true;
						// Gateway methods may be lazy generators. Do not begin a claim
						// or promote a session on an authorization that expired in open().
						if (
							!stream.initialized &&
							(endpoint === "session/follow" || endpoint === "userQuestions/attachWait")
						) {
							const current = authorizeOpen(access, principal, endpoint, policy.payload);
							if (
								!current ||
								(policy.payload.args.request?.activate && !current.payload.args.request.activate)
							)
								throw new StreamDenied();
						}
						if (endpoint === "$events" && !stream.initialized) this.events.opening(stream);
						Promise.resolve(auth.withPrincipal(principal, () => iterator.next())).then(
							(item) => {
								reading = false;
								result = item;
								stream.wake();
							},
							(error) => {
								failure = error ?? new Error();
								stream.wake();
							},
						);
					}
					await stream.wait();
					continue;
				}
				if (value === undefined) continue;
				const item =
					endpoint !== "$events"
						? projectItem(policy, access, principal, value)
						: stream.initialized
							? this.events.project(stream, access, principal, value)
							: value;
				stream.initialized = true;
				if (item !== undefined) {
					this.publication.delivered(stream, item);
					this.send({ type: "item", streamId, value: item });
				}
			}
		} catch (error) {
			if (!signal.aborted && this.principal()) {
				this.send({
					type: "error",
					streamId,
					error:
						error instanceof StreamDenied || REFUSALS.has(error?.code)
							? denial(endpoint)
							: { code: "gateway/service-unavailable", message: "Stream unavailable.", details: {} },
				});
			}
		} finally {
			this.stop(stream);
			try {
				await iterator?.return?.();
			} catch {
				/* The generation is already terminal. */
			}
			this.events.disposed(stream);
		}
	}
}
