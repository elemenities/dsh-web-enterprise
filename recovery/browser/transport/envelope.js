import { string, discriminatedUnion, object, literal, number, array, custom, union, unknown } from "zod";

/**
 * Message-layer zod schemas: the four wire full forms + error body +
 * carrier receipt. The payload slot is unknown in the full-form schemas — business payloads
 * get a second parse dispatched by method (two-level parse discipline).
 * Brand cast point: rpcIdSchema, and only there.
 */
/**
 * RpcId: one brand cast after schema validation (the only cast point in this
 * file). No min-length: the id is an opaque echo token, and rejecting values
 * here would only turn a correlatable error report into a client-side parse
 * failure (the handler substitutes a sentinel when a request's id is unreadable).
 */
const rpcIdSchema = string();

/** Error body: discriminated by code, per-branch details aligned to RpcErrorDetailsMap; details is required. */
const rpcErrorSchema = discriminatedUnion("code", [
	object({
		code: literal("gateway/bad-request"),
		message: string(),
		details: object({}),
	}),
	object({
		code: literal("gateway/internal"),
		message: string(),
		details: object({}),
	}),
	object({
		code: literal("settings/conflict"),
		message: string(),
		details: object({ ns: string(), expected: number(), actual: number() }),
	}),
	object({
		code: literal("bad-request"),
		message: string(),
		details: object({ issues: array(custom()) }),
	}),
	object({
		code: literal("cancelled"),
		message: string(),
		details: object({}),
	}),
	object({
		code: literal("session-not-found"),
		message: string(),
		details: object({ sessionId: string() }),
	}),
	object({
		code: literal("model-unavailable"),
		message: string(),
		details: object({
			provider: string(),
			model: string(),
		}),
	}),
	object({
		code: literal("session-conflict"),
		message: string(),
		details: object({
			sessionId: string(),
			requestedCwd: string(),
			existingCwd: string().optional(),
		}),
	}),
	object({
		code: literal("invalid-time-zone"),
		message: string(),
		details: object({ value: string() }),
	}),
	object({
		code: literal("workspace-attach-failed"),
		message: string(),
		details: object({
			sessionId: string(),
			workspaceId: string(),
		}),
	}),
	object({
		code: literal("workspace-not-found"),
		message: string(),
		details: object({ workspaceId: string() }),
	}),
	object({
		code: literal("workspace-invalid-path"),
		message: string(),
		details: object({ path: string() }),
	}),
	object({
		code: literal("workspace-name-conflict"),
		message: string(),
		details: object({ name: string() }),
	}),
	object({
		code: literal("workspace-move-invalid"),
		message: string(),
		details: object({
			workspaceId: string(),
			sessionId: string(),
			beforeSessionId: string().optional(),
		}),
	}),
	object({
		code: literal("directory-unreadable"),
		message: string(),
		details: object({ path: string() }),
	}),
	object({
		code: literal("directory-exists"),
		message: string(),
		details: object({ path: string() }),
	}),
	object({
		code: literal("directory-create-failed"),
		message: string(),
		details: object({ path: string() }),
	}),
	object({
		code: literal("directory-picker-unavailable"),
		message: string(),
		details: object({ capability: string() }),
	}),
	object({
		code: literal("agent-preset-read-only"),
		message: string(),
		details: object({
			agentPreset: string(),
			reason: string(),
		}),
	}),
	object({
		code: literal("agent-preset-locked"),
		message: string(),
		details: object({
			sessionId: string(),
			agentPreset: string(),
		}),
	}),
	object({
		code: literal("agent-preset-conflict"),
		message: string(),
		details: object({
			sessionId: string(),
			requestedPreset: string(),
			existingPreset: string().optional(),
		}),
	}),
	object({
		code: literal("agent-preset-not-found"),
		message: string(),
		details: object({
			agentPreset: string(),
			available: array(string()),
		}),
	}),
	object({
		code: literal("agent-preset-invalid"),
		message: string(),
		details: object({
			agentPreset: string(),
			reason: string(),
		}),
	}),
	object({
		code: literal("agent-busy"),
		message: string(),
		details: object({ reason: string() }),
	}),
	object({
		code: literal("attachment-error"),
		message: string(),
		details: object({ reason: string() }),
	}),
	object({
		code: literal("queue-item-not-found"),
		message: string(),
		details: object({ itemId: string() }),
	}),
	object({
		code: literal("steer-unavailable"),
		message: string(),
		details: object({ itemId: string() }),
	}),
	object({
		code: literal("command-error"),
		message: string(),
		details: object({}),
	}),
	object({
		code: literal("unknown-command"),
		message: string(),
		details: object({}),
	}),
	object({
		code: literal("settings-rejected"),
		message: string(),
		details: object({ ns: string() }),
	}),
	object({
		code: literal("settings-not-exposed"),
		message: string(),
		details: object({ ns: string() }),
	}),
	object({
		code: literal("settings-conflict"),
		message: string(),
		details: object({
			ns: string(),
			expected: number(),
			actual: number(),
		}),
	}),
	object({
		code: literal("credential-rejected"),
		message: string(),
		details: object({ ref: string() }),
	}),
	object({
		code: literal("model-discovery-failed"),
		message: string(),
		details: object({
			settingsNs: string(),
			baseURL: string().optional(),
		}),
	}),
	object({
		code: literal("title-invalid"),
		message: string(),
		details: object({ sessionId: string() }),
	}),
	object({
		code: literal("fork-unavailable"),
		message: string(),
		details: object({ sessionId: string() }),
	}),
	object({
		code: literal("subagent-parent-unavailable"),
		message: string(),
		details: object({ parentSessionId: string() }),
	}),
	object({
		code: literal("subagent-not-found"),
		message: string(),
		details: object({
			parentSessionId: string(),
			childSessionId: string(),
		}),
	}),
	object({
		code: literal("subagent-catalog-diagnostic"),
		message: string(),
		details: object({
			parentSessionId: string(),
			childSessionId: string(),
			reason: union([literal("corrupt"), literal("unsupported"), literal("unavailable")]),
		}),
	}),
	object({
		code: literal("subagent-not-resumable"),
		message: string(),
		details: object({ childSessionId: string() }),
	}),
	object({
		code: literal("subagent-unauthorized"),
		message: string(),
		details: object({ childSessionId: string() }),
	}),
	object({
		code: literal("subagent-delivery-unavailable"),
		message: string(),
		details: object({ childSessionId: string() }),
	}),
	object({
		code: literal("internal"),
		message: string(),
		details: object({}),
	}),
]);

