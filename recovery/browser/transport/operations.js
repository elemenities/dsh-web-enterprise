import {
	string,
	object,
	union,
	literal,
	number,
	array,
	boolean,
	discriminatedUnion,
	looseObject,
	unknown,
	record,
} from "zod";
import {
	sessionIdSchema,
	workspaceIdSchema,
	contentBlockSchema,
	modelProviderGroupSchema,
	modelCatalogFailureSchema,
	historyEntrySchema,
	sessionProjectionsBlockSchema,
} from "./sessions.js";

/**
 * approvals domain zod schemas (respond is a client-response; the payload schema serves
 * the /api/respond endpoint's second parse after routing via the pending table).
 * ApprovalRequestId brand cast point: one.
 */
/** ApprovalRequestId: one brand cast after schema validation (the only cast point in this domain). */
const approvalRequestIdSchema = string().min(1);

object({
	sessionId: sessionIdSchema,
	approvalId: approvalRequestIdSchema,
	outcome: union([literal("allowed-once"), literal("rejected")]),
});

/**
 * One wire task view. `kind` stays an open string because producer plugins
 * extend the registry's kind map by declaration merging, so the closed set is
 * not knowable at this boundary.
 */
const taskViewSchema = object({
	id: string().min(1),
	kind: string().min(1),
	label: string().min(1),
	status: union([
		literal("running"),
		literal("stopping"),
		literal("completed"),
		literal("killed"),
		literal("failed"),
	]),
	detail: string().optional(),
	startedAt: number().int().nonnegative(),
	finishedAt: number().int().nonnegative().optional(),
});

/**
 * workspace domain zod schemas (names derived from map keys). The
 * WorkspaceId brand cast lives in sessions.schema (see the note there) and
 * is re-exported here as the domain-local name.
 */
/** WorkspaceView row of every workspace.* response. */
const workspaceViewSchema = object({
	workspaceId: workspaceIdSchema,
	path: string(),
	title: string(),
	sessionIds: array(sessionIdSchema),
	createdAt: string(),
	updatedAt: string(),
});

object({});

/** workspace.list response value. */
const workspaceListValueSchema = object({
	items: array(workspaceViewSchema),
	archivedSessionIds: array(sessionIdSchema),
});

object({ path: string() });

/** workspace.create response value. */
const workspaceCreateValueSchema = object({
	workspace: workspaceViewSchema,
	created: boolean(),
});

object({
	workspaceId: workspaceIdSchema,
	title: string(),
}).refine((payload) => payload.title.trim() !== "", { message: "workspace.rename requires a non-blank title" });

/** workspace.rename response value. */
const workspaceRenameValueSchema = object({ workspace: workspaceViewSchema });

object({ workspaceId: workspaceIdSchema });

/** workspace.delete response value. */
const workspaceDeleteValueSchema = object({ deleted: literal(true) });

object({
	workspaceId: workspaceIdSchema,
	beforeWorkspaceId: workspaceIdSchema.optional(),
});

/** workspace.insertBefore response value: the complete durable display order. */
const workspaceInsertBeforeValueSchema = object({ workspaceIds: array(workspaceIdSchema) });

object({
	workspaceId: workspaceIdSchema,
	sessionId: sessionIdSchema,
	beforeSessionId: sessionIdSchema.optional(),
});

/** workspace.insertSessionBefore response value. */
const workspaceInsertSessionBeforeValueSchema = object({ workspace: workspaceViewSchema });

object({ sessionId: sessionIdSchema });

/** workspace.archiveSession response value: the full updated archive set. */
const workspaceArchiveSessionValueSchema = object({ archivedSessionIds: array(sessionIdSchema) });

/**
 * events domain zod schemas: MuxFrame / HostFrame unions (discriminatedUnion('type')).
 * A frame is the payload slot of the ServerRequest full form; the SessionEvent inside
 * a session/event frame reuses sessions.schema's strict-envelope + wide-data passthrough branch.
 */
/** Question fields validated strictly against core dsh-user-questions. */
const askUserQuestionItemSchema = object({
	id: string(),
	question: string(),
	header: string().optional(),
	detail: string().optional(),
	options: array(
		object({
			label: string(),
			description: string().optional(),
		}),
	).optional(),
	multiSelect: boolean().optional(),
	intent: discriminatedUnion("kind", [
		object({
			kind: literal("plan-review"),
			approve: string(),
		}),
	]).optional(),
});

