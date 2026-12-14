import { nonemptyId, projectEmit, StreamDenied } from "./stream-access.js";

function failure(code, message) {
	return { ok: false, error: { code, message, details: {} } };
}
const denied = () => failure("remote-access/denied", "Event access denied.");
const unavailable = () => failure("gateway/service-unavailable", "Event service unavailable.");

function record(value) {
	return (
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
	);
}

/** Only the gateway can issue a client ID. A visible waterfall grants one reply on that generation. */
export class EventDeliveries {
	clients = new Map();
	transitions = new Set();
	// rc.1 enqueues the same native frame for every participant, including
	// opening streams. Keep its identity out of policy metadata and the wire.
	frames = new WeakMap();
	terminal = new WeakSet();

	constructor(ctx) {
		this.ctx = ctx;
	}

	opening(stream) {
		stream.transition = Promise.withResolvers();
		this.transitions.add(stream.transition.promise);
	}

	disposed(stream) {
		if (!stream.transition) return;
		this.transitions.delete(stream.transition.promise);
		stream.transition.resolve();
		stream.transition = undefined;
	}

	remove(stream) {
		if (!stream.clientId) return;
		this.clients.delete(stream.clientId);
		stream.deliveries.clear();
		// A cancelled generation still counts in native `next` until iterator.return().
		this.opening(stream);
	}

	// Native registration is complete at the first pull, independently of the
	// network backlog. No reply capability is issued by a ready frame.
	register(stream, frame) {
		if (!record(frame)) throw new StreamDenied();
		const { clientId, host } = frame;
		if (
			frame.type !== "ready" ||
			!nonemptyId(clientId) ||
			this.clients.has(clientId) ||
			!record(host) ||
			typeof host.home !== "string"
		)
			throw new StreamDenied();
		stream.clientId = clientId;
		stream.deliveries = new Map();
		this.clients.set(clientId, stream);
		this.disposed(stream);
		return { type: "ready", clientId, host: { home: host.home } };
	}

	project(stream, access, principal, frame) {
		if (!record(frame)) throw new StreamDenied();
		if (frame.type === "emit") return projectEmit(access, principal, frame);
		const { eventId, agentId, event, request } = frame;
		if (frame.type === "cancel") {
			if (stream.deliveries.delete(eventId)) return { type: "cancel", eventId };
			return;
		}
		if (frame.type !== "waterfall") throw new StreamDenied();
		if (this.terminal.has(frame)) return;
		if (
			(event !== "approval/request" && event !== "user-questions/request") ||
			!nonemptyId(agentId) ||
			!nonemptyId(eventId) ||
			!record(request) ||
			Object.hasOwn(request, "agent") ||
			Object.hasOwn(request, "signal") ||
			!access.canWrite(principal, agentId)
		)
			return;
		if (stream.deliveries.has(eventId)) throw new StreamDenied();
		const target = { event, agentId };
		this.frames.set(target, frame);
		stream.deliveries.set(eventId, target);
		return { type: "waterfall", event, eventId, agentId, request };
	}

	async answer(parsed, peer, interceptor, signal) {
		const { clientId, eventId, outcome } = parsed;
		const stream = this.clients.get(clientId);
		const target = stream?.deliveries.get(eventId);
		if (!target || stream.connection.peer !== peer) return denied();
		const principal = stream.connection.principal();
		if (!principal) return denied();
		const auth = this.ctx.get("auth");
		const generation = auth.eventAnswerPolicyGeneration;
		try {
			const rejection = await auth.authorizeEventAnswerAll([target], principal);
			if (rejection) return failure(rejection.code, rejection.message);
			// Native rc.1 counts every owner Peer, even those whose request we
			// suppressed. Never acknowledge those on arrival: a writer may replay.
			const hidden = [];
			if (outcome.kind === "next") {
				const lifetime = AbortSignal.any([signal, stream.abort.signal, AbortSignal.timeout(5000)]);
				do {
					while (this.transitions.size) {
						if (lifetime.aborted) return denied();
						const stopped = Promise.withResolvers();
						lifetime.addEventListener("abort", stopped.resolve, { once: true });
						await Promise.race([Promise.all(this.transitions), stopped.promise]);
						lifetime.removeEventListener("abort", stopped.resolve);
						if (lifetime.aborted) return denied();
					}
					if (signal.aborted || this.clients.get(clientId) !== stream) return denied();
					hidden.length = 0;
					for (const other of this.clients.values()) {
						if (other === stream) continue;
						const user = other.connection.principal();
						if (user && !this.ctx.get("sessionAccess").canWrite(user, target.agentId))
							hidden.push(other);
					}
					// Reading an expired login above begins a new disposal. Native
					// disconnect alone does not trigger the final `next` fallback.
				} while (this.transitions.size);
			}
			const fresh = stream.connection.principal();
			if (
				!fresh ||
				signal.aborted ||
				this.clients.get(clientId) !== stream ||
				stream.deliveries.get(eventId) !== target ||
				generation !== auth.eventAnswerPolicyGeneration ||
				!this.ctx.get("sessionAccess").canWrite(fresh, target.agentId)
			)
				return denied();
			if (typeof interceptor?.handler !== "function") throw new Error();
			stream.deliveries.delete(eventId);
			// Keep the cancellation route for other tabs, but revoke their reply
			// capability now rather than waiting for the cancellation to be pulled.
			if (outcome.kind !== "next") {
				// Also retire copies still queued behind ready or network backpressure.
				this.terminal.add(this.frames.get(target));
				for (const other of this.clients.values()) {
					if (other.deliveries.has(eventId)) other.deliveries.set(eventId, null);
				}
			}
			// dispatchRpc settles synchronously before returning its promise. No
			// await may admit a new answering Peer between these dispatches.
			const invoke = (args, sender) => interceptor.handler("$events/result", { args }, signal, sender);
			const results = hidden.map((other) =>
				invoke({ clientId: other.clientId, eventId, outcome: { kind: "next" } }, other.connection.peer),
			);
			results.push(invoke(parsed, peer));
			const replies = await Promise.all(results);
			if (replies.some((reply) => !reply.ok)) throw new Error();
			return replies.at(-1);
		} catch {
			stream.connection.close(1011);
			return unavailable();
		}
	}
}
