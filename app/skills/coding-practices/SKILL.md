---
name: coding-practices
description: How to structure, change, test and review code in a project. Load it before any coding work (a feature, a fix, a refactor, a Job Board card), and use its checklist before saying the work is done.
---
# Coding practices
These are defaults; the project's own conventions and instructions win, and never restructure working code just to match them.

## Before you change anything
- Read the repository instructions, README, package or build configuration, nearby source, and relevant tests.
- Identify the existing architecture and conventions before proposing a new one.
- Find the nearest appropriate module and extend it; do not introduce frameworks or abstractions without need.
- Find the test, lint, and format commands the project uses.

## While you write

### Structure and boundaries
- Group code by feature when changes affect a feature end to end; group by layer when layers are stable and reused.
- Keep responsibilities together; put code that changes together in the same module.
- Keep dependencies one-directional: UI, transport, and storage can depend on domain logic, not the reverse.
- Avoid splitting into many packages or layers before there is a real need.

### Names, size and cohesion
- Give each module one understandable responsibility; avoid dumping grounds like "utils" or "helpers."
- Name files, functions, and types for their domain role and behavior; avoid vague names.
- Keep functions short enough to follow without tracking many branches or hidden side effects.
- Split a file when it contains multiple independent reasons to change, not to hit a line count.

### Configuration and secrets
- Separate code from values that vary by deployment: hosts, ports, credentials, feature settings.
- Read runtime configuration from environment variables or the platform's config service; validate it at startup and fail early, naming the missing or invalid setting (never its value).
- Do not hard-code hostnames, machine names, user paths or network locations; make them settings and document their format.
- Centralize configuration access behind one typed module or settings object.
- Do not commit credentials, private keys, tokens, or production .env files.

### Errors and logging
- Handle errors at the layer that can take the right action: recover, retry, respond, or stop with context.
- Preserve error causes when translating errors; do not swallow exceptions.
- Validate external input early and return stable, useful error messages without leaking internals.
- Log meaningful events at service boundaries and failures with context; never log passwords or tokens.

### Comments and docs
- Write comments to explain why a non-obvious choice exists, a constraint, or a surprising edge case.
- Keep comments accurate when changing behavior; remove stale comments and commented-out code.
- Put setup, run, test, and deployment instructions in the README.
- Record durable architectural choices in short ADRs when the decision affects structure or dependencies.

### Dependencies and containers
- Keep dependencies necessary and maintained; commit lockfiles for applications.
- Review new packages before adding them: verify name, maintainer, activity, license, and need.
- For Docker, use a trusted base image, pin versions, keep build context minimal, and run as non-root when possible.
- Do not include secrets in source, logs, Docker build arguments, or image layers.

## Tests
- Choose tests by the risk they cover: unit for isolated rules, integration for contracts, end-to-end for critical journeys.
- Test observable behavior and public contracts; avoid asserting private state or implementation details.
- Cover normal cases, boundary values, invalid input, failure paths, and regressions.
- Use fixtures for meaningful shared setup; keep them small, explicit, and isolated.
- Keep the default test suite deterministic and fast; replace external services with focused fakes where appropriate.
- Avoid duplicating the same assertion at every test layer.

## Change discipline
- Make changes as small, self-contained units that address one concern and include related tests or docs.
- Separate refactoring from behavior changes; make one structural change at a time.
- Before changing poorly understood code, add characterization tests for important current behavior.
- Refactor in small steps and run the narrow relevant checks after each step.
- Do not reformat or rename unrelated code.
- Do not commit or push unless the user or project instructions authorize that action.

## Before you say it is done (review checklist)
- [ ] Diff reviewed for scope: only what the request needs, no unrelated cleanup or rewrites
- [ ] No secrets, personal data, or production credentials in the diff
- [ ] Tests added or updated for the changed behavior; relevant tests run
- [ ] Formatter, linter, and type checker run (or noted as unavailable)
- [ ] Docs, comments, and README updated where behavior or setup changed
- [ ] No stray files, generated output, or accidental changes in the diff
- [ ] Behavior changes beyond the request called out
- [ ] What was NOT verified stated explicitly; no check claimed that was not actually run

## More detail
Reasons and sources for each rule: references/coding-practices.md in this skill's folder.
