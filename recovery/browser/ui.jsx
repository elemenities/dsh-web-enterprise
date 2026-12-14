import { installComposerAccessGuard } from "./ui/composer-access.js";
import { nonblank, IdentityController } from "./ui/identity.js";
// Module evaluation order is the published stylesheet cascade.
import { UserBadge } from "./ui/UserBadge.jsx";
import { EnterpriseSettingsSection } from "./ui/EnterpriseSettingsSection.jsx";
import { EnterpriseDirectoryFlow } from "./ui/EnterpriseDirectoryFlow.jsx";

const ENTERPRISE_DIRECTORY_FLOW_PRIORITY = -100;

const DIRECTORY_FLOWS = [
	"conversation.hero.workspace.directoryFlow",
	"sidebar.workspaces.directoryFlow",
	"workspace.picker.directoryFlow",
];

/** Services required by the slot registrations, permission-based picker composition, and their callbacks. */
const inject = [
	"loader",
	"slots",
	"sessions",
	"uiWorkspace",
	"conversation",
	"remote",
	"remote.authAdmin",
	"remote.authGroups",
	"remote.sessionAccessRemote",
];

/**
 * Remove the standard picker client entry while leaving its Host backend mounted.
 * Loader disposal retracts all three outlets without removing the leaf factories.
 * @param ctx - client context carrying the root Loader.
 */
async function withdrawDirectoryPickerSurfaces(ctx) {
	for (const entry of ctx.loader.entries()) {
		if (entry.options.name === "@deepseek-ai/dsh-host-directory-picker-auto")
			await ctx.loader.remove(entry.id);
	}
}

function installAccess(remoteCtx, identity) {
	const remote = remoteCtx.remote.sessionAccessRemote;
	const composer = installComposerAccessGuard(remoteCtx, () => identity.unavailable());
	// Stock slots must disappear even if the first cookie check fails.
	const removeStock = () =>
		withdrawDirectoryPickerSurfaces(remoteCtx).then(
			() => true,
			() => false,
		);
	let removed = removeStock();
	// Removing the stock outlets also removes their routing factory; the
	// advertised leaf remains registered and enforces its own access gate.
	const kind = globalThis.__DSH_DIRECTORY_PICKER_BACKEND__?.kind;
	const surface =
		kind === "browse" ? "directory.browser.web" : kind === "native" ? "directory.browser.native" : undefined;
	const cancelWorkspaceCreation = () => remote.cancelWorkspaceCreation();
	let flows;
	let closing;
	let previous;
	let revision = 0;
	const withdraw = () => {
		revision++;
		if (flows) {
			closing = flows.dispose();
			flows = undefined;
		}
	};
	return {
		block() {
			composer.block();
			withdraw();
		},
		async refresh(recovering) {
			const current = ++revision;
			const ready = await (removed ??= removeStock());
			if (current !== revision) return false;
			if (!ready) {
				removed = undefined;
				throw new Error("Workspace picker unavailable");
			}
			const result = await remote.workspaceCreationScopes();
			if (current !== revision) return false;
			if (!result.ok || !Array.isArray(result.value)) throw new Error("Workspace scopes unavailable");
			const scopes = result.value;
			const next = new Set();
			for (const row of scopes) {
				if (!nonblank(row?.scopeId) || typeof row.label !== "string" || row.readOnly !== false) {
					throw new Error("Invalid workspace scope");
				}
				next.add(row.scopeId);
			}
			// A stream can have populated shared rows before the first
			// successful lookup. Without a baseline we cannot prove no loss.
			if (recovering && !previous) {
				identity.navigate();
				return false;
			}
			if (previous)
				for (const id of previous) {
					if (!next.has(id)) {
						identity.navigate();
						return false;
					}
				}
			previous = next;
			await closing;
			if (current !== revision) return false;
			await composer.refresh();
			if (current !== revision) return false;
			if (scopes.length && surface) {
				const beginWorkspaceCreation = async (scopeId) => {
					if (current !== revision) throw new Error("请重新选择工作区群组。");
					const outcome = await remote.beginWorkspaceCreation(scopeId);
					if (!outcome.ok) throw new Error(outcome.error.message);
				};
				const injected = () => ({ scopes, surface, beginWorkspaceCreation, cancelWorkspaceCreation });
				flows = remoteCtx.inject(["slots"], (flowCtx) => {
					for (const name of DIRECTORY_FLOWS) {
						flowCtx.slots.inject(name, () =>
							flowCtx.slots.register(
								{
									name,
									priority: ENTERPRISE_DIRECTORY_FLOW_PRIORITY,
									inject: injected,
								},
								EnterpriseDirectoryFlow,
							),
						);
					}
				});
			}
			return true;
		},
		dispose() {
			withdraw();
			composer.dispose();
		},
	};
}