/** Unified message envelope carried by transient queue frames. */
const messageSchema = object({
	id: string().min(1),
	role: union([literal("system"), literal("user"), literal("assistant")]),
	content: array(contentBlockSchema),
	source: looseObject({ kind: string() }),
});

object({});

/** host.describe response value. */
const hostDescribeValueSchema = object({
	version: string(),
	cwd: string(),
	provider: string().optional(),
	model: string().optional(),
	attachedSessions: number().int().nonnegative(),
	canOpenPath: boolean(),
});

object({});

/** host.pickDirectory response value; null means the user cancelled. */
const hostPickDirectoryValueSchema = object({ path: string().nullable() });

/** Directory row shared by listing entries and breadcrumb crumbs. */
const directoryEntrySchema = object({
	name: string(),
	path: string(),
	hidden: boolean(),
});

object({ path: string().optional() });

/** host.listDirectory response value. */
const hostListDirectoryValueSchema = object({
	path: string(),
	home: string(),
	crumbs: array(directoryEntrySchema),
	entries: array(directoryEntrySchema),
	truncated: boolean(),
});

object({
	path: string(),
	name: string(),
}).refine(
	(payload) =>
		payload.name.trim() !== "" && payload.name !== "." && payload.name !== ".." && !/[/\\]/.test(payload.name),
	{ message: "host.createDirectory requires a single non-blank path segment name" },
);

/** host.createDirectory response value: the created directory's absolute path. */
const hostCreateDirectoryValueSchema = object({ path: string() });

object({ path: string().min(1) });

/** host.openPath response value. */
const hostOpenPathValueSchema = object({ opened: literal(true) });

/**
 * skills domain zod schemas (names derived from map keys: skillListRequestSchema /
 * skillListValueSchema).
 */
/** SkillEntry row of skill.list. */
const skillEntrySchema = object({
	name: string().min(1),
	description: string(),
	whenToUse: string().optional(),
	modelInvocable: boolean(),
});

object({ sessionId: sessionIdSchema });

/** skill.list response value. */
const skillListValueSchema = object({ skills: array(skillEntrySchema) });

/**
 * agent-presets domain zod schemas (names derived from map keys:
 * agentPresetListRequestSchema / agentPresetListValueSchema).
 */
/** AgentPresetEntry row of agentPreset.list. */
const agentPresetEntrySchema = object({
	id: string().min(1),
	trust: union([literal("system"), literal("user")]),
	isDefault: boolean(),
	name: string().optional(),
	description: string().optional(),
	broken: string().min(1).optional(),
});

object({});

/** agentPreset.list response value. */
const agentPresetListValueSchema = object({
	presets: array(agentPresetEntrySchema),
	authorable: boolean(),
	hasDocument: boolean(),
});

object({
	sessionId: sessionIdSchema,
	agentPreset: string().min(1),
});

/** agentPreset.select response value. */
const agentPresetSelectValueSchema = object({ agentPreset: string() });

object({ agentPreset: string().min(1) });

/** agentPreset.read response value. */
const agentPresetReadValueSchema = object({
	agentPreset: string(),
	trust: union([literal("system"), literal("user")]),
	content: string(),
	name: string().optional(),
	description: string().optional(),
});

object({
	from: string().min(1),
	agentPreset: string().min(1),
	name: string().optional(),
});

/** agentPreset.copy response value. */
const agentPresetCopyValueSchema = object({ agentPreset: string() });

object({ agentPreset: string().min(1) });

/** agentPreset.openDocument response value. */
const agentPresetOpenDocumentValueSchema = union([
	object({ opened: literal(true) }),
	object({
		opened: literal(false),
		path: string(),
	}),
]);

object({ agentPreset: string().min(1) });

/** agentPreset.remove response value. */
const agentPresetRemoveValueSchema = object({});

/**
 * goals domain zod schemas. Mutation-only shapes: every value schema is a
 * `{ ref }` acknowledgement (clear: `{ cleared }`) — the current goal state
 * travels exclusively on the 'goal' session projection.
 */
/** GoalRef schema. */
const goalRefSchema = object({
	id: string(),
	revision: number().int().positive(),
});

/** Shared `{ ref }` acknowledgement value of every non-clear mutation. */
const goalRefValueSchema = object({ ref: goalRefSchema });

object({
	sessionId: string(),
	objective: string().min(1),
	maxGoalRounds: number().int().positive().optional(),
});

/** goal.create response value. */
const goalCreateValueSchema = goalRefValueSchema;

