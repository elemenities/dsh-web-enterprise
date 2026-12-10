// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Provider-neutral types of the Session and Workspace access capability. */

/** One visible Workspace assignment. Scope identifiers are opaque to Consumers. */
export interface WorkspaceAccessView {
  readonly workspaceId: string
  readonly scopeId: string
  readonly readOnly: boolean
}

/** One selectable Workspace scope supplied by the mounted access Provider. */
export interface WorkspaceScopeView {
  readonly scopeId: string
  readonly label: string
  readonly readOnly: boolean
}

/** Session row accepted by access projections. */
export interface AccessFilterRow {
  readonly sessionId: string
}

/** Caller-specific fields attached to one visible Session row. */
export interface SessionAccessFields {
  readonly scopeId: string
  readonly writable: boolean
}
