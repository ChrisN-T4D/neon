# Software Project Practices for AI Coding Agents

> The reasons and sources behind the coding-practices skill (SKILL.md in the folder above). Researched by Codex from the cited sources, 2026-11-20; reviewed by Claude.

**Scope:** Small to medium Node.js/JavaScript ESM, TypeScript, Python, web front ends, and Docker projects. These are practical defaults, not a mandate to restructure a working codebase. Follow the project’s established conventions unless they conflict with a clear correctness or security need.

## Rules for agents

- **Read before writing.** Inspect the repository instructions, README, package or build configuration, nearby source, and relevant tests before changing files.
- **Follow local conventions.** Match the project’s language, module system, naming, formatter, test style, and existing architecture.
- **Make one focused change.** Keep the diff limited to what the request needs; avoid unrelated cleanup and wholesale rewrites.
- **Keep responsibilities together.** Put code that changes together in the same feature or module; define clear interfaces between modules.
- **Keep dependencies pointed inward.** UI, transport, and storage code can depend on domain logic; domain logic should not depend on a specific UI or database.
- **Centralize deploy-varying settings.** Read hosts, ports, credentials, and other environment-specific values from validated configuration; do not bake them into source.
- **Validate at boundaries.** Check external input and configuration before using them; return useful errors without leaking secrets or internals.
- **Test behavior.** Cover the changed behavior and important edge cases through the narrowest useful tests, adding integration or end-to-end coverage where it verifies real boundaries.
- **Preserve fast feedback.** Prefer deterministic tests with small fixtures; avoid unnecessary network, sleep, global state, and duplicated coverage.
- **Use the project’s tools.** Run the relevant formatter, linter, type checker, and tests; report commands that were not run and why.
- **Document for the next maintainer.** Explain non-obvious reasons in code comments; put setup in the README and durable architectural choices in short ADRs.
- **Treat dependencies and containers as production inputs.** Use lockfiles, review new packages, avoid secrets in source and image layers, and run containers with only needed privileges.
- **Review the diff.** Check for accidental files, generated output, secrets, changed behavior beyond the request, and missing documentation or tests.
- **Keep agent instructions actionable.** Use `AGENTS.md` for project commands, conventions, boundaries, and verification. Use `CLAUDE.md` where Claude Code needs compatible or additional guidance; keep instructions concise and scoped.
- **Do not claim verification you did not perform.** State what you changed, what checks passed, and what remains unverified.

## 1. Project layout and module boundaries

- Start with a small, recognizable structure: separate application code, tests, configuration, documentation, and deployment assets. Keep top-level directories few and named for their purpose.
- Group code by **feature** when changes usually affect a feature end to end—for example, `features/billing/` with its UI, domain logic, and data access. Group by **layer** when layers are stable, reused across features, or the project framework expects it. Avoid mixing both schemes without a clear reason.
- For web apps, keep reusable components distinct from route/page entry points and shared infrastructure. Put business rules in modules that can be tested without rendering the UI.
- Separate core behavior from plugins or adapters when the project needs interchangeable integrations. Define a narrow interface at the boundary; compose concrete implementations near application startup.
- Put deploy-varying configuration in one obvious place; put static tool configuration in the project’s standard manifest where practical (`package.json`, `pyproject.toml`, `tsconfig.json`, or a focused config file).
- Keep tests near source when that makes discovery easier, or in a top-level `tests/` directory when the language or project convention favors it. Python packages commonly use `src/<package>/` with a separate `tests/` directory; follow the packaging tool’s import and test conventions.
- Avoid splitting into many packages, plugins, or layers before there is a real need. A good boundary lets a developer understand a small change by reading a module and its neighbors.

**Why:** Directory structure should expose the system’s concepts and make common changes local. There is no universally correct feature-versus-layer layout: the choice depends on what changes together and how much reuse or substitution is needed. Fowler describes both the value of stable module boundaries and the common UI/domain/data layering; Python’s packaging guide documents the `src` layout.

