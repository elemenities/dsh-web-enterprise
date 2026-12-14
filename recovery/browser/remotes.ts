// Browser remote contribution recovered from lib/client.js module
// "@duiba/dsh-api-enterprise-remotes" (lib/client.js lines 10385-11260).
// The generated typert descriptors below are data-only tables; the vendored
// zod bundle the shipped client carried is replaced by the installed zod 4.4.3.
import { z } from "zod";

// Shared schema pieces, mirroring the vendored bundle's call patterns.
const id = () => z.intersection(z.string(), z.unknown());
const roId = () => id().readonly();
const roString = () => z.string().readonly();
const roStringArray = () => z.array(z.string()).readonly();
const roBoolean = () => z.boolean().readonly();

// ---- @duiba/dsh-host-auth-local (authAdmin / authGroups) ----
const groupView = () => z.object({
	groupId: roId(),
	name: roString(),
	ownerId: roId(),
	memberIds: z.array(id()).readonly(),
	createdAt: roString(),
	updatedAt: roString(),
});
const roleView = () => z.object({
	roleId: roId(),
	label: roString(),
	permissions: roStringArray(),
	builtIn: roBoolean(),
});
const adminUserView = () => z.object({
	userId: roId(),
	username: roString(),
	displayName: roString(),
	roles: z.array(id()).readonly(),
	disabled: roBoolean(),
	createdAt: roString(),
	updatedAt: roString(),
});
const updateRolePatch = () => z.object({
	label: z.string().optional(),
	permissions: z.array(z.string()).optional(),
});
const updateUserPatch = () => z.object({
	displayName: z.string().optional(),
	roles: z.array(z.string()).optional(),
	disabled: z.boolean().optional(),
});

// ---- @duiba/dsh-host-session-access-enterprise (sessionAccessRemote) ----
const sharedSessionRow = () => z.object({
	sessionId: roString(),
	title: roString(),
	updatedAt: roString(),
	ownerName: roString(),
	groupId: roId(),
	groupName: roString(),
});
const sessionShareView = () => z.array(z.union([
	z.object({
		sessionId: roString(),
		ownerId: roString(),
		visibility: z.literal("personal-private").readonly(),
		writable: roBoolean(),
	}),
	z.object({
		sessionId: roString(),
		ownerId: roString(),
		groupId: roId(),
		visibility: z.literal("group-shared").readonly(),
		writable: roBoolean(),
	}),
]));
const sessionAccessFields = () => z.object({
	scopeId: roString(),
	writable: roBoolean(),
});
const workspaceScopeView = () => z.object({
	scopeId: roString(),
	label: roString(),
	readOnly: roBoolean(),
});

// ---- Descriptor table plumbing ----
type Codec = { readonly mode: "strict"; readonly typeSymbol: string; readonly create: () => z.ZodType };
type Parameter = { readonly name: string; readonly wire: string; readonly source: "json"; readonly codec: Codec };
type SourceLocation = { readonly file: string; readonly line: number; readonly column: number };
type Descriptor = {
	readonly id: string;
	readonly service: string;
	readonly namespace: string;
	readonly method: string;
	readonly invocation: { readonly kind: "direct" };
	readonly parameters: readonly Parameter[];
	readonly result: Codec;
	readonly sourceLocation: SourceLocation;
};
type RemotePackage = {
	readonly package: string;
	readonly descriptors: readonly Descriptor[];
};

/** Wire position: every shipped parameter is source "json" and the wire name equals the parameter name. */
function jsonParam(name: string, typeSymbol: string, create: Codec["create"]): Parameter {
	return { name, wire: name, source: "json", codec: { mode: "strict", typeSymbol, create } };
}

/** Strict endpoint codec; typeSymbol is passed verbatim from the shipped bundle. */
function strictCodec(typeSymbol: string, create: Codec["create"]): Codec {
	return { mode: "strict", typeSymbol, create };
}

/**
 * Assemble one generated descriptor. `service` and `namespace` are the same
 * segment in both shipped packages; `id` and `result.typeSymbol` are passed
 * in full so shared symbols (types#RoleView, types#AdminUserView, ...) survive.
 */
function endpoint(opts: {
	readonly id: string;
	readonly service: string;
	readonly method: string;
	readonly parameters: readonly Parameter[];
	readonly result: Codec;
	readonly file: string;
	readonly line: number;
	readonly column: number;
}): Descriptor {
	return {
		id: opts.id,
		service: opts.service,
		namespace: opts.service,
		method: opts.method,
		invocation: { kind: "direct" },
		parameters: opts.parameters,
		result: opts.result,
		sourceLocation: { file: opts.file, line: opts.line, column: opts.column },
	};
}

