/** Stock-compatible connection loop helpers: reconnect timing, abort waits, and the generation-source controller. */
function sleep(ms, signal) {
	return new Promise((resolve) => {
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
	});
}

function waitForAbort(signal) {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		signal.addEventListener(
			"abort",
			() => {
				resolve();
			},
			{ once: true },
		);
	});
}

const MANUAL_RECONNECT = new Error("connection: manual reconnect requested");

const NETWORK_STATE_CHANGED = new Error("connection: browser network state changed");

const CONNECTION_DEFAULTS = {
	backoffBaseMs: 500,
	backoffFactor: 2,
	backoffMaxMs: 1e4,
	generationReadyWarnMs: 3e3,
	generationReadyTimeoutMs: 15e3,
};

function resolveConnectionConfig(config) {
	const resolved = { ...CONNECTION_DEFAULTS, ...(config ?? {}) };
	if (!Number.isFinite(resolved.backoffFactor))
		throw new RangeError("connection recovery backoffFactor must be finite");
	return resolved;
}

/**
 * Drive one generation source through the connect/pump/reconnect loop.
 * The source is the gateway's `runGeneration`: it pumps the forwarded-event
 * stream over the mux WebSocket and reports the host description via the
 * ready callback. A source end (or a timeout before readiness) reconnects
 * with exponential backoff, honouring manual reconnects and browser
 * network state.
 */
class ConnectionLoopController {
	source;
	sinks;
	generation = 0;
	attempt = 0;
	current = null;
	retryDelay = null;
	running = false;
	immediateRetry = false;
	networkAvailable = true;
	lastState;
	config;
	constructor(source, sinks = {}, config = {}) {
		this.source = source;
		this.sinks = sinks;
		this.config = resolveConnectionConfig(config);
	}
	/** Idempotent: begin the connect/pump/reconnect loop. */
	start() {
		if (this.running) return;
		this.running = true;
		this.loop();
	}
	/** Stop the loop and abort the current generation's streams. */
	stop() {
		this.running = false;
		this.current?.abort();
		this.current = null;
		this.retryDelay?.abort();
		this.retryDelay = null;
	}
	/** Abort the current generation and reconnect immediately. */
	reconnect() {
		if (!this.running) return;
		this.attempt = 0;
		this.immediateRetry = true;
		this.emitState("connecting");
		if (!this.isRunning()) return;
		this.current?.abort(MANUAL_RECONNECT);
		this.retryDelay?.abort(MANUAL_RECONNECT);
	}
	setNetworkAvailable(available) {
		if (this.networkAvailable === available) return;
		this.networkAvailable = available;
		this.attempt = 0;
		this.immediateRetry = false;
		if (!this.running) return;
		this.emitState(available ? "connecting" : "disconnected");
		if (!this.isRunning()) return;
		this.current?.abort(NETWORK_STATE_CHANGED);
		this.retryDelay?.abort(NETWORK_STATE_CHANGED);
	}
	backoffCap(attempt) {
		const { backoffBaseMs, backoffFactor, backoffMaxMs } = this.config;
		return Math.min(backoffMaxMs, backoffBaseMs * backoffFactor ** Math.max(0, attempt - 1));
	}
	backoffDelay(attempt) {
		const cap = this.backoffCap(attempt);
		return cap / 2 + Math.random() * (cap / 2);
	}
	isRetryInterrupted(immediate) {
		return this.immediateRetry || (!this.networkAvailable && !immediate);
	}
	isRunning() {
		return this.running;
	}
	isGenerationActive(controller) {
		return this.isRunning() && !controller.signal.aborted;
	}
	emitState(state) {
		if (this.lastState === state) return;
		this.lastState = state;
		this.callSink(() => this.sinks.onStateChange?.(state));
	}
	async loop() {
		let retry = false;
		while (this.running) {
			if (!this.networkAvailable && !this.immediateRetry) {
				const retryDelay = new AbortController();
				this.retryDelay = retryDelay;
				this.emitState("disconnected");
				await waitForAbort(retryDelay.signal);
				if (this.retryDelay === retryDelay) this.retryDelay = null;
				if (!this.isRunning()) return;
				retry = true;
				continue;
			}
			let manualAttempt = false;
			if (retry) {
				const immediate = this.immediateRetry;
				this.immediateRetry = false;
				if (immediate) this.attempt = 0;
				manualAttempt = immediate;
				const attempt = ++this.attempt;
				this.emitState("connecting");
				if (!this.isRunning()) return;
				if (this.isRetryInterrupted(immediate)) continue;
				if (!immediate) {
					const retryDelay = new AbortController();
					this.retryDelay = retryDelay;
					await sleep(this.backoffDelay(attempt), retryDelay.signal);
					if (this.retryDelay === retryDelay) this.retryDelay = null;
					if (!this.isRunning()) return;
					if (retryDelay.signal.aborted) continue;
				}
				console.warn(`[connection] connection lost, retry #${String(attempt)}`);
				this.callSink(() => {
					this.sinks.onReconnectRequested?.();
				});
				if (!this.isRunning()) return;
			}
			const gen = ++this.generation;
			const ac = new AbortController();
			this.current = ac;
			let sourceReady = false;
			let resolveReady;
			let rejectReady;
			let rejectSourceLost;
			const ready = new Promise((resolve, reject) => {
				resolveReady = resolve;
				rejectReady = reject;
			});
			const sourceLost = new Promise((_resolve, reject) => {
				rejectSourceLost = reject;
			});
			const reportReady = (host) => {
				if (sourceReady || gen !== this.generation || !this.isGenerationActive(ac)) return;
				sourceReady = true;
				resolveReady(host);
			};
			const failed = new Promise((resolve) => {
				const settle = () => {
					if (gen === this.generation && !ac.signal.aborted) ac.abort();
					resolve();
				};
				Promise.resolve()
					.then(() => this.source(ac.signal, reportReady))
					.then(
						() => {
							const error = new Error("connection generation ended");
							if (!sourceReady) rejectReady(error);
							rejectSourceLost(error);
							settle();
						},
						(error) => {
							const failure =
								error instanceof Error
									? error
									: new Error("connection generation failed", { cause: error });
							if (!sourceReady) rejectReady(failure);
							rejectSourceLost(failure);
							settle();
						},
					);
			});
			try {
				const host = await Promise.race([waitForReady(ready, this.config, ac.signal), sourceLost]);
				this.attempt = 0;
				this.emitState("connected");
				if (this.isGenerationActive(ac))
					this.callSink(() => {
						this.sinks.onConnected?.(host);
					});
			} catch {
				if (!ac.signal.aborted) ac.abort();
			}
			await failed;
			if (!this.isRunning()) return;
			// A failed handshake can end the source without a socket close
			// or a state transition (connecting → connecting).
			this.callSink(() => this.sinks.onGenerationLost?.());
			retry = true;
			manualAttempt = false;
		}
	}
	callSink(fn) {
		try {
			fn();
		} catch (error) {
			console.error("[connection] sink threw:", error);
		}
	}
}

