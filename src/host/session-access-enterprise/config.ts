// DOCUMENTATION ONLY — lib/ is the source of truth. The original monorepo (Chammoon/web-enterprise) is unavailable; src/ cannot be built.
/** Session-access deployment configuration. */

/** Configurable filesystem location for automatically provisioned Personal Workspaces. */
export interface Config {
  /** Absolute parent directory containing one private directory per user id. */
  personalWorkspaceRoot: string
}
