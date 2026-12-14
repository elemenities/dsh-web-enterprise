import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { Service } from "@deepseek-ai/cordis";
import { AuthDirectoryService, AuthService } from "../core/auth.js";
import { z } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import z$1 from "@deepseek-ai/schemastery";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { isSessionTransport } from "./connection-enterprise.js";
//#region lib/types/permissions.js
/** Local account roles and their accepted permission identifiers. */
/** Permissions accepted by the local administration and sharing Providers. */
const PERMISSIONS = [
	"admin.access",
	"users.manage",
	"roles.manage",
	"group.create",
	"group.manage.any",
	"session.read.shared",
	"session.read.all"
];
/** Permission sets seeded for the two built-in local roles. */
const BUILT_IN_ROLE_PERMISSIONS = {
	admin: PERMISSIONS,
	member: ["group.create", "session.read.shared"]
};
/**
* Decide whether a principal holds one local permission.
* @param principal - authenticated identity, when present.
* @param permission - permission to test.
* @returns whether the permission is present.
*/
function can(principal, permission) {
	return principal?.permissions.includes(permission) ?? false;
}
//#endregion
//#region lib/types/spec.js
/** Durable records owned by the local authentication Provider. */
const userId = z.string().transform((value) => value);
const roleId = z.string().transform((value) => value);
/** One stored local user. */
const userRecord = z.object({
	username: z.string().min(1),
	displayName: z.string(),
	passwordHash: z.string(),
	roles: z.array(roleId),
	disabled: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string()
});
/** One stored local role. */
const roleRecord = z.object({
	label: z.string().min(1),
	permissions: z.array(z.string()),
	builtIn: z.boolean()
});
/** One stored local group. */
const groupRecord = z.object({
	name: z.string().min(1),
	ownerId: userId,
	memberIds: z.array(userId),
	createdAt: z.string(),
	updatedAt: z.string()
});
/** One login session keyed by the digest of its bearer token. */
const authSessionRecord = z.object({
	userId,
	createdAt: z.string(),
	lastSeenAt: z.string(),
	expiresAt: z.string(),
	userAgent: z.string().optional()
});
/** Local users, roles, groups, and login sessions. */
const authDomainSpec = defineDomain({
	name: "auth",
	version: 1,
	global: {
		schema: z.object({ seeded: z.boolean() }),
		initial: { seeded: false }
	},
	tables: {
		users: domainTable(userRecord),
		roles: domainTable(roleRecord),
		groups: domainTable(groupRecord),
		login_sessions: domainTable(authSessionRecord)
	}
});
//#endregion
//#region lib/types/password.js
/**
* Password hashing over Node's scrypt: zero new dependencies, parameters
* carried in the stored string so future strengthening remains backward
* readable. Verification is constant-time.
* @module @duiba/dsh-host-auth-local/src/password
*/
/** scrypt cost parameters. Fixed: password hashing cost is a security invariant, not a deployment tunable. */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
/** Promise-wrapped scrypt with an options-aware signature (promisify picks the wrong overload). */
function scrypt$1(password, salt, keylen, options) {
	return new Promise((resolve, reject) => {
		scrypt(password, salt, keylen, options, (error, derivedKey) => {
			if (error !== null) reject(error);
			else resolve(derivedKey);
		});
	});
}
/**
* Hash one plaintext password.
* @param password - the plaintext to hash.
* @returns the stored form `scrypt$N$r$p$<saltB64>$<hashB64>`.
*/
async function hashPassword(password) {
	const salt = randomBytes(16);
	const derived = await scrypt$1(password, salt, KEY_LENGTH, {
		N: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P
	});
	return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${derived.toString("base64")}`;
}
/**
* Verify one plaintext against a stored hash. A malformed stored form fails
* closed (false) rather than throwing — a corrupt record must not become a
* 500 on the login path.
* @param password - the plaintext to check.
* @param stored - the stored `scrypt$…` form.
* @returns whether the password matches.
*/
async function verifyPassword(password, stored) {
	const parts = stored.split("$");
	if (parts.length !== 6 || parts[0] !== "scrypt") return false;
	const N = Number(parts[1]);
	const r = Number(parts[2]);
	const p = Number(parts[3]);
	const saltText = parts[4];
	const hashText = parts[5];
	if (saltText === void 0 || hashText === void 0) return false;
	if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N <= 0 || r <= 0 || p <= 0) return false;
	const salt = Buffer.from(saltText, "base64");
	const expected = Buffer.from(hashText, "base64");
	if (salt.length === 0 || expected.length === 0) return false;
	try {
		return timingSafeEqual(await scrypt$1(password, salt, expected.length, {
			N,
			r,
			p
		}), expected);
	} catch {
		return false;
	}
}
//#endregion
//#region lib/types/admin.js
/**
* The typed administration failure. Wire views and failure codes live in
* `./types.ts` (client-safe); this module carries the runtime error class.
* @module @duiba/dsh-host-auth-local/src/admin
*/
/** A typed administration failure with a stable wire code. */
var AdminError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "AdminError";
	}
};
/** Seven idle days, thirty absolute days. */
const Config = z$1.object({
	sessionIdleSeconds: z$1.natural().default(10080 * 60),
	sessionAbsoluteSeconds: z$1.natural().default(720 * 60 * 60),
	bootstrapAdminPassword: z$1.string().role("secret")
});
//#endregion
//#region lib/types/service.js
/**
* The local-accounts auth provider: owns the `auth` storage domain (users,
* roles, groups, login sessions), resolves cookie tokens into principals,
* and seeds the bootstrap admin. HTTP mounting (login routes, transport
* middleware) lives in `./http.ts`; this service is transport-free so the
* seam stays provider-swappable.
* @module @duiba/dsh-host-auth-local/src/service
*/
/** Login failures before one key locks, and the lock duration. Fixed: brute-force thresholds are security invariants. */
const LOGIN_FAILURES_BEFORE_LOCK = 10;
const LOGIN_LOCK_MS = 15 * 6e4;
/** How much idle time must pass before `lastSeenAt` is rewritten (write-throttle). */
const TOUCH_THRESHOLD_MS = 60 * 6e4;
/** Built-in role ids: stable record keys, not generated uuids. */
const ADMIN_ROLE_ID = "admin";
const MEMBER_ROLE_ID = "member";
function nowIso() {
	return (/* @__PURE__ */ new Date()).toISOString();
}
function sha256Hex(token) {
	return createHash("sha256").update(token).digest("hex");
}
/**
* The local `ctx.auth` provider. Singleton per process: exactly one writer
* owns the `auth` domain (the storage-domain single-open rule).
*/
var LocalAuthService = class LocalAuthService extends AuthService {
	config;
	static inject = ["storageDomain"];
	domain;
	users;
	roles;
	groups;
	authSessions;
	loginBuckets = /* @__PURE__ */ new Map();
	pendingUsernames = new Set();
	sweeper;
	/**
	* Bootstrap-seeding settlement, created in the constructor so consumers
	* capturing the instance at provide time (before init assigns the domain
	* tables) still await full readiness.
	*/
	settleReady;
	ready;
	/** True only after the account domain has opened and seeded successfully. */
	seeded = false;
	constructor(ctx, config) {
		super(ctx, "auth");
		this.config = config;
		/**
		 * Effective last-activity per session hash, kept in memory so the
		 * idle clock never lags the persistence write-throttle: a session
		 * active within `sessionIdleSeconds` is never idle-expired, even
		 * when its stored `lastSeenAt` is older than the throttle window.
		 */
		this.lastActivity = /* @__PURE__ */ new Map();
		this.ready = new Promise((resolve) => {
			this.settleReady = resolve;
		});
	}
	/**
	* Open the domain, start the expiry sweeper, and kick off bootstrap
	* seeding off the activation critical path. Seeding runs scrypt and domain
	* writes whose latency must not delay the `auth` service becoming visible:
	* the enterprise composition pins the webserver row on `auth`, and the
	* boot activation audit fails a tree whose provider is still mid-init.
	* `ready` captures the seeding promise; every credential-reading entry
	* point awaits it, so a login racing the seed observes either a complete
	* users table or a typed failure — never a half-seeded domain.
	*/
	async [Service.init]() {
		this.domain = await this.ctx.storageDomain.open(authDomainSpec);
		this.ctx.effect(() => () => {
			this.domain.close();
		}, "auth-local.domainClose");
		this.users = this.domain.table("users");
		this.roles = this.domain.table("roles");
		this.groups = this.domain.table("groups");
		this.authSessions = this.domain.table("login_sessions");
		this.seedBootstrapAdmin().then(() => {
			this.seeded = true;
		}, () => {
			// A storage error may contain the record being persisted. Never log it.
			this.ctx.logger.error("auth-local: bootstrap unavailable; check storage and DSH_BOOTSTRAP_ADMIN_PASSWORD");
		}).finally(this.settleReady);
		this.sweeper = setInterval(() => {
			this.sweepExpired();
		}, 60 * 6e4);
		this.sweeper.unref();
		this.ctx.effect(() => () => {
			if (this.sweeper !== void 0) clearInterval(this.sweeper);
			this.loginBuckets.clear();
		}, "auth-local.sweeper");
	}
	/**
	* Resolve a session cookie token into its principal. Unknown, expired, or
	* revoked tokens, and tokens of deleted or disabled users, all resolve
	* `undefined` — admission fails closed.
	* @param token - the raw cookie token value.
	* @returns the principal, or `undefined`.
	*/
	async resolveToken(token) {
		await this.ready;
		return this.resolveTokenSync(token);
	}
	/**
	* Synchronous session resolution over the seeded state. Used by the
	* carrier's webserver/authorize listener, which must decide synchronously.
	* Returns `undefined` before seeding completes — the carrier fails closed
	* (401) in that window, matching resolveToken's unknown-token behavior.
	* @param token - the raw cookie token value.
	* @returns the principal, or `undefined`.
	*/
	resolveTokenSync(token) {
		return this.resolveSessionHash(sha256Hex(token), true);
	}
	/** Retain only the digest; outbound stream traffic is not login activity. */
	streamPrincipalReader(token) {
		const hash = sha256Hex(token);
		return () => this.resolveSessionHash(hash, false);
	}
	resolveSessionHash(hash, touch) {
		if (!this.seeded) return void 0;
		const record = this.authSessions.get(hash);
		if (record === void 0) return void 0;
		const now = Date.now();
		if (Date.parse(record.expiresAt) <= now) return void 0;
		const idleMs = this.config.sessionIdleSeconds * 1e3;
		// Effective activity is the in-memory stamp when known, else the
		// persisted `lastSeenAt`; the write-throttle never delays the idle clock.
		const seen = this.lastActivity.get(hash) ?? Date.parse(record.lastSeenAt);
		if (now - seen > idleMs) return void 0;
		const user = this.users.get(record.userId);
		if (user === void 0 || user.disabled) return void 0;
		if (touch) {
			this.lastActivity.set(hash, now);
			this.maybeTouch(hash, record, now);
		}
		return this.principalOf(record.userId, user);
	}
	/**
	* Verify credentials and mint one login session.
	* @param username - the claimed login name.
	* @param password - the claimed plaintext password.
	* @param remoteAddress - rate-limit key component.
	* @returns the minted session, or a typed failure.
	*/
	async login(username, password, remoteAddress) {
		await this.ready;
		if (!this.seeded) return { ok: false, code: "unavailable" };
		const key = `${username}@${remoteAddress}`;
		const bucket = this.loginBuckets.get(key);
		const now = Date.now();
		if (bucket !== void 0 && bucket.lockedUntil > now) return {
			ok: false,
			code: "rate-limited"
		};
		const found = this.findByUsername(username);
		if (!found || found.record.disabled || !await verifyPassword(password, found.record.passwordHash) ||
			this.users.get(found.userId)?.passwordHash !== found.record.passwordHash) {
			this.recordFailure(key, bucket, now);
			return {
				ok: false,
				code: "invalid-credentials"
			};
		}
		if (bucket !== void 0) this.loginBuckets.delete(key);
		const token = randomBytes(32).toString("base64url");
		const expiresAtMs = now + this.config.sessionAbsoluteSeconds * 1e3;
		const stamp = nowIso();
		const expiresAt = new Date(expiresAtMs).toISOString();
		const tokenHash = sha256Hex(token);
		await this.authSessions.put(tokenHash, {
			userId: found.userId,
			createdAt: stamp,
			lastSeenAt: stamp,
			expiresAt
		});
		// A reset or disable may have completed during verification or storage.
		const current = this.users.get(found.userId);
		if (!current || current.disabled || current.passwordHash !== found.record.passwordHash) {
			await this.authSessions.delete(tokenHash);
			return { ok: false, code: "invalid-credentials" };
		}
		this.lastActivity.set(tokenHash, now);
		return {
			ok: true,
			token,
			expiresAt,
			maxAgeSeconds: Math.min(this.config.sessionIdleSeconds, this.config.sessionAbsoluteSeconds),
			principal: this.principalOf(found.userId, current)
		};
	}
	/**
	* Revoke one session by its raw token. Unknown tokens succeed silently —
	* logout is idempotent.
	* @param token - the raw cookie token value.
	*/
	async logout(token) {
		const hash = sha256Hex(token);
		const record = this.authSessions.get(hash);
		await this.authSessions.delete(hash);
		this.lastActivity.delete(hash);
		if (record !== void 0) this.notifySessionsRevoked(record.userId);
	}
	/**
	* List every user as management surfaces display them.
	* @returns user views without credential material, newest first.
	*/
	listUsers() {
		return [...this.users.entries()].map(([userId, record]) => this.userView(userId, record)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}
	/**
	* Reserve the exact login name across hashing and storage. The domain
	* serializes writes, not the preceding uniqueness check.
	* @param username - the unique login name.
	* @param displayName - the name shown in browser surfaces.
	* @param password - the initial plaintext password, stored only as a hash.
	* @param roles - the complete initial role-id set.
	* @returns the created user without credential material.
	*/
	async createUser(username, displayName, password, roles) {
		if (username.trim() === "") throw new AdminError("empty-name", "Username must not be empty.");
		if (!LocalAuthService.acceptablePassword(password)) throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		this.requireRoles(roles);
		if (roles.includes(ADMIN_ROLE_ID)) throw new AdminError("single-admin", "The system administrator account already exists.");
		if (this.pendingUsernames.has(username) || this.findByUsername(username) !== void 0) throw new AdminError("username-exists", `Username "${username}" is already taken.`);
		this.pendingUsernames.add(username);
		try {
			const userId = newUserId();
			const stamp = nowIso();
			await this.users.put(userId, {
				username,
				displayName,
				passwordHash: await hashPassword(password),
				roles,
				disabled: false,
				createdAt: stamp,
				updatedAt: stamp
			});
			return this.userView(userId, this.requireUser(userId));
		} finally {
			this.pendingUsernames.delete(username);
		}
	}
	/**
	* Update one user's profile, roles, or enabled state. Self-targeting
	* disablement and stripping the last user-management capability are both
	* refused, so an administrator cannot lock the deployment out.
	* @param userId - the target user id.
	* @param patch - fields to replace; omitted fields remain unchanged.
	* @param actorUserId - the administrator performing the mutation.
	* @returns the updated user view.
	*/
	async updateUser(userId, patch, actorUserId) {
		const current = this.requireUser(userId);
		if (patch.roles !== void 0) this.requireRoles(patch.roles);
		if (patch.roles?.includes(ADMIN_ROLE_ID) === true && !current.roles.includes(ADMIN_ROLE_ID)) throw new AdminError("single-admin", "The system administrator account already exists.");
		if (current.roles.includes(ADMIN_ROLE_ID) && patch.roles !== void 0 && !patch.roles.includes(ADMIN_ROLE_ID)) throw new AdminError("last-admin", "The system administrator role cannot be removed.");
		if (userId === actorUserId && patch.disabled === true) throw new AdminError("self-target", "An administrator cannot disable their own account.");
		const nextDisabled = patch.disabled ?? current.disabled;
		const nextRoles = patch.roles ?? current.roles;
		const wasManager = this.isManager(current);
		const willBeManager = this.isManager({
			...current,
			roles: nextRoles,
			disabled: nextDisabled
		});
		if (wasManager && !willBeManager) this.assertNotLastManager(userId, current);
		// Never write back a stale password hash over a queued reset.
		const record = await this.users.update(userId, (latest) => ({
			...latest,
			displayName: patch.displayName ?? latest.displayName,
			roles: patch.roles ?? latest.roles,
			disabled: patch.disabled ?? latest.disabled,
			updatedAt: nowIso()
		}));
		if (nextDisabled && !current.disabled) await this.revokeUserSessions(userId);
		return this.userView(userId, record);
	}
	/**
	* Reset one user's password. Administrators reset others; an actor's own
	* password goes through {@link changeOwnPassword} (which verifies the
	* current one), so this path refuses self-targets. All of the target's
	* sessions are revoked.
	* @param userId - the target user id.
	* @param password - the replacement plaintext password, stored only as a hash.
	* @param actorUserId - the administrator performing the reset.
	*/
	async setUserPassword(userId, password, actorUserId) {
		if (userId === actorUserId) throw new AdminError("self-target", "Use change-own-password to update your own password.");
		this.requireUser(userId);
		if (!LocalAuthService.acceptablePassword(password)) throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		const passwordHash = await hashPassword(password);
		await this.users.update(userId, (record) => ({
			...record,
			passwordHash,
			updatedAt: nowIso()
		}));
		await this.revokeUserSessions(userId);
	}
	/**
	* Delete one user, revoke their sessions, and drop them from every group.
	* @param userId - the target user id.
	* @param actorUserId - the administrator performing the deletion.
	*/
	async deleteUser(userId, actorUserId) {
		if (userId === actorUserId) throw new AdminError("self-target", "An administrator cannot delete their own account.");
		const current = this.requireUser(userId);
		this.assertNotLastManager(userId, current);
		for (const [, group] of this.groups.entries()) {
			if (group.ownerId === userId) throw new AdminError("owner-member", `User owns group "${group.name}"; delete or transfer the group first.`);
		}
		// End the login before membership changes could signal a group-only
		// reload (4003) while the account is being deleted.
		if (!current.disabled) await this.users.update(userId, (record) => ({ ...record, disabled: true, updatedAt: nowIso() }));
		for (const [groupId, group] of this.groups.entries()) {
			if (!group.memberIds.includes(userId)) continue;
			const memberIds = group.memberIds.filter((id) => id !== userId);
			await this.groups.put(groupId, {
				...group,
				memberIds,
				updatedAt: nowIso()
			});
		}
		await this.revokeUserSessions(userId);
		await this.users.delete(userId);
	}
	/**
	* Change the acting user's own password: verifies the current one first,
	* then revokes every session of that user. The current session is revoked
	* too — the RPC layer cannot see the raw cookie, and a password change
	* ending every session (current included) is the fail-safe shape; the
	* client lands on the login page and signs in with the new password.
	* @param current - the current plaintext password for verification.
	* @param next - the replacement plaintext password, stored only as a hash.
	* @param actorUserId - the user changing their own password.
	*/
	async changeOwnPassword(current, next, actorUserId) {
		const verified = this.requireUser(actorUserId).passwordHash;
		if (!await verifyPassword(current, verified)) throw new AdminError("invalid-credentials", "Current password is incorrect.");
		if (!LocalAuthService.acceptablePassword(next)) throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		const passwordHash = await hashPassword(next);
		await this.users.update(actorUserId, (record) => {
			// Check inside the domain's serialized write, not before the hash wait.
			if (record.disabled || record.passwordHash !== verified) throw new AdminError("invalid-credentials", "Current password is incorrect.");
			return { ...record, passwordHash, updatedAt: nowIso() };
		});
		await this.revokeUserSessions(actorUserId);
	}
	/**
	* List every role.
	* @returns built-in and custom role views.
	*/
	listRoles() {
		return [...this.roles.entries()].map(([roleId, record]) => ({
			roleId,
			...viewOfRole(record)
		}));
	}
	/**
	* Create one custom role.
	* @param label - the display label.
	* @param permissions - the complete validated permission set.
	* @returns the created role view.
	*/
	async createRole(label, permissions) {
		if (label.trim() === "") throw new AdminError("empty-name", "Role label must not be empty.");
		this.requirePermissions(permissions);
		if (permissions.includes("admin.access")) throw new AdminError("single-admin", "Only the built-in administrator role may grant administrator identity.");
		const roleId = newRoleId();
		await this.roles.put(roleId, {
			label,
			permissions,
			builtIn: false
		});
		return {
			roleId,
			...viewOfRole(this.requireRole(roleId))
		};
	}
	/**
	* Update one role's label or permissions. Built-in permissions remain fixed.
	* @param roleId - the target role id.
	* @param patch - fields to replace; omitted fields remain unchanged.
	* @returns the updated role view.
	*/
	async updateRole(roleId, patch) {
		const current = this.requireRole(roleId);
		if (patch.permissions !== void 0) this.requirePermissions(patch.permissions);
		if (!this.requireRole(roleId).builtIn && patch.permissions?.includes("admin.access") === true) throw new AdminError("single-admin", "Only the built-in administrator role may grant administrator identity.");
		if (patch.label !== void 0 && patch.label.trim() === "") throw new AdminError("empty-name", "Role label must not be empty.");
		if (current.builtIn && patch.permissions !== void 0) throw new AdminError("builtin-role", "Built-in role permissions are fixed.");
		const record = {
			label: patch.label ?? current.label,
			permissions: patch.permissions ?? current.permissions,
			builtIn: current.builtIn
		};
		await this.roles.put(roleId, record);
		return {
			roleId,
			...viewOfRole(record)
		};
	}
	/**
	* Delete one custom role; built-in and referenced roles are refused.
	* @param roleId - the target role id.
	*/
	async deleteRole(roleId) {
		if (this.requireRole(roleId).builtIn) throw new AdminError("builtin-role", "Built-in roles cannot be deleted.");
		for (const [, record] of this.users.entries()) if (record.roles.includes(roleId)) throw new AdminError("role-in-use", `Role is still assigned to user "${record.username}".`);
		await this.roles.delete(roleId);
	}
	/**
	* List every group for administration.
	* @returns all group views ordered by creation time.
	*/
	listAllGroups() {
		return [...this.groups.entries()].map(([groupId, record]) => viewOfGroup(groupId, record)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}
	/**
	* List groups containing one user.
	* @param userId - the member whose groups to find.
	* @returns matching group views.
	*/
	listGroupsOf(userId) {
		return this.listAllGroups().filter((group) => group.memberIds.includes(userId));
	}
	/**
	* Create one group owned by the creator, who becomes its first member.
	* `group.create` is the permission; ownership (not a permission) is what
	* later authorizes membership management.
	* @param name - the non-empty group name.
	* @param ownerId - the creator and initial member.
	* @returns the created group view.
	*/
	async createGroup(name, ownerId) {
		if (name.trim() === "") throw new AdminError("empty-name", "Group name must not be empty.");
		this.requireUser(ownerId);
		const groupId = newGroupId();
		const stamp = nowIso();
		const record = {
			name,
			ownerId,
			memberIds: [ownerId],
			createdAt: stamp,
			updatedAt: stamp
		};
		await this.groups.put(groupId, record);
		return viewOfGroup(groupId, record);
	}
	/**
	* Rename one group. The group owner or a `group.manage.any` holder may.
	* @param groupId - the target group id.
	* @param name - the replacement non-empty name.
	* @param requester - the acting principal used for authorization.
	* @returns the updated group view.
	*/
	async renameGroup(groupId, name, requester) {
		const group = this.requireGroup(groupId);
		assertGroupManager(group, requester);
		if (name.trim() === "") throw new AdminError("empty-name", "Group name must not be empty.");
		const record = {
			...group,
			name,
			updatedAt: nowIso()
		};
		await this.groups.put(groupId, record);
		return viewOfGroup(groupId, record);
	}
	/**
	* Add one member. The group owner or a `group.manage.any` holder may; the
	* target user must exist.
	* @param groupId - the target group id.
	* @param userId - the existing user to add.
	* @param requester - the acting principal used for authorization.
	* @returns the updated group view.
	*/
	async addMember(groupId, userId, requester) {
		const group = this.requireGroup(groupId);
		assertGroupManager(group, requester);
		this.requireUser(userId);
		if (group.memberIds.includes(userId)) return viewOfGroup(groupId, group);
		const record = {
			...group,
			memberIds: [...group.memberIds, userId],
			updatedAt: nowIso()
		};
		await this.groups.put(groupId, record);
		return viewOfGroup(groupId, record);
	}
	/**
	* Remove one member. The group owner cannot be removed from their own
	* group — delete the group instead; a member may not remove themselves
	* here either (leaving is the dedicated verb and allowed to the owner's
	* members only via their own action, implemented by the gateway calling
	* this with the requester matching the member).
	* @param groupId - the target group id.
	* @param userId - the non-owner member to remove.
	* @param requester - the acting principal used for authorization.
	* @returns the updated group view.
	*/
	async removeMember(groupId, userId, requester) {
		const group = this.requireGroup(groupId);
		assertGroupManager(group, requester);
		if (userId === group.ownerId) throw new AdminError("owner-member", "The group owner cannot be removed; delete the group instead.");
		if (!group.memberIds.includes(userId)) return viewOfGroup(groupId, group);
		const record = {
			...group,
			memberIds: group.memberIds.filter((id) => id !== userId),
			updatedAt: nowIso()
		};
		await this.groups.put(groupId, record);
		return viewOfGroup(groupId, record);
	}
	/**
	* Delete one group after administration authorization.
	* @param groupId - the target group id.
	*/
	async deleteGroup(groupId) {
		this.requireGroup(groupId);
		await this.groups.delete(groupId);
	}
	/**
	* Revoke every login session of one user.
	* @param userId - the user whose sessions to revoke.
	* @returns how many sessions were revoked.
	*/
	async revokeUserSessions(userId) {
		let revoked = 0;
		for (const [hash, record] of this.authSessions.entries()) if (record.userId === userId) {
			await this.authSessions.delete(hash);
			this.lastActivity.delete(hash);
			revoked += 1;
		}
		// Notify even with zero session rows: an administrative revoke (or a
		// disable/delete) must evict cached carrier state and close streams
		// regardless of whether a session record happened to remain.
		this.notifySessionsRevoked(userId);
		return revoked;
	}
	/**
	* Resolve a login name for invitation pickers.
	* @param username - the exact login name.
	* @returns the matching user id, or `undefined`.
	*/
	userIdOf(username) {
		return this.findByUsername(username)?.userId;
	}
	userView(userId, record) {
		return {
			userId,
			username: record.username,
			displayName: record.displayName,
			roles: [...record.roles],
			disabled: record.disabled,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt
		};
	}
	requireUser(userId) {
		const record = this.users.get(userId);
		if (record === void 0) throw new AdminError("missing-user", "No such user.");
		return record;
	}
	requireRole(roleId) {
		const record = this.roles.get(roleId);
		if (record === void 0) throw new AdminError("missing-role", "No such role.");
		return record;
	}
	requireGroup(groupId) {
		const record = this.groups.get(groupId);
		if (record === void 0) throw new AdminError("missing-group", "No such group.");
		return record;
	}
	requireRoles(roleIds) {
		for (const roleId of roleIds) this.requireRole(roleId);
	}
	requirePermissions(permissions) {
		const known = new Set(this.listRoles().flatMap((role) => role.permissions));
		for (const permission of permissions) if (!known.has(permission)) throw new AdminError("invalid-permissions", `Unknown permission "${permission}".`);
	}
	/** Whether one user record currently holds the user-management capability. */
	isManager(record) {
		return this.principalOfPlaceholder(record).includes("users.manage");
	}
	/** Permission union of one record without building a full principal. */
	principalOfPlaceholder(record) {
		const permissions = /* @__PURE__ */ new Set();
		for (const roleId of record.roles) {
			const role = this.roles.get(roleId);
			if (role === void 0) continue;
			for (const permission of role.permissions) permissions.add(permission);
		}
		return [...permissions];
	}
	/**
	* Refuse an operation that would leave no enabled user-management-capable
	* account: count the others first.
	*/
	assertNotLastManager(userId, record) {
		if (!this.isManager(record) || record.disabled) return;
		for (const [otherId, other] of this.users.entries()) {
			if (otherId === userId || other.disabled) continue;
			if (this.isManager(other)) return;
		}
		throw new AdminError("last-admin", "This is the last account with user-management capability; the operation is refused.");
	}
	/**
	* Settlement of bootstrap seeding. Administrative callers (and tests)
	* await this before reading or writing the users table, so a deployment
	* racing its first boot never observes a half-seeded domain.
	* @returns resolution after seeding settled (successfully or logged).
	*/
	whenReady() {
		return this.ready;
	}
	/**
	* Whether a plaintext is acceptable as a password.
	* @param password - the candidate.
	* @returns true when it meets the fixed minimum length.
	*/
	static acceptablePassword(password) {
		return password.length >= 8;
	}
	/**
	* Hash one plaintext for storage in reset and bootstrap paths.
	* @param password - the plaintext password.
	* @returns the encoded scrypt hash.
	*/
	static hash(password) {
		return hashPassword(password);
	}
	/** Materialize the read-side principal of one user record. */
	principalOf(userId, user) {
		const permissions = /* @__PURE__ */ new Set();
		for (const roleId of user.roles) {
			const role = this.roles.get(roleId);
			if (role === void 0) continue;
			for (const permission of role.permissions) permissions.add(permission);
		}
		return {
			userId,
			username: user.username,
			displayName: user.displayName,
			roles: [...user.roles],
			permissions: [...permissions]
		};
	}
	/** Find one user by login name (the write path keeps usernames unique). */
	findByUsername(username) {
		for (const [userId, record] of this.users.entries()) if (record.username === username) return {
			userId,
			record
		};
	}
	recordFailure(key, bucket, now) {
		const next = bucket ?? {
			failures: 0,
			lockedUntil: 0
		};
		next.failures += 1;
		if (next.failures >= LOGIN_FAILURES_BEFORE_LOCK) {
			next.lockedUntil = now + LOGIN_LOCK_MS;
			next.failures = 0;
		}
		this.loginBuckets.set(key, next);
	}
	/** Rewrite `lastSeenAt` at most once per threshold window; admission never awaits it. */
	async maybeTouch(hash, record, now) {
		if (now - Date.parse(record.lastSeenAt) < TOUCH_THRESHOLD_MS) return;
		try {
			await this.authSessions.update(hash, (current) => ({
				...current,
				lastSeenAt: nowIso()
			}));
		} catch {}
	}
	async sweepExpired() {
		const now = Date.now();
		const idleMs = this.config.sessionIdleSeconds * 1e3;
		const expiredUserIds = new Set();
		for (const [hash, record] of this.authSessions.entries()) {
			// Both deadlines end the session: absolute expiry, and idle expiry
			// (resolveTokenSync already refuses these, but the row must go and
			// the cached carrier Peer must die so open streams close).
			const absoluteExpired = Date.parse(record.expiresAt) <= now;
			const seen = this.lastActivity.get(hash) ?? Date.parse(record.lastSeenAt);
			const idleExpired = now - seen > idleMs;
			if (!absoluteExpired && !idleExpired) continue;
			await this.authSessions.delete(hash);
			this.lastActivity.delete(hash);
			expiredUserIds.add(record.userId);
		}
		// Expiry ends the identity's server-side state: evict cached carrier
		// Peers so an open mux stream cannot outlive the session.
		for (const userId of expiredUserIds) this.notifySessionsRevoked(userId);
	}
	/**
	* Seed built-in roles and the first admin exactly once per domain. After
	* the first seeding an empty users table is an operational accident to
	* warn about, never an invitation to re-create an admin.
	*/
	async seedBootstrapAdmin() {
		if (this.roles.get(ADMIN_ROLE_ID) === void 0) await this.roles.put(ADMIN_ROLE_ID, {
			label: "Administrator",
			permissions: [...BUILT_IN_ROLE_PERMISSIONS.admin],
			builtIn: true
		});
		if (this.roles.get(MEMBER_ROLE_ID) === void 0) await this.roles.put(MEMBER_ROLE_ID, {
			label: "Member",
			permissions: [...BUILT_IN_ROLE_PERMISSIONS.member],
			builtIn: true
		});
		if (this.users.size !== 0) return;
		if (this.domain.global.get().seeded) {
			throw new Error("The seeded account domain is empty.");
		}
		const password = this.config.bootstrapAdminPassword;
		if (typeof password !== "string" || !LocalAuthService.acceptablePassword(password.trim())) {
			throw new Error("Bootstrap requires a protected administrator password.");
		}
		const passwordHash = await hashPassword(password);
		const stamp = nowIso();
		await this.users.put(randomBytes(16).toString("hex"), {
			username: "admin",
			displayName: "Administrator",
			passwordHash,
			roles: [ADMIN_ROLE_ID],
			disabled: false,
			createdAt: stamp,
			updatedAt: stamp
		});
		await this.domain.global.set({ seeded: true });
		this.ctx.logger.info("auth-local: bootstrap admin created — username \"admin\"");
	}
};
function newUserId() {
	return `u-${randomBytes(12).toString("hex")}`;
}
function newRoleId() {
	return `r-${randomBytes(12).toString("hex")}`;
}
function newGroupId() {
	return `g-${randomBytes(12).toString("hex")}`;
}
function viewOfRole(record) {
	return {
		label: record.label,
		permissions: [...record.permissions],
		builtIn: record.builtIn
	};
}
function viewOfGroup(groupId, record) {
	return {
		groupId,
		name: record.name,
		ownerId: record.ownerId,
		memberIds: [...record.memberIds],
		createdAt: record.createdAt,
		updatedAt: record.updatedAt
	};
}
/**
* Whether the requester may manage one group: its owner, or any holder of
* `group.manage.any`.
*/
function assertGroupManager(group, requester) {
	if (requester.userId === group.ownerId) return;
	if (requester.permissions.includes("group.manage.any")) return;
	throw new AdminError("not-group-owner", "Only the group owner or an administrator may manage this group.");
}
//#endregion
//#region lib/types/directory.js
/** `ctx.authDirectory` Provider backed by the local account domain. */
/** Local account projection for access-policy Consumers. */
var LocalAuthDirectoryProvider = class extends AuthDirectoryService {
	static inject = ["auth"];
	auth;
	constructor(ctx) {
		super(ctx);
		const auth = ctx.get("auth");
		if (!(auth instanceof LocalAuthService)) throw new Error("host-auth-local: authDirectory requires the local auth Provider");
		this.auth = auth;
	}
	/** Wait for bootstrap seeding before publishing directory reads. */
	async [Service.init]() {
		await this.auth.whenReady();
	}
	/** @inheritdoc */
	listUsers() {
		return this.auth.listUsers().map(({ userId, displayName }) => ({
			userId,
			displayName
		}));
	}
	/** @inheritdoc */
	listGroupsOf(userId) {
		return this.auth.listGroupsOf(userId);
	}
	/** @inheritdoc */
	listAllGroups() {
		return this.auth.listAllGroups();
	}
};
//#endregion
//#region lib/types/remote.js
/**
* Remote gateways over the local auth service: the `authAdmin` namespace
* (users, roles, and every group — permission-gated per method) and the
* `groups` namespace (a member's own group lifecycle). Every method reads
* the request's principal through the auth scope; an unauthenticated call
* fails closed before touching the domain.
* @module @duiba/dsh-host-auth-local/src/remote
*/
var __runInitializers = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
/** Typed rejection carrying a stable wire code for the client surfaces. */
var AccessError = class extends Error {
	constructor(code, message) {
		super(`[${code}] ${message}`);
		this.name = "AccessError";
	}
};
/** The provider under the seam, or a typed rejection when another provider owns it. */
function requireLocal(ctx) {
	const service = ctx.get("auth");
	if (service instanceof LocalAuthService) return service;
	throw new AccessError("wrong-provider", "The mounted auth provider is not the local provider.");
}
/** The authenticated principal of the current request, or fail closed. */
function requirePrincipal(ctx) {
	const principal = ctx.auth.currentPrincipal();
	if (principal === void 0) throw new AccessError("unauthenticated", "Sign in first.");
	return principal;
}
/** Require one permission of the current request. */
function requirePermission(ctx, permission) {
	if (!can(requirePrincipal(ctx), permission)) throw new AccessError("forbidden", `This action requires the "${permission}" permission.`);
}
/** Re-throw an administration failure with its code for the wire. */
function forward(error) {
	if (error instanceof AdminError) throw new AccessError(error.code, error.message);
	throw error;
}
/** Administration surface: users, roles, all groups. */
let AuthAdminGateway = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _users_decorators;
	let _createUser_decorators;
	let _updateUser_decorators;
	let _setUserPassword_decorators;
	let _deleteUser_decorators;
	let _changeOwnPassword_decorators;
	let _roles_decorators;
	let _permissions_decorators;
	let _createRole_decorators;
	let _updateRole_decorators;
	let _deleteRole_decorators;
	let _allGroups_decorators;
	let _deleteGroup_decorators;
	return class AuthAdminGateway extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_users_decorators = [Remote("users")];
			_createUser_decorators = [Remote("createUser")];
			_updateUser_decorators = [Remote("updateUser")];
			_setUserPassword_decorators = [Remote("setUserPassword")];
			_deleteUser_decorators = [Remote("deleteUser")];
			_changeOwnPassword_decorators = [Remote("changeOwnPassword")];
			_roles_decorators = [Remote("roles")];
			_permissions_decorators = [Remote("permissions")];
			_createRole_decorators = [Remote("createRole")];
			_updateRole_decorators = [Remote("updateRole")];
			_deleteRole_decorators = [Remote("deleteRole")];
			_allGroups_decorators = [Remote("allGroups")];
			_deleteGroup_decorators = [Remote("deleteGroup")];
			__esDecorate(this, null, _users_decorators, {
				kind: "method",
				name: "users",
				static: false,
				private: false,
				access: {
					has: (obj) => "users" in obj,
					get: (obj) => obj.users
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _createUser_decorators, {
				kind: "method",
				name: "createUser",
				static: false,
				private: false,
				access: {
					has: (obj) => "createUser" in obj,
					get: (obj) => obj.createUser
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _updateUser_decorators, {
				kind: "method",
				name: "updateUser",
				static: false,
				private: false,
				access: {
					has: (obj) => "updateUser" in obj,
					get: (obj) => obj.updateUser
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _setUserPassword_decorators, {
				kind: "method",
				name: "setUserPassword",
				static: false,
				private: false,
				access: {
					has: (obj) => "setUserPassword" in obj,
					get: (obj) => obj.setUserPassword
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _deleteUser_decorators, {
				kind: "method",
				name: "deleteUser",
				static: false,
				private: false,
				access: {
					has: (obj) => "deleteUser" in obj,
					get: (obj) => obj.deleteUser
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _changeOwnPassword_decorators, {
				kind: "method",
				name: "changeOwnPassword",
				static: false,
				private: false,
				access: {
					has: (obj) => "changeOwnPassword" in obj,
					get: (obj) => obj.changeOwnPassword
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _roles_decorators, {
				kind: "method",
				name: "roles",
				static: false,
				private: false,
				access: {
					has: (obj) => "roles" in obj,
					get: (obj) => obj.roles
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _permissions_decorators, {
				kind: "method",
				name: "permissions",
				static: false,
				private: false,
				access: {
					has: (obj) => "permissions" in obj,
					get: (obj) => obj.permissions
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _createRole_decorators, {
				kind: "method",
				name: "createRole",
				static: false,
				private: false,
				access: {
					has: (obj) => "createRole" in obj,
					get: (obj) => obj.createRole
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _updateRole_decorators, {
				kind: "method",
				name: "updateRole",
				static: false,
				private: false,
				access: {
					has: (obj) => "updateRole" in obj,
					get: (obj) => obj.updateRole
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _deleteRole_decorators, {
				kind: "method",
				name: "deleteRole",
				static: false,
				private: false,
				access: {
					has: (obj) => "deleteRole" in obj,
					get: (obj) => obj.deleteRole
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _allGroups_decorators, {
				kind: "method",
				name: "allGroups",
				static: false,
				private: false,
				access: {
					has: (obj) => "allGroups" in obj,
					get: (obj) => obj.allGroups
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _deleteGroup_decorators, {
				kind: "method",
				name: "deleteGroup",
				static: false,
				private: false,
				access: {
					has: (obj) => "deleteGroup" in obj,
					get: (obj) => obj.deleteGroup
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		static inject = ["auth"];
		constructor(ctx) {
			super(ctx, "authAdmin");
			__runInitializers(this, _instanceExtraInitializers);
		}
		/**
		* List every user without credential material.
		* @returns the administration views after `users.manage` authorization.
		*/
		users() {
			requirePermission(this.ctx, "users.manage");
			return requireLocal(this.ctx).listUsers();
		}
		/**
		* Create one user with an initial password and roles.
		* @param username - the unique login name.
		* @param displayName - the name shown in browser surfaces.
		* @param password - the initial plaintext password, never returned.
		* @param roles - the complete initial role-id set.
		* @returns the created user without credential material.
		*/
		async createUser(username, displayName, password, roles) {
			requirePermission(this.ctx, "users.manage");
			try {
				return await requireLocal(this.ctx).createUser(username, displayName, password, roles);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Update one user's display name, roles, or enabled state.
		* @param userId - the target user id.
		* @param patch - fields to replace; omitted fields remain unchanged.
		* @returns the updated user view.
		*/
		async updateUser(userId, patch) {
			requirePermission(this.ctx, "users.manage");
			const next = {};
			if (patch.displayName !== void 0) next.displayName = patch.displayName;
			if (patch.roles !== void 0) next.roles = [...patch.roles];
			if (patch.disabled !== void 0) next.disabled = patch.disabled;
			try {
				return await requireLocal(this.ctx).updateUser(userId, next, requirePrincipal(this.ctx).userId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Reset another user's password and revoke all of their login sessions.
		* @param userId - the target user id; self-targeting is rejected.
		* @param password - the replacement plaintext password, never returned.
		*/
		async setUserPassword(userId, password) {
			requirePermission(this.ctx, "users.manage");
			try {
				await requireLocal(this.ctx).setUserPassword(userId, password, requirePrincipal(this.ctx).userId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Delete another user after revoking sessions and removing memberships.
		* @param userId - the target user id; self-targeting is rejected.
		*/
		async deleteUser(userId) {
			requirePermission(this.ctx, "users.manage");
			try {
				await requireLocal(this.ctx).deleteUser(userId, requirePrincipal(this.ctx).userId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Change the acting user's password and revoke every login session.
		* @param current - the current plaintext password for verification.
		* @param next - the replacement plaintext password, never returned.
		*/
		async changeOwnPassword(current, next) {
			const principal = requirePrincipal(this.ctx);
			try {
				await requireLocal(this.ctx).changeOwnPassword(current, next, principal.userId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* List every role.
		* @returns built-in and custom role views.
		*/
		roles() {
			requirePermission(this.ctx, "users.manage");
			return requireLocal(this.ctx).listRoles();
		}
		/**
		* List every permission accepted by role mutations.
		* @returns the closed permission identifier catalog.
		*/
		permissions() {
			requirePermission(this.ctx, "roles.manage");
			return [...PERMISSIONS];
		}
		/**
		* Create one custom role.
		* @param label - the display label.
		* @param permissions - the complete permission set.
		* @returns the created role view.
		*/
		async createRole(label, permissions) {
			requirePermission(this.ctx, "roles.manage");
			try {
				return await requireLocal(this.ctx).createRole(label, permissions);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Update one role's label or permissions.
		* @param roleId - the target role id.
		* @param patch - fields to replace; omitted fields remain unchanged.
		* @returns the updated role view.
		*/
		async updateRole(roleId, patch) {
			requirePermission(this.ctx, "roles.manage");
			const next = {};
			if (patch.label !== void 0) next.label = patch.label;
			if (patch.permissions !== void 0) next.permissions = [...patch.permissions];
			try {
				return await requireLocal(this.ctx).updateRole(roleId, next);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Delete one unreferenced custom role.
		* @param roleId - the target role id; built-in roles are rejected.
		*/
		async deleteRole(roleId) {
			requirePermission(this.ctx, "roles.manage");
			try {
				await requireLocal(this.ctx).deleteRole(roleId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* List every group for administration.
		* @returns all group views after `group.manage.any` authorization.
		*/
		allGroups() {
			requirePermission(this.ctx, "group.manage.any");
			return requireLocal(this.ctx).listAllGroups();
		}
		/**
		* Delete one group after administrator authorization.
		* @param groupId - the target group id.
		*/
		async deleteGroup(groupId) {
			requirePermission(this.ctx, "group.manage.any");
			await requireLocal(this.ctx).deleteGroup(groupId);
		}
	};
})();
/** A member's own group lifecycle. */
let GroupsGateway = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _myGroups_decorators;
	let _createGroup_decorators;
	let _renameGroup_decorators;
	let _addMember_decorators;
	let _removeMember_decorators;
	return class GroupsGateway extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_myGroups_decorators = [Remote("myGroups")];
			_createGroup_decorators = [Remote("createGroup")];
			_renameGroup_decorators = [Remote("renameGroup")];
			_addMember_decorators = [Remote("addMember")];
			_removeMember_decorators = [Remote("removeMember")];
			__esDecorate(this, null, _myGroups_decorators, {
				kind: "method",
				name: "myGroups",
				static: false,
				private: false,
				access: {
					has: (obj) => "myGroups" in obj,
					get: (obj) => obj.myGroups
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _createGroup_decorators, {
				kind: "method",
				name: "createGroup",
				static: false,
				private: false,
				access: {
					has: (obj) => "createGroup" in obj,
					get: (obj) => obj.createGroup
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _renameGroup_decorators, {
				kind: "method",
				name: "renameGroup",
				static: false,
				private: false,
				access: {
					has: (obj) => "renameGroup" in obj,
					get: (obj) => obj.renameGroup
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _addMember_decorators, {
				kind: "method",
				name: "addMember",
				static: false,
				private: false,
				access: {
					has: (obj) => "addMember" in obj,
					get: (obj) => obj.addMember
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _removeMember_decorators, {
				kind: "method",
				name: "removeMember",
				static: false,
				private: false,
				access: {
					has: (obj) => "removeMember" in obj,
					get: (obj) => obj.removeMember
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		static inject = ["auth"];
		constructor(ctx) {
			super(ctx, "authGroups");
			__runInitializers(this, _instanceExtraInitializers);
		}
		/**
		* List groups containing the acting user.
		* @returns the acting user's group views.
		*/
		myGroups() {
			const principal = requirePrincipal(this.ctx);
			return requireLocal(this.ctx).listGroupsOf(principal.userId);
		}
		/**
		* Create one group owned by the acting user.
		* @param name - the non-empty group name.
		* @returns the created group with the owner as its first member.
		*/
		async createGroup(name) {
			const principal = requirePrincipal(this.ctx);
			requirePermission(this.ctx, "group.create");
			try {
				return await requireLocal(this.ctx).createGroup(name, principal.userId);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Rename a group managed by its owner or an administrator.
		* @param groupId - the target group id.
		* @param name - the replacement non-empty name.
		* @returns the updated group view.
		*/
		async renameGroup(groupId, name) {
			const principal = requirePrincipal(this.ctx);
			try {
				return await requireLocal(this.ctx).renameGroup(groupId, name, principal);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Add one user to a group managed by the actor.
		* @param groupId - the target group id.
		* @param username - the existing user's login name.
		* @returns the updated group view.
		*/
		async addMember(groupId, username) {
			const principal = requirePrincipal(this.ctx);
			const service = requireLocal(this.ctx);
			const userId = service.userIdOf(username);
			if (userId === void 0) throw new AccessError("missing-user", `No user named "${username}".`);
			try {
				return await service.addMember(groupId, userId, principal);
			} catch (error) {
				forward(error);
			}
		}
		/**
		* Remove one non-owner member from a group managed by the actor.
		* @param groupId - the target group id.
		* @param username - the existing member's login name.
		* @returns the updated group view.
		*/
		async removeMember(groupId, username) {
			const principal = requirePrincipal(this.ctx);
			const service = requireLocal(this.ctx);
			const userId = service.userIdOf(username);
			if (userId === void 0) throw new AccessError("missing-user", `No user named "${username}".`);
			try {
				return await service.removeMember(groupId, userId, principal);
			} catch (error) {
				forward(error);
			}
		}
	};
})();
//#endregion
//#region lib/types/cookie.js
/** The one cookie carrying the login-session token. */
const AUTH_COOKIE_NAME = "dsh_session";
/**
* Parse a `cookie` header into its pairs. Duplicate names keep the first
* occurrence (RFC 6265 servers send one; a hostile duplicate cannot shadow
* the real value this way).
* @param header - the raw `cookie` header value, if present.
* @param name - the cookie name to find.
* @returns the first cookie by name.
*/
function readCookie(header, name) {
	if (header === void 0) return void 0;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		if (part.slice(0, eq).trim() !== name) continue;
		return part.slice(eq + 1).trim();
	}
}
/** Plain HTTP is opt-in only for a verified local development socket. */
function buildSessionCookie(token, maxAgeSeconds, secure = true) {
	return `${AUTH_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}
function buildClearCookie(secure = true) {
	return buildSessionCookie("", 0, secure);
}
//#endregion
//#region lib/types/login-page.js
/** Self-contained login document served before the Web application is available. */
/**
* Render the login document without external assets.
* @param error - optional failure message from a rejected attempt.
* @returns complete HTML text.
*/
function renderLoginPage(error) {
	const notice = escapeHtml(error ?? "");
	return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>登录 · DeepSeek Harness</title>
<style>
  :root {
    color-scheme: light dark;
    --page: #f7f8fa;
    --card: #ffffff;
    --field: #ffffff;
    --text: #17181c;
    --secondary: #626872;
    --muted: #9298a2;
    --border: #e5e7eb;
    --hover: #f1f3f5;
    --brand: #4d6bfe;
    --brand-hover: #4059d9;
    --error: #d84a4a;
    --error-bg: #fff2f2;
    --shadow: 0 16px 48px rgba(20, 25, 38, .08);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--page);
    color: var(--text);
    font-family: "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  .shell {
    width: min(100%, 420px);
  }
  .brand {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-bottom: 24px;
    color: var(--text);
    font-size: 18px;
    font-weight: 650;
    letter-spacing: 0;
  }
  .mark {
    display: grid;
    width: 30px;
    height: 30px;
    place-items: center;
    border-radius: 9px;
    background: var(--text);
    color: var(--card);
    font-size: 14px;
    font-weight: 700;
  }
  .edition {
    padding: 2px 6px;
    border: 1px solid var(--border);
    border-radius: 5px;
    color: var(--secondary);
    font-size: 9px;
    font-weight: 600;
    line-height: 14px;
  }
  .card {
    padding: 32px;
    border: 1px solid var(--border);
    border-radius: 24px;
    background: var(--card);
    box-shadow: var(--shadow);
  }
  h1 {
    margin: 0;
    font-size: 22px;
    line-height: 30px;
    font-weight: 600;
    letter-spacing: 0;
  }
  .sub {
    margin: 6px 0 26px;
    color: var(--secondary);
    font-size: 13px;
    line-height: 20px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-top: 16px;
    color: var(--secondary);
    font-size: 13px;
    font-weight: 500;
  }
  input {
    width: 100%;
    height: 42px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    outline: none;
    background: var(--field);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    transition: border-color .16s, box-shadow .16s;
  }
  input:hover { border-color: #cdd1d8; }
  input:focus {
    border-color: var(--brand);
    box-shadow: 0 0 0 3px rgba(77, 107, 254, .12);
  }
  .error {
    margin: 16px 0 0;
    padding: 9px 11px;
    border-radius: 9px;
    background: var(--error-bg);
    color: var(--error);
    font-size: 12px;
    line-height: 18px;
  }
  .error[hidden] { display: none; }
  button {
    width: 100%;
    height: 42px;
    margin-top: 24px;
    border: none;
    border-radius: 10px;
    background: var(--brand);
    color: #fff;
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    transition: background .16s, transform .16s;
  }
  button:hover:not(:disabled) { background: var(--brand-hover); }
  button:active:not(:disabled) { transform: translateY(1px); }
  button:disabled { opacity: .62; cursor: default; }
  .foot {
    margin: 18px 0 0;
    color: var(--muted);
    font-size: 11px;
    line-height: 18px;
    text-align: center;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --page: #121419;
      --card: #1b1e24;
      --field: #15181d;
      --text: #eef0f4;
      --secondary: #b2b7c0;
      --muted: #767d89;
      --border: #30343c;
      --hover: #262a31;
      --brand-hover: #6d84ff;
      --error: #ff8d8d;
      --error-bg: #382326;
      --shadow: 0 20px 56px rgba(0, 0, 0, .28);
    }
  }
  @media (max-width: 480px) {
    body { padding: 18px; align-items: center; }
    .brand { margin-bottom: 18px; }
    .card { padding: 26px 22px; border-radius: 20px; }
  }
</style>
</head>
<body>
  <main class="shell">
    <div class="brand" aria-label="DeepSeek Harness Enterprise">
      <span class="mark">D</span>
      <span>deepseek harness</span>
      <span class="edition">ENTERPRISE</span>
    </div>
    <section class="card" aria-labelledby="title">
      <h1 id="title">欢迎回来</h1>
      <p class="sub">登录你的企业账户以继续使用 Harness</p>
      <form id="form" method="post" action="/login">
        <label for="username">用户名
          <input id="username" name="username" autocomplete="username" required autofocus>
        </label>
        <label for="password">密码
          <input id="password" name="password" type="password" autocomplete="current-password" required>
        </label>
        <p class="error" id="error" role="alert" aria-live="polite"${notice === "" ? " hidden" : ""}>${notice}</p>
        <button type="submit" id="submit">登录</button>
      </form>
      <p class="foot">账户访问权限由企业管理员配置</p>
    </section>
  </main>
<script>
  document.getElementById('form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = document.getElementById('submit')
    const error = document.getElementById('error')
    button.disabled = true
    button.textContent = '正在登录…'
    error.hidden = true
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('username').value,
          password: document.getElementById('password').value,
        }),
      })
      const body = await response.json().catch(() => ({}))
      if (response.status === 200 && body.authenticated === true) {
        try {
          const channel = new BroadcastChannel('dsh-enterprise-auth')
          try { channel.postMessage('changed') } finally { channel.close() }
        } catch {}
        location.replace('/')
        return
      }
      error.textContent = body.message || '登录失败，请稍后重试。'
      error.hidden = false
    } catch {
      error.textContent = '无法连接到服务，请稍后重试。'
      error.hidden = false
    } finally {
      button.disabled = false
      button.textContent = '登录'
    }
  })
