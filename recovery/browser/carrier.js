import { WebApiClient } from "./transport/web-api.js";
import { createWebConnectionRpc } from "./transport/request.js";
import { isLoopbackHostname } from "./transport/loopback.js";
import { ConnectionLoopController, watchBrowserNetwork } from "./transport/connection-loop.js";
import { AbstractApiClient } from "./transport/fetch-client.js";
import { RpcId, transportError } from "./transport/rpc.js";

/** Required services (none — this is the wire root). */
const inject = [];

/**
 * Client plugin body: pick the api by page mode and provide ctx.connection.
 * @param ctx - client cordis context.
 */
function apply(ctx) {
	const pageLocation = typeof location === "undefined" ? undefined : location;
	const api = new WebApiClient();
	const rpc = createWebConnectionRpc();
	let generationSource;
	let owner;
	let generationId = 0;
	let generation;
	let state;
	let navigating = false;
	let earlyGrant = false;
	let mux;
	const detachMux = () => {
		mux?.detach();
		mux = undefined;
	};
	ctx.on("enterprise/navigating", () => {
		navigating = true;
		detachMux();
	});
	const lost = (current) => {
		if (navigating || current !== owner || current.invalidated) return;
		current.invalidated = true;
		ctx.emit("enterprise/session-check", current.established);
	};
	const generationListeners = new Set();
	const stateListeners = new Set();
	const publishGeneration = (next) => {
		if (Object.is(generation, next)) return;
		generation = next;
		for (const listener of [...generationListeners])
			try {
				listener();
			} catch (error) {
				console.error("[connection] generation listener threw:", error);
			}
	};
	const publishState = (next) => {
		if (state === next) return;
		state = next;
		for (const listener of [...stateListeners])
			try {
				listener();
			} catch (error) {
				console.error("[connection] state listener threw:", error);
			}
	};
	const releaseOwner = (current) => {
		if (owner !== current) return;
		owner = undefined;
		earlyGrant = false;
		detachMux();
		current.stopNetworkWatch();
		current.controller.stop();
		publishGeneration(undefined);
		publishState(undefined);
	};
	const handle = {
		api,
		interactions: pageLocation === undefined ? "none" : "answer",
		isLoopback:
			globalThis.__DSH_TRANSPORT__?.ownsHost === true ||
			pageLocation === undefined ||
			isLoopbackHostname(pageLocation.hostname),
		generation: {
			getSnapshot: () => generation,
			subscribe: (listener) => {
				generationListeners.add(listener);
				return () => {
					generationListeners.delete(listener);
				};
			},
		},
		state: {
			getSnapshot: () => state,
			subscribe: (listener) => {
				stateListeners.add(listener);
				return () => {
					stateListeners.delete(listener);
				};
			},
		},
		rpc,
		openWebSocket(path) {
			const base =
				globalThis.__DSH_TRANSPORT__?.streamBaseUrl ??
				(typeof document === "undefined" ? undefined : document.baseURI);
			if (base === undefined)
				throw new Error("connection: WebSocket carrier requires streamBaseUrl outside a document");
			const url = new URL(path.slice(1), base);
			url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
			const socket = new WebSocket(url.href);
			if (path === "/api/remote.mux" && pageLocation !== undefined && !navigating) {
				detachMux();
				// rc.1 starts its first physical socket before the Loader calls
				// start(). Only that unowned candidate may be adopted by start.
				const binding = { owner, socket, detach: () => socket.removeEventListener("close", closed) };
				const closed = ({ code }) => {
					if (mux !== binding || binding.owner !== owner || navigating) return;
					mux = undefined;
					if (code === 4003) {
						// An account change owns navigation until it settles.
						let deferred = false;
						ctx.emit("enterprise/purge", () => {
							deferred = true;
						});
						if (deferred) return;
						navigating = true;
						ctx.emit("enterprise/navigating");
						pageLocation.reload();
						return;
					}
					if (code === 4002 && !owner?.established) earlyGrant = true;
					if (owner) lost(owner);
				};
				mux = binding;
				socket.addEventListener("close", closed, { once: true });
			}
			return socket;
		},
		reconnect() {
			owner?.controller.reconnect();
		},
		registerGenerationSource(source) {
			if (generationSource !== undefined)
				throw new Error("connection: a generation source is already registered");
			generationSource = source;
			return () => {
				if (generationSource !== source) return;
				generationSource = undefined;
				const current = owner;
				if (current?.source === source) releaseOwner(current);
				else detachMux();
			};
		},
		start(sinks, config) {
			if (owner !== undefined)
				throw new Error("connection: the stream loop is already owned by another consumer");
			const source = generationSource;
			if (source === undefined) throw new Error("connection: no generation source is registered");
			const token = {};
			const ownsGeneration = () => owner?.token === token;
			const controller = new ConnectionLoopController(
				source,
				{
					...sinks,
					onGenerationLost: () => lost(current),
					onReconnectRequested: () => {
						if (!ownsGeneration()) return;
						detachMux();
						current.invalidated = false;
						sinks.onReconnectRequested?.();
					},
					onConnected: (host) => {
						if (!ownsGeneration()) return;
						const nextGeneration = { id: ++generationId, host };
						publishGeneration(nextGeneration);
						if (!ownsGeneration() || !Object.is(generation, nextGeneration)) return;
						sinks.onConnected?.(host);
						if (
							!ownsGeneration() ||
							!Object.is(generation, nextGeneration) ||
							current.invalidated ||
							navigating
						)
							return;
						const reconcile = current.established || earlyGrant;
						current.established = true;
						earlyGrant = false;
						if (reconcile) ctx.emit("enterprise/scopes-changed");
					},
					onStateChange: (next) => {
						if (!ownsGeneration()) return;
						// The retry loop aborts logical streams, but rc.1 retains the
						// physical mux until the next attempt. Retire it offline too.
						if (next === "disconnected" && mux?.owner === current) mux.socket.close(1000, "offline");
						if (next !== "connected" && generation !== undefined) {
							lost(current);
							publishGeneration(undefined);
						}
						if (!ownsGeneration()) return;
						publishState(next);
						sinks.onStateChange?.(next);
					},
				},
				config ?? {},
			);
			const current = {
				token,
				source,
				controller,
				stopNetworkWatch: watchBrowserNetwork(controller),
				established: false,
				invalidated: false,
			};
			owner = current;
			if (mux) mux.owner = current;
			controller.start();
			return {
				stop: () => {
					releaseOwner(current);
				},
			};
		},
	};
	ctx.effect(() => () => {
		if (owner) releaseOwner(owner);
		else detachMux();
	});
	ctx.provide("connection", handle);
}

export { AbstractApiClient, RpcId, apply, inject, transportError };