const AUTH_LOCAL = "packages/host/auth-local/src/remote.ts";
const SESSION_ACCESS = "packages/host/session-access-enterprise/src/remote.ts";

/** Generated auth-local contribution: service authAdmin (13 endpoints) then authGroups (5). */
const authLocalRemote: RemotePackage = {
	package: "@duiba/dsh-host-auth-local",
	descriptors: [
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/allGroups", service: "authAdmin", method: "allGroups", parameters: [],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/allGroups:result", () => z.array(groupView())),
			file: AUTH_LOCAL, line: 213, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword", service: "authAdmin", method: "changeOwnPassword",
			parameters: [
				jsonParam("current", "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:current", z.string),
				jsonParam("next", "@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:next", z.string),
			],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/changeOwnPassword:result", z.void),
			file: AUTH_LOCAL, line: 138, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/createRole", service: "authAdmin", method: "createRole",
			parameters: [
				jsonParam("label", "@duiba/dsh-host-auth-local#authAdmin/createRole:label", z.string),
				jsonParam("permissions", "@duiba/dsh-host-auth-local#authAdmin/createRole:permissions", () => z.array(z.string())),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#RoleView", roleView),
			file: AUTH_LOCAL, line: 172, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/createUser", service: "authAdmin", method: "createUser",
			parameters: [
				jsonParam("username", "@duiba/dsh-host-auth-local#authAdmin/createUser:username", z.string),
				jsonParam("displayName", "@duiba/dsh-host-auth-local#authAdmin/createUser:displayName", z.string),
				jsonParam("password", "@duiba/dsh-host-auth-local#authAdmin/createUser:password", z.string),
				jsonParam("roles", "@duiba/dsh-host-auth-local#authAdmin/createUser:roles", () => z.array(z.string())),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#AdminUserView", adminUserView),
			file: AUTH_LOCAL, line: 82, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/deleteGroup", service: "authAdmin", method: "deleteGroup",
			parameters: [jsonParam("groupId", "@duiba/dsh-host-auth-local#authAdmin/deleteGroup:groupId", z.string)],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/deleteGroup:result", z.void),
			file: AUTH_LOCAL, line: 223, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/deleteRole", service: "authAdmin", method: "deleteRole",
			parameters: [jsonParam("roleId", "@duiba/dsh-host-auth-local#authAdmin/deleteRole:roleId", z.string)],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/deleteRole:result", z.void),
			file: AUTH_LOCAL, line: 201, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/deleteUser", service: "authAdmin", method: "deleteUser",
			parameters: [jsonParam("userId", "@duiba/dsh-host-auth-local#authAdmin/deleteUser:userId", z.string)],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/deleteUser:result", z.void),
			file: AUTH_LOCAL, line: 125, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/permissions", service: "authAdmin", method: "permissions", parameters: [],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/permissions:result", () => z.array(z.string())),
			file: AUTH_LOCAL, line: 160, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/roles", service: "authAdmin", method: "roles", parameters: [],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/roles:result", () => z.array(roleView())),
			file: AUTH_LOCAL, line: 150, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/setUserPassword", service: "authAdmin", method: "setUserPassword",
			parameters: [
				jsonParam("userId", "@duiba/dsh-host-auth-local#authAdmin/setUserPassword:userId", z.string),
				jsonParam("password", "@duiba/dsh-host-auth-local#authAdmin/setUserPassword:password", z.string),
			],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/setUserPassword:result", z.void),
			file: AUTH_LOCAL, line: 113, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/updateRole", service: "authAdmin", method: "updateRole",
			parameters: [
				jsonParam("roleId", "@duiba/dsh-host-auth-local#authAdmin/updateRole:roleId", z.string),
				jsonParam("patch", "@duiba/dsh-host-auth-local#authAdmin/updateRole:patch", updateRolePatch),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#RoleView", roleView),
			file: AUTH_LOCAL, line: 186, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/updateUser", service: "authAdmin", method: "updateUser",
			parameters: [
				jsonParam("userId", "@duiba/dsh-host-auth-local#authAdmin/updateUser:userId", z.string),
				jsonParam("patch", "@duiba/dsh-host-auth-local#authAdmin/updateUser:patch", updateUserPatch),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#AdminUserView", adminUserView),
			file: AUTH_LOCAL, line: 96, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authAdmin/users", service: "authAdmin", method: "users", parameters: [],
			result: strictCodec("@duiba/dsh-host-auth-local#authAdmin/users:result", () => z.array(adminUserView())),
			file: AUTH_LOCAL, line: 68, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authGroups/addMember", service: "authGroups", method: "addMember",
			parameters: [
				jsonParam("groupId", "@duiba/dsh-host-auth-local#authGroups/addMember:groupId", z.string),
				jsonParam("username", "@duiba/dsh-host-auth-local#authGroups/addMember:username", z.string),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#GroupView", groupView),
			file: AUTH_LOCAL, line: 282, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authGroups/createGroup", service: "authGroups", method: "createGroup",
			parameters: [jsonParam("name", "@duiba/dsh-host-auth-local#authGroups/createGroup:name", z.string)],
			result: strictCodec("@duiba/dsh-host-auth-local/types#GroupView", groupView),
			file: AUTH_LOCAL, line: 253, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authGroups/myGroups", service: "authGroups", method: "myGroups", parameters: [],
			result: strictCodec("@duiba/dsh-host-auth-local#authGroups/myGroups:result", () => z.array(groupView())),
			file: AUTH_LOCAL, line: 242, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authGroups/removeMember", service: "authGroups", method: "removeMember",
			parameters: [
				jsonParam("groupId", "@duiba/dsh-host-auth-local#authGroups/removeMember:groupId", z.string),
				jsonParam("username", "@duiba/dsh-host-auth-local#authGroups/removeMember:username", z.string),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#GroupView", groupView),
			file: AUTH_LOCAL, line: 299, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-auth-local#authGroups/renameGroup", service: "authGroups", method: "renameGroup",
			parameters: [
				jsonParam("groupId", "@duiba/dsh-host-auth-local#authGroups/renameGroup:groupId", z.string),
				jsonParam("name", "@duiba/dsh-host-auth-local#authGroups/renameGroup:name", z.string),
			],
			result: strictCodec("@duiba/dsh-host-auth-local/types#GroupView", groupView),
			file: AUTH_LOCAL, line: 268, column: 9,
		}),
	],
};

/** Generated session-access contribution: service sessionAccessRemote, 6 endpoints. */
const sessionAccessRemote: RemotePackage = {
	package: "@duiba/dsh-host-session-access-enterprise",
	descriptors: [
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation", service: "sessionAccessRemote", method: "beginWorkspaceCreation",
			parameters: [jsonParam("scopeId", "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation:scopeId", z.string)],
			result: strictCodec("@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/beginWorkspaceCreation:result", z.void),
			file: SESSION_ACCESS, line: 113, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/cancelWorkspaceCreation", service: "sessionAccessRemote", method: "cancelWorkspaceCreation", parameters: [],
			result: strictCodec("@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/cancelWorkspaceCreation:result", z.void),
			file: SESSION_ACCESS, line: 124, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/library", service: "sessionAccessRemote", method: "library", parameters: [],
			result: strictCodec("@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/library:result", () => z.array(sharedSessionRow())),
			file: SESSION_ACCESS, line: 137, column: 9,
		}),
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/myShares", service: "sessionAccessRemote", method: "myShares", parameters: [],
			result: strictCodec("@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/myShares:result", sessionShareView),
			file: SESSION_ACCESS, line: 80, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/sessionAccess", service: "sessionAccessRemote", method: "sessionAccess",
			parameters: [jsonParam("sessionId", "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/sessionAccess:sessionId", z.string)],
			result: strictCodec("@duiba/dsh-session-access/types#SessionAccessFields", sessionAccessFields),
			file: SESSION_ACCESS, line: 91, column: 3,
		}),
		endpoint({
			id: "@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/workspaceCreationScopes", service: "sessionAccessRemote", method: "workspaceCreationScopes", parameters: [],
			result: strictCodec("@duiba/dsh-host-session-access-enterprise#sessionAccessRemote/workspaceCreationScopes:result", () => z.array(workspaceScopeView())),
			file: SESSION_ACCESS, line: 103, column: 3,
		}),
	],
};

/** Required service: the Client Remote contribution mount. */
export const inject = ["remote"];

/** Minimal structural view of the Client Cordis root; the Remote service mounts a generated contribution. */
type ClientContext = {
	readonly remote: {
		$mount(remote: RemotePackage): Promise<() => void | Promise<void>>;
	};
};

/**
 * Mount the Remote namespaces selected by the Enterprise bundle.
 * @param ctx - Client Cordis root carrying the Remote service.
 * @returns disposer after both generated contributions are mounted.
 */
export async function apply(ctx: ClientContext): Promise<() => void | Promise<void>> {
	const disposers: Array<() => void | Promise<void>> = [];
	try {
		disposers.push(await ctx.remote.$mount(authLocalRemote));
		disposers.push(await ctx.remote.$mount(sessionAccessRemote));
	} catch (error) {
		for (const dispose of disposers.reverse()) await dispose();
		throw error;
	}
	return async () => {
		for (const dispose of disposers.reverse()) await dispose();
	};
}
