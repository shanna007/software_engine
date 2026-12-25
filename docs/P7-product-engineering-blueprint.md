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

## Four web product strategies

The four browser-product types are deliberately distinct and must be selected from requirements, not keywords:

| Product type | Default engineering strategy | Backend/API |
| --- | --- | --- |
| `static_web` | HTML + CSS + browser-native JavaScript; no package manager or bundler | None |
| `lightweight_app` | Prefer browser-native code; introduce the smallest frontend toolchain only when component/state needs justify it | None by default; LocalStorage/IndexedDB are client storage, not a backend |
| `complex_web` | React/Vue/Svelte with explicit routing/state, build and test strategy | Optional; complex frontend does not imply a server |
| `fullstack_app` | Frontend + backend + database, with an executable local integration path | Required; define HTTP API contracts |

A product must not become full-stack merely because it is a website or displays data. User identity, server-side business rules, shared remote persistence, multi-user collaboration or other explicit server requirements are the evidence for full-stack classification.

## API is not the same as a module interface

P7 distinguishes two contract layers and must not mix them:

- **HTTP/business API**: a network boundary between browser/client and a server. It exists only when the confirmed architecture includes a backend and the blueprint declares an interface with `kind: "http"`.
- **In-process/module contract**: function/type/file/event contracts between frontend modules or browser scripts. These are required for modular code, but do not create an HTTP server, REST route, database or API agent.

For each HTTP interface, the design contract and generated API reference must state all of the following:

| Field | Rule |
| --- | --- |
| Interface ID | Stable unique ID, e.g. `api-task-list`; referenced by provider and consumers |
| Method | Uppercase HTTP method: GET, POST, PUT, PATCH or DELETE |
| Path | `/api/<plural-resource>`, kebab-case path segments; path parameters use `:id` |
| Request | Explicit path/query/body schema; GET/DELETE must not invent a request body |
| Response | Explicit success status and JSON response schema |
| Errors | Shared shape `{code, message, details?}`; document relevant 400/401/403/404/409/422/500 cases |
| Auth | Explicitly `none` or name the required mechanism; never silently assume authentication |
| Side effects | State persistence, external calls, emitted events and idempotency expectations |

Naming rules are deterministic: files/directories and CSS classes use kebab-case; functions and JSON fields use camelCase; types and UI components use PascalCase; CSS variables use `--kebab-case`; HTTP paths use `/api` plus kebab-case plural resources. TypeScript/JavaScript imports must use the exact exported symbol and a resolvable relative path. Do not create a shared type import unless the source file is present in the blueprint and owned by a designated module.

A blueprint interface currently has a compact cross-runtime representation. For `kind: "http"`, its `name` must be the canonical `/api/path` string and `input`, `result`, `failure`, and `sideEffects` must contain the corresponding structured details above. For non-HTTP interfaces, `name` is the exact exported symbol or canonical file/event identifier, and `sourceFile` is the sole provider-owned source of truth.

## Module interface and naming contract

A blueprint now carries a structured `interfaces` list in addition to the design body's interface rationale. Each entry specifies:

- `id`: stable interface ID, matching the design body's top-level interface ID.
- `name`: exact exported function/type or HTTP path; never a free-form alias.
- `providerModuleId` and `consumerModuleIds`: provider and every consumer.
- `kind`: function, type, CLI, HTTP, file or event; frontend module calls are not automatically HTTP APIs.
- `sourceFile`: exact provider-owned implementation file, also present in the blueprint file list.
- `input`, `result`, `failure`, `sideEffects`: concrete input shape, result shape, failure semantics and side effects.

New blueprints must also include the canonical `namingConventions` object:

| Element | Required convention |
| --- | --- |
| Files and directories | kebab-case |
| Functions | camelCase |
| Types and React/Vue components | PascalCase |
| CSS classes | kebab-case |
| CSS custom properties | --kebab-case |
| HTTP API paths | /api + kebab-case |
| JSON fields | camelCase |

The design validator rejects missing interface mirrors, provider/consumer mismatches, source files not owned by the provider, missing implementation files and non-canonical naming. Project preflight additionally checks that a declared function is actually exported from its declared source file. Legacy frozen blueprints remain readable; newly generated designs must satisfy the expanded contract.

## Blueprint contract

A confirmed blueprint contains:

- `productType`, `complexity` and a concise evidence-based rationale.
- `architecture`: frontend/backend framework, database, build tool, package manager, runtime and truthful start/build/test commands.
- `files`: complete target file list, purpose, required/optional status, action and one `ownerModuleId` per file.
- `interfaces`: exact provider/consumer, kind, exported name or API path, implementation source file, input/result/failure/side-effect semantics.
- `namingConventions`: one project-wide naming policy for files, functions, types, components, CSS and API/JSON fields.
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

## Failure classification and deterministic recovery

P7 must keep structural integration, dependency preparation, compilation and acceptance as separate gates. A later gate must not compensate for a failure that belongs to an earlier layer.

| Layer | Examples | Required response |
| --- | --- | --- |
| P2 integration preflight | Missing HTML entry, broken local import, missing stylesheet, undeclared direct dependency, missing exported symbol | Parse the diagnostic, resolve provider/consumer ownership and requeue only the responsible module owner(s) |
| Dependency bootstrap | Missing lockfile, package/lock mismatch, peer conflict, registry/network failure | Classify as manifest/lock, peer compatibility or environment failure; do not treat every npm failure as a source-code defect |
| P3 deterministic gate | TypeScript diagnostics, bundler errors, test failures | Extract source paths and diagnostic codes; route source defects to the owning module, shared-contract defects to the contract provider and test failures to the test owner |
| Product acceptance | User journey, browser rendering, responsive/accessibility behavior | Verify each AC independently; never infer browser behavior from a successful TypeScript build |

