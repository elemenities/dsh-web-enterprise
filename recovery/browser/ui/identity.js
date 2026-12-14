const AUTH_CHANNEL = "dsh-enterprise-auth";

function notifyAuthChanged() {
	try {
		const channel = new BroadcastChannel(AUTH_CHANNEL);
		try {
			channel.postMessage("changed");
		} finally {
			channel.close();
		}
	} catch {
		// Browser privacy controls may prevent cross-tab messaging.
	}
}

function signedOut(body) {
	return body?.authenticated === false && Object.keys(body).length === 1;
}

function nonblank(value) {
	return typeof value === "string" && value.trim() !== "";
}

function strings(value) {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

async function authRequest(operation, signal) {
	const response = await fetch(`/api/auth/${operation}`, {
		method: operation === "logout" ? "POST" : "GET",
		mode: "same-origin",
		credentials: "same-origin",
		cache: "no-store",
		redirect: "error",
		headers: { accept: "application/json" },
		signal: AbortSignal.any([signal, AbortSignal.timeout(1e4)]),
	});
	if (response.status !== 200 || !/^application\/json\s*(?:;|$)/i.test(response.headers.get("content-type"))) {
		throw new Error("Authentication unavailable");
	}
	return { body: await response.json(), audit: response.headers.get("X-DSH-Audit-Scopes") };
}

/** One account and one set of recovery fences per Enterprise plugin instance. */
class IdentityController {
	revision = 0;
	probe;
	action;
	pending = false;
	stopped = false;
	connected = true;
	needsRefresh = true;
	confirmed;
	audit;
	state = {
		status: "loading",
		principal: undefined,
	};
	listeners = new Set();
	/** Stable observable consumed through the slot renderer's injected hook. */
	store = {
		getSnapshot: () => this.state,
		subscribe: (listener) => {
			this.listeners.add(listener);
			return () => {
				this.listeners.delete(listener);
			};
		},
	};
	constructor(scope, installAccess) {
		this.scope = scope;
		this.access = installAccess(scope, this);
		scope.on("enterprise/navigating", () => this.stop());
		scope.on("enterprise/purge", (defer) => {
			if (this.stopped || !this.action) return;
			defer();
			this.purgePending = true;
			this.block();
		});
		scope.on("enterprise/session-check", (established) => {
			if (this.stopped) return;
			if (established) {
				this.connected = false;
				this.block();
			}
			// Several failed attempts may overlap one probe. Never trust a
			// response predating the newest close; drain once on settlement.
			if (this.probe && !this.probe.refreshing) {
				this.revision++;
				this.pending = true;
			} else this.load(true);
		});
		scope.on("enterprise/scopes-changed", () => {
			if (this.stopped) return;
			this.connected = true;
			this.recovering = true;
			this.block();
			this.load(true);
		});
		scope.effect(() => {
			const refresh = () => this.load(true);
			const visible = () => {
				if (document.visibilityState === "visible") refresh();
			};
			const restored = (event) => {
				if (event.persisted) refresh();
			};
			window.addEventListener("online", refresh);
			window.addEventListener("pageshow", restored);
			document.addEventListener("visibilitychange", visible);
			let channel;
			try {
				channel = new BroadcastChannel(AUTH_CHANNEL);
				channel.onmessage = (event) => {
					if (event.data === "changed") refresh();
				};
			} catch {
				// Visibility and connection events remain available.
			}
			return () => {
				this.stop();
				channel?.close();
				window.removeEventListener("online", refresh);
				window.removeEventListener("pageshow", restored);
				document.removeEventListener("visibilitychange", visible);
			};
		}, "ui-enterprise: account lifecycle");
	}
	block() {
		this.needsRefresh = true;
		this.access.block();
	}
	cancelProbe() {
		this.revision++;
		if (this.probe?.refreshing) this.block();
		this.probe?.controller.abort();
		this.probe = undefined;
	}
	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.cancelProbe();
		this.action?.abort();
		this.access.dispose();
		this.listeners.clear();
	}
	navigate(path) {
		if (this.stopped) return;
		this.stop();
		this.scope.emit("enterprise/navigating");
		if (path) location.replace(path);
		else location.reload();
	}
	unavailable() {
		if (this.stopped) return;
		this.block();
		if (this.action) {
			this.pending = true;
			return;
		}
		this.publish({ status: "unavailable", principal: undefined });
	}
	load(force = false) {
		if (this.stopped) return;
		if (this.action) {
			this.pending ||= force;
			return;
		}
		if (!force && (this.probe || this.state.status === "unavailable")) return this.probe?.done;
		this.cancelProbe();
		this.pending = false;
		const probe = { revision: this.revision, controller: new AbortController() };
		this.probe = probe;
		probe.done = this.check(probe).finally(() => {
			if (this.probe !== probe) return;
			this.probe = undefined;
			if (this.pending) this.load(true);
		});
		return probe.done;
	}
	async check(probe) {
		try {
			const { body, audit } = await authRequest("session", probe.controller.signal);
			if (probe.revision !== this.revision) return;
			if (signedOut(body)) {
				this.publish({ status: "signed-out", principal: undefined });
				this.navigate("/login");
				return;
			}
			const principal = body?.principal;
			if (
				body?.authenticated !== true ||
				!nonblank(principal?.userId) ||
				!nonblank(principal.username) ||
				!strings(principal.roles) ||
				!strings(principal.permissions) ||
				(principal.displayName !== undefined && typeof principal.displayName !== "string")
			) {
				this.unavailable();
				return;
			}
			const previous = this.confirmed;
			if (previous && previous.userId !== principal.userId) return this.navigate("/");
			if (
				previous &&
				(previous.roles.some((role) => !principal.roles.includes(role)) ||
					previous.permissions.some((key) => !principal.permissions.includes(key)))
			)
				return this.navigate();
			if (principal.roles.includes("admin")) {
				if ((audit !== null || this.audit !== undefined) && !/^[a-f0-9]{64}$/.test(audit))
					return this.unavailable();
				if (this.audit !== undefined && audit !== this.audit) return this.navigate();
				this.audit = audit ?? undefined;
			}
			this.confirmed = principal;
			if (this.connected && this.needsRefresh) {
				probe.refreshing = true;
				const fresh = await this.access.refresh(this.recovering);
				if (probe.revision !== this.revision) return;
				probe.refreshing = false;
				if (!fresh) return;
				this.needsRefresh = false;
				this.recovering = false;
			}
			this.publish({ status: "authenticated", principal });
		} catch {
			if (probe.revision === this.revision) this.unavailable();
		}
	}
	// A successful password change holds the guard until the explicit
	// return-to-login action. Other tabs still re-probe independently.
	async change(run) {
		if (this.action || this.stopped) throw new Error("Account change already in progress");
		this.pending ||= !!this.probe;
		this.cancelProbe();
		this.action = new AbortController();
		let completed = false;
		try {
			let result;
			if (run) {
				result = await run();
				if (result.ok !== true) return result;
			} else {
				const { body } = await authRequest("logout", this.action.signal);
				if (!signedOut(body)) throw new Error("Invalid logout response");
			}
			if (this.stopped) return result;
			completed = true;
			notifyAuthChanged();
			if (!run) this.navigate("/login");
			else {
				this.block();
				this.publish({ status: "password-changed", principal: undefined });
			}
			return result;
		} finally {
			if (!completed) {
				this.action = undefined;
				if (this.purgePending) this.navigate();
				else if (this.pending) this.load(true);
			}
		}
	}
	publish(next) {
		this.state = next;
		for (const listener of [...this.listeners]) listener();
	}
}

/**
 * Check whether the current principal has one permission.
 * @param state - current identity snapshot.
 * @param permission - permission key to test.
 * @returns whether the principal carries the permission.
 */
function identityCan(state, permission) {
	return state.principal?.permissions.includes(permission) ?? false;
}

export { identityCan, nonblank, IdentityController };