function waitForReady(ready, config, signal) {
	return new Promise((resolve, reject) => {
		let settled = false;
		const warning = setTimeout(() => {
			console.warn(
				`[connection] generation is still not ready after ${String(config.generationReadyWarnMs)}ms`,
			);
		}, config.generationReadyWarnMs);
		const timeout = setTimeout(() => {
			const error = new Error(
				`connection generation was not ready within ${String(config.generationReadyTimeoutMs)}ms`,
			);
			console.warn(`[connection] ${error.message}; cancelling generation`);
			finish({ error });
		}, config.generationReadyTimeoutMs);
		const aborted = () => {
			finish({ error: new Error("connection generation aborted", { cause: signal.reason }) });
		};
		const finish = (outcome) => {
			if (settled) return;
			settled = true;
			clearTimeout(warning);
			clearTimeout(timeout);
			signal.removeEventListener("abort", aborted);
			if (outcome.error !== undefined) reject(outcome.error);
			else resolve(outcome.value);
		};
		ready.then(
			(value) => {
				finish({ value });
			},
			(error) => {
				finish({ error });
			},
		);
		signal.addEventListener("abort", aborted, { once: true });
		if (signal.aborted) aborted();
	});
}

/**
 * Mirror the browser's online/offline state into the controller's retry
 * decision. Stock parity: no browser or no navigator.onLine → inert.
 */
function watchBrowserNetwork(controller) {
	const browser = globalThis.window;
	const initiallyAvailable = browser?.navigator?.onLine;
	if (browser === undefined || initiallyAvailable === undefined) return () => {};
	const online = () => {
		controller.setNetworkAvailable(true);
	};
	const offline = () => {
		controller.setNetworkAvailable(false);
	};
	controller.setNetworkAvailable(initiallyAvailable);
	browser.addEventListener("online", online);
	browser.addEventListener("offline", offline);
	return () => {
		browser.removeEventListener("online", online);
		browser.removeEventListener("offline", offline);
	};
}

export { ConnectionLoopController, watchBrowserNetwork };
