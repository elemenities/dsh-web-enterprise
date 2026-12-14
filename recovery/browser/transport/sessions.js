import {
	string,
	object,
	number,
	unknown,
	array,
	literal,
	boolean,
	lazy,
	discriminatedUnion,
	looseObject,
	record,
	union,
} from "zod";

/**
 * Return the longest prefix containing at most `maximum` Unicode code points.
 * @param value - text to bound.
 * @param maximum - non-negative code-point limit.
 * @returns `value` unchanged when it fits, otherwise a code-point-safe prefix.
 */
function truncateUnicodeCodePoints(value, maximum) {
	let count = 0;
	let end = 0;
	for (const codePoint of value) {
		if (count === maximum) return value.slice(0, end);
		count++;
		end += codePoint.length;
	}
	return value;
}

/**
 * sessions domain zod schemas (names derived from map keys: sessionListRequestSchema /
 * sessionListValueSchema). SessionEvent passthrough = strict envelope (type/seq/time) + wide
 * data: the merge-extensible event API keeps an unknown-type branch at the union level,
 * with no field-level passthrough. SessionId brand cast point: sessionIdSchema, and only there.
 */
/** SessionId: one brand cast after schema validation (the only cast point in this domain). */
const sessionIdSchema = string().min(1);

/** MessageId: one brand cast after non-empty string validation. */
const sessionMessageIdSchema = string().min(1);

/**
 * WorkspaceId: the workspace domain's one brand cast. Hosted here rather
 * than in workspace.schema because session.create references it while
 * workspace.schema references sessionIdSchema — schema modules must stay a
 * DAG (both casts used at module top level; a cycle is a load-time TDZ).
 */
const workspaceIdSchema = string().min(1);

/** SessionEvent passthrough: strict envelope, wide data (the client fold handles unknown types via its documented default). */
const sessionEventSchema = object({
	type: string(),
	seq: number().int().nonnegative(),
	time: number(),
	data: unknown(),
	sourceEventSeqs: array(number()).optional(),
	surfaceOp: unknown().optional(),
	ignorable: literal(true).optional(),
});

/** SessionSummary row of session.list (`projections` reuses the history block's shape and schema). */
const sessionSummarySchema = object({
	sessionId: sessionIdSchema,
	updatedAt: number(),
	running: boolean(),
	blank: boolean(),
	parentSessionId: sessionIdSchema.optional(),
	origin: literal("subagent").optional(),
	cwd: string().optional(),
	agentPreset: string().optional(),
	projections: lazy(() => sessionProjectionsBlockSchema).optional(),
});

object({ cursor: string().optional() });

/** session.list response value. */
const sessionListValueSchema = object({ items: array(sessionSummarySchema) });

object({
	query: string()
		.trim()
		.min(1)
		.max(500)
		.refine((query) => !query.includes("\0"), { message: "search query must not contain NUL" }),
});

/** session.search response value. */
const sessionSearchValueSchema = object({
	items: array(
		object({
			sessionId: sessionIdSchema,
			snippet: string().refine((snippet) => truncateUnicodeCodePoints(snippet, 240) === snippet, {
				message: `search snippet must contain at most 240 Unicode code points`,
			}),
		}),
	).max(20),
	hasMore: boolean(),
});

object({
	workspaceId: workspaceIdSchema.optional(),
	cwd: string().optional(),
	sessionId: sessionIdSchema.optional(),
	agentPreset: string().optional(),
}).refine((payload) => payload.workspaceId === undefined || payload.cwd === undefined, {
	message: "session.create accepts workspaceId or cwd, not both",
});

/** session.create response value. */
const sessionCreateValueSchema = object({
	sessionId: sessionIdSchema,
	agentPreset: string().optional(),
});

object({
	sessionId: sessionIdSchema,
	title: string(),
});

/** session.rename response value (the normalized accepted title and its event seq). */
const sessionRenameValueSchema = object({
	title: string().min(1),
	seq: number().int().nonnegative(),
});

object({
	sessionId: sessionIdSchema,
	atSeq: number().int().nonnegative().optional(),
});

/** session.fork response value (the child session id). */
const sessionForkValueSchema = object({ sessionId: sessionIdSchema });

object({
	sessionId: sessionIdSchema,
	beforeSeq: number().int().nonnegative().optional(),
	maxMessages: number().int().positive().optional(),
});

/** Complete provider/model selection. */
const modelSelectionSchema = object({
	provider: string().min(1),
	model: string().min(1),
	reasoningEffort: string().min(1).optional(),
});

/** Exact-model reasoning metadata. */
const modelReasoningSchema = object({
	efforts: array(
		object({
			id: string().min(1),
			name: string().min(1),
			description: string().optional(),
		}),
	).min(1),
	defaultEffort: string().min(1).optional(),
});

/** One advisory model entry inside a provider group. */
const modelCatalogModelSchema = object({
	id: string().min(1),
	name: string().min(1),
	description: string().optional(),
	reasoning: modelReasoningSchema.optional(),
});

/** One successfully loaded provider group. */
const modelProviderGroupSchema = object({
	id: string().min(1),
	name: string().min(1),
	models: array(modelCatalogModelSchema),
});

/** One provider-local catalog failure. */
const modelCatalogFailureSchema = object({
	id: string().min(1),
	name: string().min(1),
	message: string(),
});

