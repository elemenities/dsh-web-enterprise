import { createHash, randomBytes } from "node:crypto";
import { AuthService } from "../../core/auth.js";
import { Service } from "@deepseek-ai/cordis";
import { authDomainSpec } from "./domain.js";
import { verifyPassword, hashPassword } from "./password.js";
import { AdminError } from "./config.js";
import { BUILT_IN_ROLE_PERMISSIONS } from "./permissions.js";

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
	return new Date().toISOString();
}

function sha256Hex(token) {
	return createHash("sha256").update(token).digest("hex");
}

/**
 * The local `ctx.auth` provider. Singleton per process: exactly one writer
 * owns the `auth` domain (the storage-domain single-open rule).
 */
class LocalAuthService extends AuthService {
	config;
	static inject = ["storageDomain"];
	domain;
	users;
	roles;
	groups;
	authSessions;
	loginBuckets = new Map();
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
		this.lastActivity = new Map();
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
		this.ctx.effect(
			() => () => {
				this.domain.close();
			},
			"auth-local.domainClose",
		);
		this.users = this.domain.table("users");
		this.roles = this.domain.table("roles");
		this.groups = this.domain.table("groups");
		this.authSessions = this.domain.table("login_sessions");
		this.seedBootstrapAdmin()
			.then(
				() => {
					this.seeded = true;
				},
				() => {
					// A storage error may contain the record being persisted. Never log it.
					this.ctx.logger.error(
						"auth-local: bootstrap unavailable; check storage and DSH_BOOTSTRAP_ADMIN_PASSWORD",
					);
				},
			)
			.finally(this.settleReady);
		this.sweeper = setInterval(() => {
			this.sweepExpired();
		}, 60 * 6e4);
		this.sweeper.unref();
		this.ctx.effect(
			() => () => {
				if (this.sweeper !== undefined) clearInterval(this.sweeper);
				this.loginBuckets.clear();
			},
			"auth-local.sweeper",
		);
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
		if (!this.seeded) return undefined;
		const record = this.authSessions.get(hash);
		if (record === undefined) return undefined;
		const now = Date.now();
		if (Date.parse(record.expiresAt) <= now) return undefined;
		const idleMs = this.config.sessionIdleSeconds * 1e3;
		// Effective activity is the in-memory stamp when known, else the
		// persisted `lastSeenAt`; the write-throttle never delays the idle clock.
		const seen = this.lastActivity.get(hash) ?? Date.parse(record.lastSeenAt);
		if (now - seen > idleMs) return undefined;
		const user = this.users.get(record.userId);
		if (user === undefined || user.disabled) return undefined;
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
		if (bucket !== undefined && bucket.lockedUntil > now)
			return {
				ok: false,
				code: "rate-limited",
			};
		const found = this.findByUsername(username);
		if (
			!found ||
			found.record.disabled ||
			!(await verifyPassword(password, found.record.passwordHash)) ||
			this.users.get(found.userId)?.passwordHash !== found.record.passwordHash
		) {
			this.recordFailure(key, bucket, now);
			return {
				ok: false,
				code: "invalid-credentials",
			};
		}
		if (bucket !== undefined) this.loginBuckets.delete(key);
		const token = randomBytes(32).toString("base64url");
		const expiresAtMs = now + this.config.sessionAbsoluteSeconds * 1e3;
		const stamp = nowIso();
		const expiresAt = new Date(expiresAtMs).toISOString();
		const tokenHash = sha256Hex(token);
		await this.authSessions.put(tokenHash, {
			userId: found.userId,
			createdAt: stamp,
			lastSeenAt: stamp,
			expiresAt,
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
			principal: this.principalOf(found.userId, current),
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
		if (record !== undefined) this.notifySessionsRevoked(record.userId);
	}
	/**
	 * List every user as management surfaces display them.
	 * @returns user views without credential material, newest first.
	 */
	listUsers() {
		return [...this.users.entries()]
			.map(([userId, record]) => this.userView(userId, record))
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
		if (!LocalAuthService.acceptablePassword(password))
			throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		this.requireRoles(roles);
		if (roles.includes(ADMIN_ROLE_ID))
			throw new AdminError("single-admin", "The system administrator account already exists.");
		if (this.pendingUsernames.has(username) || this.findByUsername(username) !== undefined)
			throw new AdminError("username-exists", `Username "${username}" is already taken.`);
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
				updatedAt: stamp,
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
		if (patch.roles !== undefined) this.requireRoles(patch.roles);
		if (patch.roles?.includes(ADMIN_ROLE_ID) === true && !current.roles.includes(ADMIN_ROLE_ID))
			throw new AdminError("single-admin", "The system administrator account already exists.");
		if (
			current.roles.includes(ADMIN_ROLE_ID) &&
			patch.roles !== undefined &&
			!patch.roles.includes(ADMIN_ROLE_ID)
		)
			throw new AdminError("last-admin", "The system administrator role cannot be removed.");
		if (userId === actorUserId && patch.disabled === true)
			throw new AdminError("self-target", "An administrator cannot disable their own account.");
		const nextDisabled = patch.disabled ?? current.disabled;
		const nextRoles = patch.roles ?? current.roles;
		const wasManager = this.isManager(current);
		const willBeManager = this.isManager({
			...current,
			roles: nextRoles,
			disabled: nextDisabled,
		});
		if (wasManager && !willBeManager) this.assertNotLastManager(userId, current);
		// Never write back a stale password hash over a queued reset.
		const record = await this.users.update(userId, (latest) => ({
			...latest,
			displayName: patch.displayName ?? latest.displayName,
			roles: patch.roles ?? latest.roles,
			disabled: patch.disabled ?? latest.disabled,
			updatedAt: nowIso(),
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
		if (userId === actorUserId)
			throw new AdminError("self-target", "Use change-own-password to update your own password.");
		this.requireUser(userId);
		if (!LocalAuthService.acceptablePassword(password))
			throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		const passwordHash = await hashPassword(password);
		await this.users.update(userId, (record) => ({
			...record,
			passwordHash,
			updatedAt: nowIso(),
		}));
		await this.revokeUserSessions(userId);
	}
	/**
	 * Delete one user, revoke their sessions, and drop them from every group.
	 * @param userId - the target user id.
	 * @param actorUserId - the administrator performing the deletion.
	 */
	async deleteUser(userId, actorUserId) {
		if (userId === actorUserId)
			throw new AdminError("self-target", "An administrator cannot delete their own account.");
		const current = this.requireUser(userId);
		this.assertNotLastManager(userId, current);
		for (const [, group] of this.groups.entries()) {
			if (group.ownerId === userId)
				throw new AdminError(
					"owner-member",
					`User owns group "${group.name}"; delete or transfer the group first.`,
				);
		}
		// End the login before membership changes could signal a group-only
		// reload (4003) while the account is being deleted.
		if (!current.disabled)
			await this.users.update(userId, (record) => ({ ...record, disabled: true, updatedAt: nowIso() }));
		for (const [groupId, group] of this.groups.entries()) {
			if (!group.memberIds.includes(userId)) continue;
			const memberIds = group.memberIds.filter((id) => id !== userId);
			await this.groups.put(groupId, {
				...group,
				memberIds,
				updatedAt: nowIso(),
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
		if (!(await verifyPassword(current, verified)))
			throw new AdminError("invalid-credentials", "Current password is incorrect.");
		if (!LocalAuthService.acceptablePassword(next))
			throw new AdminError("weak-password", "Password is shorter than the required minimum length.");
		const passwordHash = await hashPassword(next);
		await this.users.update(actorUserId, (record) => {
			// Check inside the domain's serialized write, not before the hash wait.
			if (record.disabled || record.passwordHash !== verified)
				throw new AdminError("invalid-credentials", "Current password is incorrect.");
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
			...viewOfRole(record),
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
		if (permissions.includes("admin.access"))
			throw new AdminError(
				"single-admin",
				"Only the built-in administrator role may grant administrator identity.",
			);
		const roleId = newRoleId();
		await this.roles.put(roleId, {
			label,
			permissions,
			builtIn: false,
		});
		return {
			roleId,
			...viewOfRole(this.requireRole(roleId)),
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
		if (patch.permissions !== undefined) this.requirePermissions(patch.permissions);
		if (!this.requireRole(roleId).builtIn && patch.permissions?.includes("admin.access") === true)
			throw new AdminError(
				"single-admin",
				"Only the built-in administrator role may grant administrator identity.",
			);
		if (patch.label !== undefined && patch.label.trim() === "")
			throw new AdminError("empty-name", "Role label must not be empty.");
		if (current.builtIn && patch.permissions !== undefined)
			throw new AdminError("builtin-role", "Built-in role permissions are fixed.");
		const record = {
			label: patch.label ?? current.label,
			permissions: patch.permissions ?? current.permissions,
			builtIn: current.builtIn,
		};
		await this.roles.put(roleId, record);
		return {
			roleId,
			...viewOfRole(record),
		};
	}
	/**
	 * Delete one custom role; built-in and referenced roles are refused.
	 * @param roleId - the target role id.
	 */
	async deleteRole(roleId) {
		if (this.requireRole(roleId).builtIn)
			throw new AdminError("builtin-role", "Built-in roles cannot be deleted.");
		for (const [, record] of this.users.entries())
			if (record.roles.includes(roleId))
				throw new AdminError("role-in-use", `Role is still assigned to user "${record.username}".`);
		await this.roles.delete(roleId);
	}
	/**
	 * List every group for administration.
	 * @returns all group views ordered by creation time.
	 */
	listAllGroups() {
		return [...this.groups.entries()]
			.map(([groupId, record]) => viewOfGroup(groupId, record))
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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
			updatedAt: stamp,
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
			updatedAt: nowIso(),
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
			updatedAt: nowIso(),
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
		if (userId === group.ownerId)
			throw new AdminError("owner-member", "The group owner cannot be removed; delete the group instead.");
		if (!group.memberIds.includes(userId)) return viewOfGroup(groupId, group);
		const record = {
			...group,
			memberIds: group.memberIds.filter((id) => id !== userId),
			updatedAt: nowIso(),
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
		for (const [hash, record] of this.authSessions.entries())
			if (record.userId === userId) {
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
			updatedAt: record.updatedAt,
		};
	}
	requireUser(userId) {
		const record = this.users.get(userId);
		if (record === undefined) throw new AdminError("missing-user", "No such user.");
		return record;
	}
	requireRole(roleId) {
		const record = this.roles.get(roleId);
		if (record === undefined) throw new AdminError("missing-role", "No such role.");
		return record;
	}
	requireGroup(groupId) {
		const record = this.groups.get(groupId);
		if (record === undefined) throw new AdminError("missing-group", "No such group.");
		return record;
	}
	requireRoles(roleIds) {
		for (const roleId of roleIds) this.requireRole(roleId);
	}
	requirePermissions(permissions) {
		const known = new Set(this.listRoles().flatMap((role) => role.permissions));
		for (const permission of permissions)
			if (!known.has(permission))
				throw new AdminError("invalid-permissions", `Unknown permission "${permission}".`);
	}
	/** Whether one user record currently holds the user-management capability. */
	isManager(record) {
		return this.principalOfPlaceholder(record).includes("users.manage");
	}
	/** Permission union of one record without building a full principal. */
	principalOfPlaceholder(record) {
		const permissions = new Set();
		for (const roleId of record.roles) {
			const role = this.roles.get(roleId);
			if (role === undefined) continue;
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
		throw new AdminError(
			"last-admin",
			"This is the last account with user-management capability; the operation is refused.",
		);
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
		const permissions = new Set();
		for (const roleId of user.roles) {
			const role = this.roles.get(roleId);
			if (role === undefined) continue;
			for (const permission of role.permissions) permissions.add(permission);
		}
		return {
			userId,
			username: user.username,
			displayName: user.displayName,
			roles: [...user.roles],
			permissions: [...permissions],
		};
	}
	/** Find one user by login name (the write path keeps usernames unique). */
	findByUsername(username) {
		for (const [userId, record] of this.users.entries())
			if (record.username === username)
				return {
					userId,
					record,
				};
	}
	recordFailure(key, bucket, now) {
		const next = bucket ?? {
			failures: 0,
			lockedUntil: 0,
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
				lastSeenAt: nowIso(),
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
		if (this.roles.get(ADMIN_ROLE_ID) === undefined)
			await this.roles.put(ADMIN_ROLE_ID, {
				label: "Administrator",
				permissions: [...BUILT_IN_ROLE_PERMISSIONS.admin],
				builtIn: true,
			});
		if (this.roles.get(MEMBER_ROLE_ID) === undefined)
			await this.roles.put(MEMBER_ROLE_ID, {
				label: "Member",
				permissions: [...BUILT_IN_ROLE_PERMISSIONS.member],
				builtIn: true,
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
			updatedAt: stamp,
		});
		await this.domain.global.set({ seeded: true });
		this.ctx.logger.info('auth-local: bootstrap admin created — username "admin"');
	}
}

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
		builtIn: record.builtIn,
	};
}

function viewOfGroup(groupId, record) {
	return {
		groupId,
		name: record.name,
		ownerId: record.ownerId,
		memberIds: [...record.memberIds],
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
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

export { LocalAuthService, ADMIN_ROLE_ID, sha256Hex };