object({
	sessionId: string(),
	ref: goalRefSchema,
	objective: string().min(1).optional(),
	maxGoalRounds: number().int().positive().optional(),
}).refine((value) => value.objective !== undefined || value.maxGoalRounds !== undefined, {
	message: "goal.edit requires objective or maxGoalRounds",
});

/** goal.edit response value. */
const goalEditValueSchema = goalRefValueSchema;

object({
	sessionId: string(),
	ref: goalRefSchema,
});

/** goal.pause response value. */
const goalPauseValueSchema = goalRefValueSchema;

object({
	sessionId: string(),
	ref: goalRefSchema,
});

/** goal.resume response value. */
const goalResumeValueSchema = goalRefValueSchema;

object({
	sessionId: string(),
	ref: goalRefSchema,
});

/** goal.complete response value. */
const goalCompleteValueSchema = goalRefValueSchema;

object({
	sessionId: string(),
	ref: goalRefSchema,
});

/** goal.clear response value. */
const goalClearValueSchema = object({ cleared: literal(true) });

/**
 * settings domain zod schemas (names derived from map keys: settingsDescribeRequestSchema /
 * settingsDescribeValueSchema / settingsUpdate* / settingsReplace*).
 */
/** One redacted secret slot. */
const settingsSecretViewSchema = object({
	path: array(string()),
	set: boolean(),
});

/** SettingsNamespaceView row of settings.describe and the write responses. */
const settingsNamespaceViewSchema = object({
	ns: string().min(1),
	schema: unknown(),
	value: unknown(),
	base: unknown().optional(),
	user: unknown().optional(),
	applies: union([literal("live"), literal("restart")]),
	secrets: array(settingsSecretViewSchema),
	revision: number(),
});

object({});

/** settings.describe response value. */
const settingsDescribeValueSchema = object({
	writable: boolean(),
	hasDocument: boolean(),
	namespaces: array(settingsNamespaceViewSchema),
});

object({});

/** settings.openDocument response value. */
const settingsOpenDocumentValueSchema = object({ opened: literal(true) });

object({
	ns: string().min(1),
	patch: record(string(), unknown()),
	expectedRevision: number().optional(),
});

/** settings.update response value: the namespace's new redacted view. */
const settingsUpdateValueSchema = settingsNamespaceViewSchema;

object({
	ns: string().min(1),
	section: record(string(), unknown()),
	expectedRevision: number().optional(),
});

/** One path-addressed edit of settings.mutate. */
const settingsPathOpSchema = discriminatedUnion("op", [
	object({
		op: literal("set"),
		path: array(string()),
		value: unknown(),
	}),
	object({
		op: literal("unset"),
		path: array(string()),
	}),
]);

object({
	ns: string().min(1),
	ops: array(settingsPathOpSchema),
	expectedRevision: number().optional(),
});

/** settings.mutate response value: the namespace's new redacted view. */
const settingsMutateValueSchema = settingsNamespaceViewSchema;

/** settings.replace response value. */
const settingsReplaceValueSchema = settingsNamespaceViewSchema;

/**
 * credentials domain zod schemas (names derived from map keys:
 * credentialsDescribeRequestSchema / credentialsDescribeValueSchema / …).
 * The reference-name pattern mirrors the seam's `credentialRef` guard so an
 * invalid name fails as `bad-request` before reaching the service.
 */
/** POSIX-portable environment-variable name (the seam's `credentialRef` pattern). */
const credentialRefNameSchema = string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

/** CredentialView entry of credentials.describe. */
const credentialViewSchema = object({
	configured: boolean(),
	source: string().optional(),
	writable: boolean(),
});

object({ refs: array(credentialRefNameSchema).max(64) });

/** credentials.describe response value. */
const credentialsDescribeValueSchema = object({ credentials: record(string(), credentialViewSchema) });

object({
	ref: credentialRefNameSchema,
	value: string().min(1),
});

/** credentials.set response value. */
const credentialsSetValueSchema = object({});

object({ ref: credentialRefNameSchema });

/** credentials.unset response value. */
const credentialsUnsetValueSchema = object({});

/**
 * llm domain zod schemas (names derived from map keys: llmProvidersRequestSchema /
 * llmProvidersValueSchema / llmModelsRequestSchema / llmModelsValueSchema).
 */
/** ConfigurableProviderView row of llm.providers. */
const configurableProviderViewSchema = object({
	provider: string().min(1),
	displayName: string().min(1),
	settingsNs: string(),
	settingsPath: array(string()),
	active: boolean(),
	declared: boolean().optional(),
});