**Sources:** Martin Fowler, [“Refactoring Module Dependencies”](https://martinfowler.com/articles/refactoring-dependencies.html); Python Packaging Authority, [“Packaging Python Projects”](https://packaging.python.org/en/latest/tutorials/packaging-projects/); Node.js, [“Modules: Packages”](https://nodejs.org/api/packages.html).

## 2. File and function size, naming, cohesion, and coupling

- Give each module one understandable responsibility. Keep related behavior together; avoid “utils,” “helpers,” or “common” buckets that become unrelated dumping grounds.
- Name files, functions, and types for their domain role and behavior. Prefer names that make call sites readable; avoid vague names like `process`, `manager`, and `data` when a specific term is available.
- Keep functions short enough to follow without tracking many branches or hidden side effects. Split when the function has multiple responsibilities, deeply nested control flow, repeated logic, or requires a long explanation to understand.
- Split a file when it contains multiple independent reasons to change, unrelated concepts, or sections that are easier to review separately. Do not split solely to hit an arbitrary line count.
- Keep dependencies explicit and one-directional. Make boundary types and interfaces small; do not make every module depend on a shared global state object.
- Treat a “god file” as a signal: identify distinct responsibilities or dependency cycles, then extract the smallest cohesive module that improves clarity without broad churn.

**Why:** Hard line-count limits are weak proxies for design quality. Cohesion and change locality are more useful: if unrelated work repeatedly touches one file, or one small change requires understanding many modules, reconsider the boundaries. Experts disagree on ideal architecture and abstraction levels; favor simple boundaries that reflect actual change patterns.

**Sources:** Google, [“Documentation Best Practices”](https://google.github.io/styleguide/docguide/best_practices.html); Martin Fowler, [“Refactoring Module Dependencies”](https://martinfowler.com/articles/refactoring-dependencies.html); Martin Fowler, [“Coupling”](https://martinfowler.com/ieeeSoftware/coupling.pdf).

## 3. Configuration and secrets

- Separate code from values that vary by deployment: service URLs, database locations, ports, hostnames, credentials, and feature settings.
- Read runtime configuration from environment variables or the platform’s secret/config service. Provide safe development defaults only where appropriate.
- Parse configuration once at startup, validate it against a schema or explicit checks, and fail early with a message naming the missing or invalid setting—not its secret value.
- Centralize configuration access behind one typed module or settings object. Avoid scattering `process.env` or environment reads throughout business logic.
- Do not commit credentials, private keys, tokens, or production `.env` files. Provide a redacted `.env.example` with variable names and safe sample values.
- Avoid hard-coded hostnames, machine names, user paths, or network locations. Make them explicit settings and document the expected format.
- Treat local and production backing services as replaceable resources; do not make application code depend on one environment’s naming scheme.

**Why:** Centralized, validated settings reduce “works on my machine” failures and make deployment changes independent of code edits. Twelve-Factor recommends environment-based deployment config; secrets managers and platform identities can provide stronger controls than plain environment variables in production.

**Sources:** [The Twelve-Factor App, “Config”](https://12factor.net/config) and [“Backing Services”](https://12factor.net/backing-services); OWASP, [“Secrets Management Cheat Sheet”](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html).

## 4. Testing strategy

- Choose tests by the risk they cover: unit tests for isolated rules, integration tests for component contracts and persistence, and a small set of end-to-end tests for critical user journeys.
- Test observable behavior and public contracts. Avoid asserting private state, call order, or implementation details unless that behavior itself is part of a required contract.
- Cover normal cases, boundary values, invalid input, failure paths, and regressions. Use table-driven or parametrized tests for related cases.
- Use fixtures for meaningful shared setup; keep them small, explicit, and isolated. Prefer per-test data and reset state between tests.
- Keep the default test suite deterministic and fast. Replace external services with focused fakes or local test services where appropriate; reserve slower real-system checks for integration or CI stages.
- Avoid duplicating the same assertion at every test layer. Keep a broader test when it verifies a boundary or behavior that narrow tests cannot.
- Put tests alongside source or in a dedicated test tree according to the language and repository convention; make the test command easy to discover.

**Why:** A pyramid is a useful default because broad tests often cost more and fail less precisely, but it is not a universal test ratio. Fowler notes that the right balance depends on test speed, reliability, and what a “unit” means; Testing Library emphasizes tests that resemble user behavior. Optimize for confidence and feedback time, not a fixed diagram.

**Sources:** Martin Fowler, [“The Practical Test Pyramid”](https://martinfowler.com/articles/practical-test-pyramid.html) and [“On the Diverse And Fantastical Shapes of Testing”](https://martinfowler.com/articles/2021-test-shapes.html); Testing Library, [“Guiding Principles”](https://testing-library.com/docs/guiding-principles/); pytest, [“How to use fixtures”](https://docs.pytest.org/en/stable/how-to/fixtures.html).

## 5. Error handling, logging, and observability

- Handle an error at the layer that can take the right action: recover, retry safely, return an appropriate response, or stop with context.
- Preserve error causes when translating errors. Do not swallow exceptions, return success-shaped fallbacks, or catch broadly without a clear recovery policy.
- Validate external input early and return stable, useful error messages. Keep internal stack traces and sensitive details out of public responses.
- Log meaningful events at service boundaries and failures. Include useful context such as operation, request or correlation ID, and outcome; never log passwords, tokens, or sensitive payloads.
- Write application logs to standard output/error and let the runtime collect them. Use structured logs when the project’s stack supports them.
- Add health checks and metrics only where they answer operational questions: is it running, is it ready, and is it failing or slowing down?
- Avoid logging every low-level event. Keep severity meaningful and make errors diagnosable without flooding logs.

**Why:** Errors are part of the interface between modules and users. Context-rich logs help diagnose production behavior; central collection, metrics, and alerting belong in the deployment environment rather than custom logfile management in the app.

**Sources:** [The Twelve-Factor App, “Logs”](https://12factor.net/logs); Python documentation, [“Logging HOWTO”](https://docs.python.org/3/howto/logging.html); OWASP, [“Input Validation Cheat Sheet”](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html).

## 6. Comments and documentation

- Write comments to explain **why** a non-obvious choice exists, a constraint, or a surprising edge case. Let clear code and names explain what routine code does.
- Keep comments accurate when changing behavior; remove stale comments and commented-out code.
- Put setup, run, test, and deployment instructions in the README. Include prerequisites, common commands, and where configuration comes from.
- Record durable architectural choices in short ADRs when the decision affects structure, dependencies, interfaces, or a hard-to-reverse tradeoff. Include context, decision, and consequences.
- Use API documentation or docstrings for public interfaces where users need them; do not duplicate implementation in prose.
- Keep historical rationale out of incidental source comments. Use Git history for change history and ADRs for enduring decisions.

**Why:** Comments that merely restate code drift quickly; comments explaining constraints preserve knowledge the code cannot show. ADRs keep decision rationale findable without turning every source file into a history log.

**Sources:** Google, [“Documentation Best Practices”](https://google.github.io/styleguide/docguide/best_practices.html); Martin Fowler, [“Architecture Decision Record”](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html).

## 7. Formatting, linting, and type checking

- Use the repository’s existing formatter and linter; configure them once and run them in CI or the project’s standard checks.
- For JavaScript/TypeScript, use the existing combination of Prettier or Biome for formatting and ESLint or Biome for linting. Avoid overlapping tools that fight over the same rules.
- For TypeScript, enable `strict` for new projects; for existing projects, adopt it incrementally when necessary and avoid adding new untyped escape hatches.
- For Python, use a consistent formatter/linter such as Ruff and add mypy or Pyright when static type checking provides value. Ruff is not a substitute for a type checker.
- Set line-length preferences in the project config and follow them. Do not reformat unrelated files just to impose a new limit.
- Treat formatter output as mechanical; review semantic changes separately. Fix or explain suppressions rather than adding broad ignore rules.

**Why:** Automated style checks make code consistent and catch mistakes without relying on reviewers to police formatting. There is no single ideal line length: PEP 8 recommends 79 characters, Ruff defaults to 88, and Prettier’s `printWidth` is a wrapping target rather than a hard cap. Pick one convention and apply it consistently.

**Sources:** ESLint, [“Getting Started”](https://eslint.org/docs/latest/use/getting-started); Prettier, [“Options”](https://prettier.io/docs/options.html); Ruff, [“Configuration”](https://docs.astral.sh/ruff/configuration/) and [“Line length”](https://docs.astral.sh/ruff/rules/line-too-long/); TypeScript, [“Compiler Options”](https://www.typescriptlang.org/docs/handbook/compiler-options); mypy, [“Getting Started”](https://mypy.readthedocs.io/en/latest/getting_started.html).

## 8. Git and change practice

- Make changes as small, self-contained units that address one concern and include the related tests or docs.
- Use a branch or other isolation method when that is the repository’s practice; keep the main working tree understandable.
- Write commit messages that describe the change. Conventional Commits (`feat:`, `fix:`, `docs:`) are optional unless the project uses them.
- Keep diffs reviewable: avoid unrelated formatting, generated files, or broad renames mixed with behavior changes.
- Before handoff, inspect the staged and unstaged diff and summarize behavior changes, checks, and known limitations.
- Do not commit or push unless the user or project instructions authorize that action.

**Why:** Small changes reduce review effort and make regressions easier to trace. Google’s engineering guidance recommends one self-contained change and says there is no universal line threshold; scope and file spread matter as much as line count.

**Sources:** Google Engineering Practices, [“Small CLs”](https://google.github.io/eng-practices/review/developer/small-cls.html) and [“What to look for in a code review”](https://google.github.io/eng-practices/review/reviewer/looking-for/).

## 9. Security hygiene

- Validate and normalize untrusted input at system boundaries; use parameterized database queries and context-appropriate output encoding.
- Keep dependencies necessary and maintained. Commit lockfiles for applications; pin build and deployment inputs where reproducibility or risk requires it.
- Review new packages before adding them: verify the package name, maintainer/source, activity, license, transitive footprint, and need. Do not install a package based only on an agent’s suggestion.
- Run dependency and secret scanning in the project’s normal pipeline where available; update vulnerable dependencies through reviewable changes.
- Use least privilege for runtime identities, CI jobs, and deployment credentials. Prefer short-lived scoped credentials or workload identity over shared long-lived secrets.
- For Docker, use a trusted base image, pin versions or digests according to the project’s update process, keep build context minimal, use build secrets rather than `ARG`/`ENV` for credentials, and run as a non-root user when possible.
- Do not include secrets in source, logs, Docker build arguments, image layers, or committed test fixtures.

**Why:** Dependencies, CI workflows, and container images are part of the software supply chain. Pinning improves reproducibility, while updates and scanning help respond to vulnerabilities; pinning alone does not establish that a version is safe.

**Sources:** OWASP, [“Software Supply Chain Security Cheat Sheet”](https://cheatsheetseries.owasp.org/cheatsheets/Software_Supply_Chain_Security_Cheat_Sheet.html), [“CI/CD Security Cheat Sheet”](https://cheatsheetseries.owasp.org/cheatsheets/CI_CD_Security_Cheat_Sheet.html), and [“Secrets Management Cheat Sheet”](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html); Docker, [“Building best practices”](https://docs.docker.com/build/building/best-practices/).

## 10. Refactoring safely

- Separate refactoring from behavior changes where practical; make one structural change at a time.
- Before changing poorly understood code, add characterization tests for important current behavior, including edge cases that are relied upon.
- Refactor in small steps and run the narrow relevant checks after each step; run the broader suite before handoff.
- Preserve public behavior unless the task explicitly changes it. Call out any behavior that cannot be established from tests or documentation.
- For gradual replacement of a subsystem, route a small boundary or feature at a time to the new implementation, compare behavior where useful, and remove the old path only after confidence grows.
- Avoid full rewrites when an incremental migration can reduce risk and keep the system working.

**Why:** Tests provide a safety net for behavior preservation, while small steps make failures easier to locate. The Strangler Fig pattern is useful for replacing a larger system incrementally, but it is excessive for routine local refactors.

**Sources:** Martin Fowler, [“Refactoring”](https://martinfowler.com/articles/refactoring.html) and [“Strangler Fig”](https://martinfowler.com/bliki/StranglerFigApplication.html); AWS Prescriptive Guidance, [“Strangler fig pattern”](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/strangler-fig.html).

## 11. Guidance specific to AI coding agents

- First inspect `AGENTS.md`, `CLAUDE.md`, README files, package scripts, and the relevant source/tests. Treat repository instructions as project guidance, then verify facts in the code rather than assuming instructions are current.
- Identify the existing architecture and conventions before proposing a new one. Extend the nearest appropriate module; do not introduce frameworks, dependencies, or abstractions without need.
- Keep the diff minimal and task-focused. Do not reformat or rename unrelated code.
- Run the checks that the project defines for the changed areas. If a check is unavailable or too slow, say so instead of implying success.
- Review your own diff for correctness, security, accidental scope, and missing tests or docs before reporting completion.
- Keep project agent instructions concise and operational: build/run/test commands, key architecture boundaries, naming/style rules, generated-file warnings, and verification steps.
- Put durable project rules in the repository’s `AGENTS.md` so Codex and OpenCode can use them; maintain `CLAUDE.md` for Claude Code-specific conventions or compatibility when needed. Avoid duplicating conflicting instructions. Scope nested instructions to the directories they govern.
- Do not put secrets, personal data, long design essays, or speculative future plans in agent instruction files. Link to focused docs or ADRs for details.
- Treat every generated patch as untrusted until it has been read and checked. Never claim a test, type check, or security review passed unless it was actually performed.

**Why:** Coding agents work best when the repository makes its conventions, commands, and boundaries easy to discover. Project instructions provide durable context, while concise rules reduce ambiguity and instruction drift. Tool behavior and supported instruction-file conventions can change, so verify current official documentation for the agent being used.

**Sources:** OpenAI, [“Iterating Development Workflows with Codex”](https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex); OpenCode, [“Instructions”](https://opencode.ai/docs/instructions); Anthropic, [Claude Code documentation](https://docs.anthropic.com/en/docs/claude-code).