### Repair routing rules

- A diagnostic containing a source path must first map to the file's unique blueprint owner.
- For `dependency_missing`, route both the importing source owner and the unique manifest/lockfile owner when both are writable in Phase 2. If the manifest is owned by the scaffold phase, route through the designated integration owner rather than asking a consumer to edit outside its file scope.
- For missing exports and type mismatches, inspect the declared provider contract and route the provider owner plus only affected consumers. Do not rename imports to an arbitrary symbol merely to silence the compiler.
- For unmatched diagnostics, use at most one integration owner. Never broadcast the same failure to every worker.
- Every repair attempt must record changed paths, owner, diagnostic IDs closed, command and exit code. If the same normalized diagnostic recurs without a relevant file change, stop automatic retry and escalate with the repeated-diagnostic evidence.

### npm lockfile policy

- `npm ci` is the clean-install verification command and must fail when `package.json` and `package-lock.json` are out of sync.
- When a generated manifest and lockfile are intentionally changed, run `npm install --include=dev --no-audit --no-fund` to regenerate the lockfile, then run `npm ci --include=dev --no-audit --no-fund` to prove that the committed pair is reproducible.
- Do not use `--package-lock=false`, delete the lockfile, clear the npm cache, or switch registries as an automatic response to EUSAGE/EINTEGRITY. Network, registry, authentication and integrity failures must be reported as environment/bootstrap failures with their original output.
- Only the unique owner of `package.json` and the lockfile may modify them. A source-module worker must not install packages or silently rewrite the manifest.

### Deterministic gate policy

- Use only build/test commands declared by the confirmed blueprint or actual project scripts. A web keyword alone must never select `npm run build` or `npm test`.
- A static browser product without a build toolchain may use a lightweight repository check such as `git diff --check`; this is not a substitute for browser-based AC verification.
- Preserve the raw command, working directory, exit code, timeout state and complete output. Do not retry an unchanged failing command as though it were a repair.
- TypeScript errors should be grouped by diagnostic code and source path: module resolution/export, type mismatch, compiler configuration and unused symbol. Route each group to its actual owner before rerunning the gate.

## Compatibility and rollout

- P7 is based on `fix/P6-project-integration-preflight`; P0-P6 behavior remains the compatibility baseline.
- Existing GoalSpec snapshots without `engineeringBlueprint` remain readable.
- Newly generated design revisions must include a valid blueprint.
- Existing workflow presets remain unchanged and are not reused as product archetypes.
- P7 remains a draft pull request until local typecheck and all verification gates pass.


## Engineering strategy decision rules

The designer must decide in this order and record evidence in `rationale`:

1. Does the product need server-side execution, shared remote persistence, user identity, multi-user collaboration, secret-bearing integrations or server-owned business rules? If yes, select `fullstack_app` and define HTTP interfaces. Do not infer a backend from the word “website”.
2. If no backend is needed, does the product need complex routing, many reusable components, sophisticated client state or a substantial frontend test/build pipeline? If yes, select `complex_web`; otherwise continue.
3. If the product is a small browser interaction tool with modest state, select `lightweight_app`. Use browser storage where appropriate; local persistence is not a database server.
4. If the deliverable is a simple page or single-purpose browser interaction, select `static_web` and deliver directly runnable HTML/CSS/JS.

When the user explicitly requests a stack, preserve it unless it conflicts with a hard requirement and explain the conflict. If evidence is insufficient, record an assumption or ask for clarification rather than silently upgrading the architecture.


## P7 集成稳定性增量（2026-12-23）

本次增量不新增 P8，不改变既有阶段拓扑、数据库结构或 API：

- **文件所有权闭环**：Agent 提示词明确要求先读取调用方/实现方契约；只能修改当前 fileScope 且归当前 owner 的文件。需要跨模块修改时输出目标文件、owner、接口变化和复验方式，由编排器定向派发。
- **依赖冲突治理**：依赖 Agent 必须检查 manifest、锁文件、包管理器及 ERESOLVE 冲突双方；禁止猜版本、latest、force/legacy-peer-deps 和无依据跨主版本升级。共享 manifest/锁文件只能由唯一 owner 修改。
- **诊断路由收敛**：结构诊断按实际路径匹配责任任务；没有路径命中时不再广播给全部 Phase 2 Agent，而是最多交给一个集成责任节点；没有集成节点则不自动扩大返工范围。
- **返工证据**：提示词要求区分代码问题与环境问题，记录修改文件、接口影响、诊断关闭情况、命令及退出码；未执行的命令必须明确标记未执行。
- **验证边界**：结构预检、依赖准备、确定性 build/test、逐条 AC 验收仍是不同层次。Agent 自述成功不能替代门禁退出码和 AC 证据。

说明：单个编码 Agent 的节点内重试次数（当前固定最多 3 次）与工作流级 maxReworkIterations 是两套预算。不能简单把两者同时调大；应先降低错误路由和共享文件竞争，再根据实际失败日志评估是否需要单独配置节点重试预算。