function apiOf(ctx, identity) {
	return {
		users: () => ctx.remote.authAdmin.users(),
		createUser: (username, displayName, password, roles) =>
			ctx.remote.authAdmin.createUser(username, displayName, password, roles),
		updateUser: (userId, patch) => ctx.remote.authAdmin.updateUser(userId, patch),
		setUserPassword: (userId, password) => ctx.remote.authAdmin.setUserPassword(userId, password),
		deleteUser: (userId) => ctx.remote.authAdmin.deleteUser(userId),
		changeOwnPassword: (current, next) =>
			identity.change(() => ctx.remote.authAdmin.changeOwnPassword(current, next)),
		roles: () => ctx.remote.authAdmin.roles(),
		permissions: () => ctx.remote.authAdmin.permissions(),
		createRole: (label, permissions) => ctx.remote.authAdmin.createRole(label, permissions),
		updateRole: (roleId, patch) => ctx.remote.authAdmin.updateRole(roleId, patch),
		deleteRole: (roleId) => ctx.remote.authAdmin.deleteRole(roleId),
		allGroups: () => ctx.remote.authAdmin.allGroups(),
		deleteGroup: (groupId) => ctx.remote.authAdmin.deleteGroup(groupId),
		createGroup: (name) => ctx.remote.authGroups.createGroup(name),
		renameGroup: (groupId, name) => ctx.remote.authGroups.renameGroup(groupId, name),
		addMember: (groupId, username) => ctx.remote.authGroups.addMember(groupId, username),
		removeMember: (groupId, username) => ctx.remote.authGroups.removeMember(groupId, username),
		sharedSessions: () => ctx.remote.sessionAccessRemote.library(),
	};
}

// Without the stock card UI, chat would show archived proposals as code.
function HiddenActionCard() {
	return null;
}

/** Contribute the identity badge and Enterprise Settings section. */
function apply(ctx) {
	ctx.inject(
		[
			"loader",
			"slots",
			"sessions",
			"uiWorkspace",
			"conversation",
			"remote.authAdmin",
			"remote.authGroups",
			"remote.sessionAccessRemote",
		],
		(scope) => {
			const identity = new IdentityController(scope, installAccess);
			const account = {
				hooks: { identity: identity.store },
				retryIdentity: () => identity.load(true),
				redirectToLogin: () => identity.navigate("/login"),
			};
			const settings = {
				...account,
				api: apiOf(scope, identity),
				loadIdentity: () => identity.load(),
				signOut: () => identity.change(),
				openSession: (sessionId) => scope.uiWorkspace.openSession(sessionId),
			};
			scope.effect(
				() =>
					scope.slots.inject("sidebar.footer.action", () =>
						scope.slots.register(
							{
								name: "sidebar.footer.action",
								id: "enterprise-identity",
								order: 20,
								inject: () => account,
							},
							UserBadge,
						),
					),
				"ui-enterprise: sidebar badge",
			);
			scope.effect(
				() =>
					scope.slots.inject("conversation.chat.markdown.fence", () =>
						scope.slots.register(
							{
								name: "conversation.chat.markdown.fence",
								key: "action-card",
								id: "enterprise-action-card",
							},
							HiddenActionCard,
						),
					),
				"ui-enterprise: hide action card markup",
			);
			scope.effect(
				() =>
					scope.slots.inject("settings.section", () =>
						scope.slots.register(
							{
								name: "settings.section",
								id: "enterprise",
								order: 30,
								label: "企业管理",
								inject: () => settings,
							},
							EnterpriseSettingsSection,
						),
					),
				"ui-enterprise: settings section",
			);
			// One boot probe covers both the badge and scope setup. A later
			// Settings mount still requests a fresh account snapshot.
			return identity.load();
		},
	);
}

export { apply, inject };