object({});

/** llm.providers response value. */
const llmProvidersValueSchema = object({ providers: array(configurableProviderViewSchema) });

object({});

/** llm.models response value. */
const llmModelsValueSchema = object({
	groups: array(modelProviderGroupSchema),
	failures: array(modelCatalogFailureSchema),
});

/** DiscoveredModelView row of llm.discoverModels. */
const discoveredModelViewSchema = object({
	id: string().min(1),
	name: string().min(1).optional(),
	contextWindow: number().int().positive().optional(),
	maxTokens: number().int().positive().optional(),
});

object({
	settingsNs: string().min(1),
	provider: string().min(1).optional(),
	baseURL: string().min(1).optional(),
	api: string().min(1).optional(),
	apiKey: string().min(1).optional(),
});

/** llm.discoverModels response value. */
const llmDiscoverModelsValueSchema = object({ models: array(discoveredModelViewSchema) });

/** Zod schemas for the browser-safe subagent domain. */
/** Healthy and diagnostic durable catalog rows. */
const subagentListEntrySchema = union([
	object({
		kind: literal("child"),
		id: sessionIdSchema,
		mode: literal("one-shot"),
		activity: union([literal("running"), literal("inactive")]),
		hasChildren: boolean(),
		label: string().optional(),
	}),
	object({
		kind: literal("child"),
		id: sessionIdSchema,
		mode: literal("continuable"),
		activity: union([literal("running"), literal("inactive")]),
		hasChildren: boolean(),
		label: string(),
	}),
	object({
		kind: literal("diagnostic"),
		id: sessionIdSchema,
		reason: union([literal("corrupt"), literal("unsupported"), literal("unavailable")]),
	}),
]);

object({ parentSessionId: sessionIdSchema });

/** subagent.list response value. */
const subagentListValueSchema = object({
	entries: array(subagentListEntrySchema),
	parentAvailable: boolean(),
});

object({
	parentSessionId: sessionIdSchema,
	childSessionId: sessionIdSchema,
	mode: union([literal("one-shot"), literal("continuable")]),
	beforeSeq: number().int().nonnegative().optional(),
	maxMessages: number().int().positive().optional(),
});

/** subagent.history response value. */
const subagentHistoryValueSchema = object({
	events: array(historyEntrySchema),
	hasMore: boolean(),
	projections: sessionProjectionsBlockSchema.optional(),
});

object({
	parentSessionId: sessionIdSchema,
	childSessionId: sessionIdSchema,
	mode: literal("continuable"),
	content: array(contentBlockSchema),
	clientTimeZone: string().optional(),
});

object({
	parentSessionId: sessionIdSchema,
	childSessionId: sessionIdSchema,
	mode: literal("continuable"),
});

/** subagent.interrupt response value. */
const subagentInterruptValueSchema = object({ accepted: literal(true) });

export {
	subagentListValueSchema,
	subagentHistoryValueSchema,
	subagentInterruptValueSchema,
	hostDescribeValueSchema,
	hostPickDirectoryValueSchema,
	hostListDirectoryValueSchema,
	hostCreateDirectoryValueSchema,
	hostOpenPathValueSchema,
	workspaceListValueSchema,
	workspaceCreateValueSchema,
	workspaceRenameValueSchema,
	workspaceDeleteValueSchema,
	workspaceInsertBeforeValueSchema,
	workspaceInsertSessionBeforeValueSchema,
	workspaceArchiveSessionValueSchema,
	skillListValueSchema,
	agentPresetListValueSchema,
	agentPresetSelectValueSchema,
	agentPresetReadValueSchema,
	agentPresetCopyValueSchema,
	agentPresetOpenDocumentValueSchema,
	agentPresetRemoveValueSchema,
	goalCreateValueSchema,
	goalEditValueSchema,
	goalPauseValueSchema,
	goalResumeValueSchema,
	goalCompleteValueSchema,
	goalClearValueSchema,
	settingsDescribeValueSchema,
	settingsOpenDocumentValueSchema,
	settingsUpdateValueSchema,
	settingsReplaceValueSchema,
	settingsMutateValueSchema,
	credentialsDescribeValueSchema,
	credentialsSetValueSchema,
	credentialsUnsetValueSchema,
	llmProvidersValueSchema,
	llmModelsValueSchema,
	llmDiscoverModelsValueSchema,
};