<\/script>
</body>
</html>
`;
}
/** Escape one text node for inline HTML. */
function escapeHtml(text) {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;").replaceAll("'", "&#39;");
}
//#endregion
//#region lib/types/http.js
/**
* The auth HTTP surface: the self-serve `/api/auth/*` endpoints and the
* `/login` page. The transport admission fence itself (unauthenticated `/api`
* requests answered 401, upgrade sockets without a principal rejected,
* request-scoped principals around RPC dispatch) lives in the enterprise
* connection carrier; this package owns only its own routes, so the
* composition — not this package — orders startup.
* @module @duiba/dsh-host-auth-local/src/http
*/
/** The self-serve API prefix; a longer prefix than `/api`, so it claims its subtree first. */
const AUTH_API_PREFIX = "/api/auth";
/** Largest accepted login body. */
const MAX_LOGIN_BODY_BYTES = 4096;
/**
* Mount the whole HTTP surface. Registers the `/api/auth` prefix route and
* the `/login` page route; every registration is an effect under the calling
* fiber.
* @param ctx - context carrying `webServer` and the `auth` service.
* @param service - the local auth service instance.
* @returns the disposer removing every registration.
*/
function mountAuthHttp(ctx, service) {
	// rc.1's WebServer defaults every route to `auth: 'required'` and admits
	// through webserver/authorize before the handler runs; without an explicit
	// anonymous policy the admission layer would 401 these routes before the
	// credential check or login page ever runs. Both handlers keep their own
	// loopback authority fence even when the web profile trusts another host.
	function handler(page) {
		return async (req, res) => {
			res.setHeader("Cache-Control", "private, no-store");
			if (page && req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405, { Allow: "GET, HEAD" });
				res.end();
				return;
			}
			if (!isSessionTransport(req, [])) {
				sendJson(res, 403, {
					code: "forbidden",
					message: "Request origin is not trusted."
				});
				return;
			}
			try {
				return await withRequestPrincipal(service, req, () => page
					? handleLoginPage(req, res, service)
					: handleAuthApi(req, res, service, ctx));
			} catch {
				if (res.headersSent) return res.destroy();
				res.writeHead(503, { "content-type": "application/json" });
				res.end(req.method === "HEAD" ? undefined : JSON.stringify({ code: "unavailable", message: "Authentication unavailable." }));
			}
		};
	}
	const disposeApi = ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: AUTH_API_PREFIX,
		auth: "anonymous",
		handler: handler(false)
	}), "auth-local: /api/auth route");
	const disposeLoginPage = ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/login",
		auth: "anonymous",
		handler: handler(true)
	}), "auth-local: /login route");
	return () => {
		disposeLoginPage();
		disposeApi();
	};
}
/**
* Run one route handler inside the request's principal scope when the cookie
* carries a valid session, so `currentPrincipal()` observes the caller.
* Unauthenticated requests run unscoped — exactly the state the handlers
* must then report.
*/
async function withRequestPrincipal(service, req, fn) {
	const principal = await principalOfRequest(service, req);
	return principal === void 0 ? fn() : service.withPrincipal(principal, fn);
}
/** Resolve the request's cookie into a principal, when it carries a valid one. */
async function principalOfRequest(service, req) {
	const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME);
	if (token === void 0) return void 0;
	return service.resolveToken(token);
}
/** Serve the `/api/auth` subtree: `login`, `logout`, `session`. */
async function handleAuthApi(req, res, service, ctx) {
	/* v8 ignore next -- `?? '/'` arm: node:http always sets url on server requests. */
	const pathname = new URL(req.url ?? "/", "http://x").pathname;
	if (pathname === "/api/auth/login" && req.method === "POST") {
		const body = await readJsonBody(req, res);
		if (body === void 0) return;
		const username = typeof body === "object" && body !== null ? body.username : void 0;
		const password = typeof body === "object" && body !== null ? body.password : void 0;
		if (typeof username !== "string" || typeof password !== "string") {
			sendJson(res, 400, {
				code: "invalid-request",
				message: "username and password are required."
			});
			return;
		}
		const remoteAddress = req.socket.remoteAddress ?? "unknown";
		const outcome = await service.login(username, password, remoteAddress);
		if (!outcome.ok) {
			if (outcome.code === "unavailable") return sendJson(res, 503, { code: "unavailable", message: "Authentication unavailable." });
			sendJson(res, outcome.code === "rate-limited" ? 429 : 401, {
				code: outcome.code,
				message: outcome.code === "rate-limited" ? "Too many failed attempts. Try again later." : "Invalid username or password."
			});
			return;
		}
		res.writeHead(200, {
			"content-type": "application/json",
			"set-cookie": buildSessionCookie(outcome.token, outcome.maxAgeSeconds, req.socket.encrypted === true)
		});
		res.end(JSON.stringify({
			authenticated: true,
			principal: outcome.principal,
			expiresAt: outcome.expiresAt
		}));
		return;
	}
	if (pathname === "/api/auth/logout" && req.method === "POST") {
		const token = readCookie(req.headers.cookie, AUTH_COOKIE_NAME);
		if (token !== void 0) await service.logout(token);
		res.writeHead(200, {
			"content-type": "application/json",
			"set-cookie": buildClearCookie(req.socket.encrypted === true)
		});
		res.end(JSON.stringify({ authenticated: false }));
		return;
	}
	if (pathname === "/api/auth/session" && req.method === "GET") {
		const principal = service.currentPrincipal();
		if (principal?.roles.includes(ADMIN_ROLE_ID)) {
			const access = ctx.get("sessionAccess");
			if (access) {
				const groups = access.workspaceScopes(principal).map(scope => scope.scopeId).filter(id => id !== "personal").sort();
				res.setHeader("X-DSH-Audit-Scopes", sha256Hex(JSON.stringify(groups)));
			}
		}
		sendJson(res, 200, principal === void 0 ? { authenticated: false } : {
			authenticated: true,
			principal
		});
		return;
	}
	if (pathname === "/api/auth/login" || pathname === "/api/auth/logout" || pathname === "/api/auth/session") {
		sendJson(res, 405, {
			code: "method-not-allowed",
			message: "Unsupported method for this endpoint."
		});
		return;
	}
	sendJson(res, 404, {
		code: "not-found",
		message: "Unknown auth endpoint."
	});
}
/** Serve the `/login` page; an authenticated visitor bounces to the app. */
function handleLoginPage(req, res, service) {
	if (service.currentPrincipal() !== void 0) {
		res.writeHead(302, { location: "/" });
		res.end();
		return;
	}
	const error = new URL(req.url ?? "/", "http://x").searchParams.get("error") ?? void 0;
	res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
	res.end(req.method === "HEAD" ? undefined : renderLoginPage(error === "" ? void 0 : error));
}
/** Read one bounded JSON body; answers the response itself on failure. */
async function readJsonBody(req, res) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_LOGIN_BODY_BYTES) {
			sendJson(res, 413, {
				code: "payload-too-large",
				message: "Login body exceeds the accepted size."
			});
			return;
		}
		chunks.push(chunk);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		sendJson(res, 400, {
			code: "invalid-json",
			message: "Request body is not valid JSON."
		});
		return;
	}
}
/** Write one JSON response. */
function sendJson(res, status, body) {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}
//#endregion
//#region lib/types/index.js
/**
* Local-accounts auth provider plugin: mounts the `ctx.auth` service over
* the auth storage domain, and — once the webserver exists — the transport
* middleware, the `/api/auth/*` endpoints, and the `/login` page. The
* enterprise bundle additionally pins the webserver row on the `auth`
* service so listening cannot precede admission control.
* @module @duiba/dsh-host-auth-local
*/
const name = "host-auth-local";
/** The auth domain is the startup prerequisite; the webserver is awaited dynamically below. */
const inject = ["storageDomain"];
/**
* Mount the provider, then the HTTP surface once both `auth` and `webServer`
* services exist. The entry itself settles only after the provider fiber
* does, so a boot that reports the tree active implies `ctx.auth` exists —
* the webserver row pinned on `auth` then activates without a race. Mounting
* the HTTP surface as a nested inject (rather than a static one) still avoids
* a load deadlock: this plugin must not symmetrically wait on `webServer`
* before providing `auth`.
* @param ctx - the host plugin context.
* @param config - validated plugin config.
* @returns resolution after the provider fiber settled.
*/
function apply(ctx, config) {
	const provider = ctx.plugin(LocalAuthService, config);
	ctx.inject(["auth"], (remoteCtx) => {
		remoteCtx.plugin(LocalAuthDirectoryProvider);
		remoteCtx.plugin(AuthAdminGateway);
		remoteCtx.plugin(GroupsGateway);
	});
	ctx.inject(["auth", "webServer"], (httpCtx) => {
		const service = httpCtx.get("auth");
		if (service === void 0 || !(service instanceof LocalAuthService)) throw new Error("host-auth-local: another provider already owns ctx.auth");
		httpCtx.on("webserver/entry-url", (baseUrl, entries) => {
			entries.push({ label: "dsh web", url: new URL("/login", baseUrl).href, open: true });
		});
		return mountAuthHttp(httpCtx, service);
	});
	return Promise.resolve(provider).then(() => {});
}
//#endregion
export { AUTH_COOKIE_NAME, AuthAdminGateway, BUILT_IN_ROLE_PERMISSIONS, Config, GroupsGateway, LocalAuthDirectoryProvider, LocalAuthService, PERMISSIONS, apply, authDomainSpec, buildClearCookie, buildSessionCookie, can, hashPassword, inject, name, readCookie, renderLoginPage, verifyPassword };
