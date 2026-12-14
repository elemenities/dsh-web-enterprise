import { z as schema } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";

/**
 * The session-access domain declaration: one ownership ledger row per
 * session, keyed by session id. A sidecar account — the session log itself
 * never changes shape for sharing.
 * @module @duiba/dsh-host-session-access-enterprise/src/spec
 */
/**
 * One ledger row: who created the session and where it is shared. Ids store
 * as plain strings at the durable boundary; the read-side service brands
 * them where a typed consumer needs it.
 */
const ownershipRecord = schema.discriminatedUnion("visibility", [
	schema.object({
		/** The only account allowed to read or mutate this Personal Session. */
		ownerId: schema.string(),
		visibility: schema.literal("personal-private"),
		createdAt: schema.string(),
	}),
	schema.object({
		/** The only account allowed to mutate this Session. */
		ownerId: schema.string(),
		/** The group supplying this Session's shared visibility scope. */
		groupId: schema.string(),
		visibility: schema.literal("group-shared"),
		createdAt: schema.string(),
	}),
]);

/** One immutable Workspace-to-group assignment. */
const workspaceAccessRecord = schema.discriminatedUnion("kind", [
	schema.object({
		kind: schema.literal("personal"),
		ownerId: schema.string(),
		assignedAt: schema.string(),
	}),
	schema.object({
		kind: schema.literal("group"),
		groupId: schema.string(),
		assignedAt: schema.string(),
		assignedBy: schema.string(),
	}),
]);

/** The session-access domain spec. */
const sessionAccessDomainSpec = defineDomain({
	name: "session_access",
	version: 3,
	tables: {
		session_owners: domainTable(ownershipRecord),
		workspace_access: domainTable(workspaceAccessRecord),
	},
});

export { sessionAccessDomainSpec };
