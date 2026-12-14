import { providerOf } from "./stream-authority.js";
import { StreamDenied } from "./stream-access.js";

function workspaceView(row) {
	return {
		workspaceId: row.id,
		path: row.path,
		title: row.title,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		sessionIds: row.sessionIds,
	};
}

/** A native create can reach every source before the enterprise assignment commits. */
export class StreamPublication {
	unassigned = new WeakMap();
	precommit = new WeakSet();
	committed = new WeakMap();

	constructor(ctx, connections) {
		this.ctx = ctx;
		ctx.on("api-session/added", (summary) => {
			const session = this.session(summary.sessionId);
			if (!session || ctx.get("sessionAccess")?.shareView(summary.sessionId)) return;
			this.unassigned.set(session, summary);
			// The gateway forwards this same summary. Even a backed-up consumer
			// must not replay an older pre-ownership version after the commit.
			this.precommit.add(summary);
		});
		ctx.on("domain/changed", ({ domain, table, operation, key }) => {
			if (domain !== "session_access" || (table !== "session_owners" && table !== "workspace_access"))
				return;
			const sessionChange = table === "session_owners";
			const session = sessionChange && this.session(key);
			const summary = session && this.unassigned.get(session);
			if (session) this.unassigned.delete(session);
			if (summary && operation === "put") this.committed.set(session, summary);
			for (const connection of connections.values()) {
				if (operation === "deleted") {
					if (connection[table]?.has(key)) connection.close(4003);
					continue;
				}
				const user = connection.principal();
				if (!user) continue;
				const access = ctx.get("sessionAccess");
				if (sessionChange ? !access.canRead(user, key) : !access.visibleWorkspace(user, key)) continue;
				for (const stream of connection.streams.values()) {
					const workspace = stream.endpoint === "workspace/follow";
					if (
						!workspace &&
						!(
							session &&
							(stream.endpoint === "session/control" || (summary && stream.endpoint === "$events"))
						)
					)
						continue;
					stream.pending ??= new Set();
					stream.pending.add(workspace ? "replace" : key);
					stream.wake();
				}
			}
		});
	}

	session(id) {
		return providerOf(this.ctx.get("sessions")?.get(id));
	}

	/** Treat queued workspace mutations as invalidations, not durable state. */
	current(stream, frame) {
		if (!frame) throw new StreamDenied();
		if (stream.endpoint === "$events" && frame.event === "api-session/added") {
			const summary = frame.args?.[0];
			if (this.precommit.has(summary)) return;
			stream.pending?.delete(summary?.sessionId);
		}
		if (stream.endpoint === "session/control" && frame.type === "projection") {
			if (frame.seq <= stream.cuts?.get(frame.sessionId)) return;
		}
		if (stream.endpoint !== "workspace/follow" || !stream.initialized) return frame;
		const registry = this.ctx.get("workspaceRegistry");
		switch (frame.type) {
			case "upsert": {
				const row = registry.get(frame.workspace.workspaceId);
				if (row) return { type: "upsert", workspace: workspaceView(row) };
				return;
			}
			case "order":
				return { type: "order", workspaceIds: registry.list().map((row) => row.id) };
			case "archived":
				return { type: "archived", archivedSessionIds: registry.archivedSessionIds };
			case "pinned":
				return { type: "pinned", pinnedSessionIds: registry.pinnedSessionIds };
			default:
				return frame;
		}
	}

	refresh(stream, access, principal) {
		const id = stream.pending.values().next().value;
		stream.pending.delete(id);
		if (stream.endpoint === "workspace/follow") {
			const registry = this.ctx.get("workspaceRegistry");
			return {
				type: "replace",
				value: {
					items: registry.list().map(workspaceView),
					archivedSessionIds: registry.archivedSessionIds,
					pinnedSessionIds: registry.pinnedSessionIds,
				},
			};
		}
		if (!access.canRead(principal, id)) return;
		const session = this.ctx.get("sessions")?.get(id);
		if (!session) return;
		if (stream.endpoint === "$events") {
			const summary = this.committed.get(providerOf(session));
			if (summary) return { type: "emit", event: "api-session/added", args: [summary] };
			return;
		}
		const snapshot = this.ctx.get("sessionProjections").getProjections(session);
		if ("error" in snapshot) throw snapshot.error;
		if (snapshot.asOfSeq <= stream.cuts?.get(id)) return;
		stream.cuts ??= new Map();
		stream.cuts.set(id, snapshot.asOfSeq);
		return {
			type: "projection",
			sessionId: id,
			seq: snapshot.asOfSeq,
			changes: Object.entries(snapshot.values).map(([key, val]) => ({ key, val })),
		};
	}

	/** Deletions have no before image. Remember exposure, never use it as a grant. */
	delivered(stream, item) {
		const connection = stream.connection;
		const sessions = (connection.session_owners ??= new Set());
		switch (stream.endpoint) {
			case "workspace/follow": {
				const workspaces = (connection.workspace_access ??= new Set());
				for (const row of item.value?.items ?? (item.workspace ? [item.workspace] : [])) {
					workspaces.add(row.workspaceId);
					for (const id of row.sessionIds) sessions.add(id);
				}
				for (const id of (item.value ?? item).archivedSessionIds ?? []) sessions.add(id);
				for (const id of (item.value ?? item).pinnedSessionIds ?? []) sessions.add(id);
				break;
			}
			case "session/control":
				if (item.type === "baseline") {
					for (const id of Object.keys(item.value.projections)) sessions.add(id);
				} else sessions.add(item.sessionId);
				break;
			case "sessionStatus/follow":
				if (item.type === "baseline") for (const state of item.items) sessions.add(state.sessionId);
				else sessions.add(item.state.sessionId);
				break;
			case "session/follow":
				sessions.add(stream.policy.authorityId);
				sessions.add(stream.policy.logId);
				break;
			case "userQuestions/attachWait":
				sessions.add(stream.policy.agentId);
				break;
			case "$events": {
				const arg = item.args?.[0];
				const id = item.agentId ?? (typeof arg === "string" ? arg : arg?.sessionId);
				if (id) sessions.add(id);
			}
		}
	}
}