/**
 * Business success/failure result schema (generic, reusable).
 * @param value - Schema for the business value.
 * @returns Schema for RpcResult<T>.
 */
function rpcResultSchema(value) {
	return union([
		object({
			ok: literal(true),
			value,
		}),
		object({
			ok: literal(false),
			error: rpcErrorSchema,
		}),
	]);
}

/** ClientRequest full form (payload stays wide — the business layer runs the second parse). */
const clientRequestSchema = object({
	type: literal("client-request"),
	rpcId: rpcIdSchema,
	method: string(),
	payload: unknown(),
});

/** ServerResponse full form (result.value stays wide). */
const serverResponseSchema = object({
	type: literal("server-response"),
	rpcId: rpcIdSchema,
	result: rpcResultSchema(unknown().optional()),
});

/** ServerRequest full form (payload stays wide). */
const serverRequestSchema = object({
	type: literal("server-request"),
	rpcId: rpcIdSchema,
	method: string(),
	payload: unknown(),
});

discriminatedUnion("type", [
	clientRequestSchema,
	serverResponseSchema,
	serverRequestSchema,
	object({
		type: literal("client-response"),
		rpcId: rpcIdSchema,
		result: rpcResultSchema(unknown().optional()),
	}),
]);

/** Carrier receipt schema. */
const rpcReceiptSchema = union([
	object({ accepted: literal(true) }),
	object({
		accepted: literal(false),
		reason: union([literal("not-pending"), literal("bad-response")]),
	}),
]);

export { serverResponseSchema, rpcReceiptSchema };