/**
 * ToolEventView passthrough: lock only the `for` discriminant and the presence
 * of a card-tagged `view` object. The view interior is a host-computed product
 * the client reads without echoing back; deep-validating it would hand-copy
 * the dsh-tools vocabulary into this schema and drift with it.
 */
const toolEventViewSchema = discriminatedUnion("for", [
	object({
		for: literal("call"),
		view: looseObject({ card: string() }),
	}),
	object({
		for: literal("result"),
		view: looseObject({ card: string() }),
	}),
]);

/** One session.history item: the session event plus its optional host-computed tool view. */
const historyEntrySchema = object({
	event: sessionEventSchema,
	view: toolEventViewSchema.optional(),
});

/**
 * Projection baseline passthrough: `values` stays a wide record — each value
 * was already parsed by its provider's own schema on the host side, and
 * deep-validating here would import every domain's schema into the carrier.
 */
const sessionProjectionsBlockSchema = object({
	asOfSeq: number().int().min(-1),
	values: record(string(), unknown()),
});

object({
	blank: boolean(),
	lastPromptAt: number().nullable(),
});

object({
	maxImageBytes: number().int().positive(),
	maxImagesPerMessage: number().int().positive(),
	maxMessageImageBytes: number().int().positive(),
	maxImagePixels: number().int().positive(),
	mediaTypes: array(string()),
});

/** session.history response value (projections rides the tail page only). */
const sessionHistoryValueSchema = object({
	events: array(historyEntrySchema),
	hasMore: boolean(),
	projections: sessionProjectionsBlockSchema.optional(),
});

object({ sessionId: sessionIdSchema });

/** session.models response value. */
const sessionModelsValueSchema = object({
	current: modelSelectionSchema,
	routable: boolean(),
	groups: array(modelProviderGroupSchema),
	failures: array(modelCatalogFailureSchema),
});

object({
	sessionId: sessionIdSchema,
	provider: string().min(1),
	model: string().min(1),
	reasoningEffort: string().min(1).optional(),
});

/** session.selectModel response value. */
const sessionSelectModelValueSchema = object({ selected: modelSelectionSchema });

/** ContentBlock passthrough: core is merge-extensible — the type discriminant envelope is strict, the rest stays wide. */
const contentBlockSchema = looseObject({ type: string() });

/** Raster image media types accepted by the version-one browser wire. */
const imageMediaTypeSchema = union([
	literal("image/png"),
	literal("image/jpeg"),
	literal("image/webp"),
	literal("image/gif"),
]);

/** Prompt wire content is intentionally narrower than merge-extensible durable core content. */
const promptContentPartSchema = discriminatedUnion("type", [
	object({
		type: literal("text"),
		text: string(),
	}),
	object({
		type: literal("image"),
		mediaType: imageMediaTypeSchema,
		data: string(),
		name: string().optional(),
	}),
]);

object({
	sessionId: sessionIdSchema,
	mode: union([literal("queue"), literal("steer")]),
	content: array(promptContentPartSchema),
	clientTimeZone: string().optional(),
});

/** session.prompt response value (the command slot appears only when the prompt dispatched a slash command). */
const sessionPromptValueSchema = object({
	accepted: literal(true),
	command: object({
		kind: literal("success"),
		text: string().optional(),
	}).optional(),
});

/** Opaque attachment id after string-shape validation. */
const attachmentIdSchema = string().min(1);

/** Durable image reference returned from the authenticated session lookup. */
const imageAttachmentRefSchema = object({
	attachmentId: attachmentIdSchema,
	mediaType: imageMediaTypeSchema,
	bytes: number().int().positive(),
	width: number().int().positive(),
	height: number().int().positive(),
	name: string().optional(),
});

object({
	sessionId: sessionIdSchema,
	attachmentId: attachmentIdSchema,
});

/** session.attachment response value. */
const sessionAttachmentValueSchema = object({
	attachment: imageAttachmentRefSchema,
	data: string(),
});

object({
	sessionId: sessionIdSchema,
	itemId: sessionMessageIdSchema,
	action: discriminatedUnion("kind", [
		object({
			kind: literal("edit"),
			content: array(contentBlockSchema),
		}),
		object({ kind: literal("remove") }),
		object({ kind: literal("steer") }),
	]),
});

/** session.updateQueue response value. */
const sessionUpdateQueueValueSchema = object({ accepted: literal(true) });

object({ sessionId: sessionIdSchema });

/** session.cancel response value. */
const sessionCancelValueSchema = object({ accepted: literal(true) });

export {
	sessionIdSchema,
	workspaceIdSchema,
	contentBlockSchema,
	modelProviderGroupSchema,
	modelCatalogFailureSchema,
	historyEntrySchema,
	sessionProjectionsBlockSchema,
	sessionListValueSchema,
	sessionSearchValueSchema,
	sessionCreateValueSchema,
	sessionHistoryValueSchema,
	sessionModelsValueSchema,
	sessionSelectModelValueSchema,
	sessionRenameValueSchema,
	sessionForkValueSchema,
	sessionPromptValueSchema,
	sessionAttachmentValueSchema,
	sessionUpdateQueueValueSchema,
	sessionCancelValueSchema,
};
