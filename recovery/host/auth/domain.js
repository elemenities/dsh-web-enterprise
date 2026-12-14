import { z } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";

/** Durable records owned by the local authentication Provider. */
const userIdSchema = z.string().transform((value) => value);

const roleIdSchema = z.string().transform((value) => value);

/** One stored local user. */
const userRecord = z.object({
	username: z.string().min(1),
	displayName: z.string(),
	passwordHash: z.string(),
	roles: z.array(roleIdSchema),
	disabled: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

/** One stored local role. */
const roleRecord = z.object({
	label: z.string().min(1),
	permissions: z.array(z.string()),
	builtIn: z.boolean(),
});

/** One stored local group. */
const groupRecord = z.object({
	name: z.string().min(1),
	ownerId: userIdSchema,
	memberIds: z.array(userIdSchema),
	createdAt: z.string(),
	updatedAt: z.string(),
});

/** One login session keyed by the digest of its bearer token. */
const authSessionRecord = z.object({
	userId: userIdSchema,
	createdAt: z.string(),
	lastSeenAt: z.string(),
	expiresAt: z.string(),
	userAgent: z.string().optional(),
});

/** Local users, roles, groups, and login sessions. */
const authDomainSpec = defineDomain({
	name: "auth",
	version: 1,
	global: {
		schema: z.object({ seeded: z.boolean() }),
		initial: { seeded: false },
	},
	tables: {
		users: domainTable(userRecord),
		roles: domainTable(roleRecord),
		groups: domainTable(groupRecord),
		login_sessions: domainTable(authSessionRecord),
	},
});

export { authDomainSpec };
