# P7 · Product Engineering Blueprint

## Goal

P7 upgrades the delivery path from free-form multi-agent code generation to a product-aware, design-first engineering process. The confirmed Product Engineering Blueprint is the single source of truth for architecture, files, ownership, module interfaces, UI design rules, commands and delivery constraints.

## Product archetype is not workflow preset

Product archetype describes what is being built. Workflow preset describes how the orchestrator supervises and schedules work. They are independent dimensions.

| Product archetype | Minimum architecture | Typical use |
| --- | --- | --- |
| `static_web` | HTML + CSS + browser JavaScript; no package manager or bundler | Landing page, simple timer, static calculator |
| `lightweight_app` | Small framework/toolchain only when state or component needs justify it | Multi-view interactive browser app |
| `complex_web` | Component framework, routing/state strategy, build and test commands | Multi-page product with complex state |
| `fullstack_app` | Explicit frontend, backend, API contracts and persistence choice | Accounts, remote data, multi-user workflows |
| `cli_tool` / `library` / `automation` | Runtime-native entry point and tests; no browser stack by default | Command line, reusable package, scheduled jobs |
| `desktop_app` / `mobile_app` | Platform-specific runtime and packaging | Desktop or native mobile client |

Classify complexity separately as simple, moderate or complex. Authentication, remote APIs, persistence, multi-user collaboration, real-time updates, deployment topology and complex client state are evidence for increasing complexity; product keywords alone are not.

## Blueprint contract

A confirmed blueprint contains:

- `productType`, `complexity` and a concise evidence-based rationale.
- `architecture`: frontend/backend framework, database, build tool, package manager, runtime and truthful start/build/test commands.
- `files`: complete target file list, purpose, required/optional status, action and one `ownerModuleId` per file.
- `designSystem`: visual direction, CSS custom-property color tokens, typography, spacing, layout, components, interaction states, responsive rules and accessibility.
- `rules.must` / `rules.mustNot`: constraints all agents must obey.

For non-visual products, design-system fields can be empty with an explicit not-applicable rationale. A static web product must not be upgraded to React/Vite/TypeScript merely to look like a conventional software project.

## Data flow

1. Designer generates the structured blueprint alongside modules, interfaces, requirements traceability and acceptance methods.
2. Design validation checks unique file paths, module ownership, file-action consistency, architecture/product-type consistency and CSS token syntax.
3. The confirmed-design projection preserves module IDs. The blueprint is passed into GoalSpec without regenerating or guessing IDs.
4. PM emits one task slice per confirmed module when a blueprint exists. Each slice carries its module ID, exact owned file paths and all associated requirement references. The worker concurrency limit controls simultaneous execution, not the number of design modules.
5. Every task prompt receives the same authoritative blueprint. Agents may not change framework, file ownership, public contracts or design tokens independently.
6. A dedicated `P1.SCAFFOLD` task runs after shared-contract planning (and any configured human approval) but before `P1.CKPT`. It creates only required blueprint files marked `action=create`; the checkpoint commits that skeleton before any `P2` module worker is forked. Existing files marked `modify` or `reuse` are not recreated. Frontend, backend, persistence, tester and integrator roles follow the same file and interface contracts.
7. Project-integrity checks verify required files, entry points, imports, dependencies and declared CSS color tokens.
8. Acceptance remains fail-closed: every AC needs a passing result and evidence before the product can be downloaded. UI acceptance should use a real browser when available; if it cannot be run, the relevant AC remains unverified and must not be reported as passed.

## File ownership and PM rules

- A blueprint file has exactly one module owner.
- A module's PM slice must include every file owned by that module and no file owned by another module.
- A module's related FR references must remain together in its slice.
- Module count may exceed the worker concurrency limit; the scheduler limits active workers.
- Legacy workflows without a blueprint retain their existing structural PM behavior.

## UI/UX acceptance

For UI products, the tester should verify:
- shared CSS custom-property tokens are present in stylesheets;
- the agreed typography, spacing and layout are applied consistently;
- the primary user journey works in a real browser;
- applicable idle/loading/empty/error/disabled/success states are visible and usable;
- desktop and narrow viewport layouts do not introduce unintended horizontal scrolling;
- keyboard navigation and accessible names work for interactive controls.

Record the browser, viewport, actions, result and evidence path for each UI-related AC. Do not fabricate screenshots or mark unexecuted checks as passed.

## Verification

Run from repository root using Node.js 24.4 or later:

```powershell
npm run setup
npm run typecheck
npm run verify:gates
npm test
```

The root package preflight checks the Node version before these commands. The Windows Git worktree integration gate allows a longer timeout for checkpoint commits because filesystem scanning and endpoint protection can slow Git operations.

## Compatibility and rollout

- P7 is based on `fix/P6-project-integration-preflight`; P0-P6 behavior remains the compatibility baseline.
- Existing GoalSpec snapshots without `engineeringBlueprint` remain readable.
- Newly generated design revisions must include a valid blueprint.
- Existing workflow presets remain unchanged and are not reused as product archetypes.
- P7 remains a draft pull request until local typecheck and all verification gates pass.
