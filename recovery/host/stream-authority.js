import { symbols } from "@deepseek-ai/cordis";

const PROVIDERS = ["auth", "connection", "sessionAccess", "authDirectory", "typertGateway"];

// Each Cordis lookup may return a fresh context-bound proxy for one service.
export function providerOf(service) {
	return service?.[symbols.original] ?? service;
}

// Change detection only. No authorization decision uses a saved grant.
function snapshot(access, principal) {
	const groups = new Set();
	for (const { scopeId } of access.workspaceScopes(principal)) {
		if (scopeId !== "personal") groups.add(scopeId);
	}
	return {
		userId: principal.userId,
		roles: new Set(principal.roles),
		permissions: new Set(principal.permissions),
		groups,
	};
}

function changeCode(previous, current) {
	let grant = false;
	for (const key of ["roles", "permissions", "groups"]) {
		for (const id of previous[key]) if (!current[key].has(id)) return 4003;
		if (current[key].size > previous[key].size) grant = true;
	}
	return grant ? 4002 : undefined;
}

/** One lifetime for the complete set of services backing admitted sockets. */
export function createStreamAuthority(ctx, invalidate) {
	const bindings = new Map();
	let providers;

	function ready() {
		if (!providers) return false;
		for (const name of PROVIDERS) {
			if (!providers[name] || providerOf(ctx.get(name)) !== providers[name]) return false;
		}
		return (
			typeof providers.auth.streamPrincipalReader === "function" &&
			typeof providers.auth.withPrincipal === "function" &&
			typeof providers.sessionAccess.workspaceScopes === "function" &&
			typeof providers.typertGateway.wireStream?.open === "function"
		);
	}

	function revoke(binding, code) {
		if (bindings.delete(binding)) invalidate(binding, code);
	}

	function retire() {
		providers = undefined;
		for (const binding of bindings.keys()) revoke(binding, 1001);
	}

	function changed({ domain, table, key }) {
		if (domain !== "auth" || (table !== "groups" && table !== "users" && table !== "roles")) return;
		for (const [binding, previous] of bindings) {
			if (table === "users" && previous.userId !== key) continue;
			if (table === "roles" && !previous.roles.has(key)) continue;
			const principal = binding.read();
			if (!principal) continue; // Logout and disable take precedence over scope loss.
			let current;
			try {
				current = snapshot(ctx.get("sessionAccess"), principal);
			} catch {
				// A failed directory read cannot preserve the previous generation.
				revoke(binding, 1001);
				continue;
			}
			const code = changeCode(previous, current);
			if (code !== undefined) revoke(binding, code);
		}
	}

	const fiber = ctx.inject(PROVIDERS, (scope) => {
		scope.on("domain/changed", changed);
		scope.effect(() => {
			providers = Object.fromEntries(PROVIDERS.map((name) => [name, providerOf(scope.get(name))]));
			return retire;
		}, "enterprise: stream authority");
	});

	function lookup(peer, reader) {
		if (peer.signal.aborted) return;
		try {
			const principal = reader();
			if (principal && principal.userId === peer.principal.userId) return principal;
		} catch {
			// Closed or quarantined auth storage is not a usable login.
			return undefined;
		}
	}

	// Keep the credential outside the lexical scope of the long-lived binding.
	function attach(peer, reader) {
		const principal = lookup(peer, reader);
		if (!principal) return;
		const binding = {
			read() {
				if (!bindings.has(binding)) return;
				const fresh = ready() ? lookup(peer, reader) : undefined;
				if (!fresh) revoke(binding, 1001);
				return fresh;
			},
			release() {
				bindings.delete(binding);
			},
		};
		bindings.set(binding, snapshot(ctx.get("sessionAccess"), principal));
		return binding;
	}

	return {
		ready,
		bind(token, peer) {
			if (!token || !ready()) return;
			try {
				return attach(peer, ctx.get("auth").streamPrincipalReader(token));
			} catch {
				// Login and scope reads must both succeed before upgrading.
				return undefined;
			}
		},
		close() {
			retire();
			void fiber.dispose();
		},
	};
}
