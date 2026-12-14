# Initial discovery — M21.A

Snapshot: 2026-12-14. This supplements the [source assessment](2026-12-14-repository-and-milestones.md); it is not a runtime acceptance report. Machine-readable record: [supported versions](../../compatibility/supported-versions.json).

## Provenance

| Source | Evidence |
|---|---|
| Product | `elemenities/dsh-web-enterprise` on `main`, HEAD and local `origin/main` both `ac9fef81d65e667ccf66967ed3608f1a0da2a911`. Parent commit `051d15568f5e0d753b8fad5cb5d6e8b34eb50a39` integrated M15–M20. Tracked files clean at capture; pre-existing untracked `RC1_ACCEPTANCE_PLAN.md` and the source assessment preserved. The new `.agents/prompts/milestones/` packets were being prepared separately. |
| Enterprise parent | `git merge-base HEAD 380c7f06317119e2bbfe8c7908931e8032f86bf7` returned that exact commit, the parent tip recorded in the earlier assessment. This proves local ancestry, not a refresh of `Chammoon/dsh-web-enterprise`. |
| DSH upstream | `git rev-parse 'refs/tags/dsh-v0.3.0-rc.1^{commit}'` → `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` for `deepseek-ai/deepseek-harness`. The original target remains a candidate. No parent sync or runtime upgrade. |

The private ESM package `@duiba/dsh-web-enterprise@0.1.0-rc.5` declares `>=0.2.2-rc.5 <0.4.0` for DSH, not the older discovery range. Its `repository.url` still points to `Chammoon/web-enterprise`. Neither declaration establishes compatibility. The operating pack postdates the [migration note](../migration-dsh-0.3.0-rc.1.md). Before M21, `docs/` held the migration note and prior analysis, not durable project state.

## Inventory

Run from the fork root under Bash on Linux. Each result hashes sorted `sha256sum` lines (digest, two spaces, relative path, LF). The first set corresponds to the source membership expected by `acceptance/rc1-release-gate.mjs:validatePack`; the second adds testing and security inputs. Neither hashes a tarball. No temporary output filename or machine-specific absolute path enters the digest.

```sh
set -o pipefail
export LC_ALL=C
find lib src cordis.patch.yml package.json README.md -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
find lib src acceptance test cordis.patch.yml package.json README.md SECURITY.md -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

| Set | Files | SHA-256 of inventory |
|---|---:|---|
| Package inputs: 18 `lib`, 61 `src`, patch, manifest, README | 82 | `bf0ce2186113e6545acd05bdc64cb6d12c215ee1f88052b049dae357b0a8458a` |
| Verification inputs: package inputs + 24 `acceptance`, 10 `test`, SECURITY | 117 | `e46775b72ff43a2e3b2abc722a5212a9d711c53480f113161b053ff8ba25b2f4` |

Git tree IDs are different identifiers: `git rev-parse HEAD:lib HEAD:src` yields `59bad8a876fa92a8f0cbe26dad45183b0324db13` and `b2faa78d034317e93bb2c55ac7769d51073adf6a`. The earlier report’s “Sources and artifact record” lists registry integrity declarations for the CLI, base and web app, not downloaded-byte verification. Record package integrity and both actual lock digests separately at M21.E.

## Resolver and build state

- `node --version` → `v26.1.0`. The package manifest associated with `readlink -f "$(command -v dsh)"` identifies `@deepseek-ai/dsh@0.3.0-rc.1`, requiring `^24.22.3 || >=26.13.1`. The selected Node is **below that floor**. This is package metadata, not proof of a working CLI or loaded profile. No workstation profile serves as an acceptance fixture.
- No checkout lock or local dependency installation was identified. From the root, `import.meta.resolve` could resolve none of the 26 declared peer package roots. `ws` and `zod` are direct dependencies. Do not borrow global peers or change the operator's installation. The attended script selects Node 26.13.1 in a disposable environment. Capture actual paths, symlinks, loaded plugin order, browser bindings and a single Cordis identity there.
- The [feature map](../architecture/LEGACY-FEATURE-MAP.md) identifies the shipped API, patch, test and data surfaces. `src/bundle/web-enterprise/index.ts` explicitly marks the source tree as documentation only. Do not rebuild over `lib`. No product build script, lock or reproducible build evidence; historical tree `a4e652bc92b14b7a2fe37b2fd11f16527ec7c1d5` is a recovery lead, not a drop-in build.
- The manifest declares MIT. No root license text was identified. Bundled third-party notices, including the embedded client dependencies, need provenance review before redistribution. No release, rollback artifact or accepted pairing has been established.

See [offline verification](../verification/M21.md) and [transition decision](../architecture/ADR-001-fork-transition.md) for what may proceed and what remains blocked.
