# WUD (What's Up Docker?) — AI Agent Guidelines

Welcome, AI agent! This document is the single source of truth for working on the **WUD (What's Up Docker?)** repository. Follow these instructions, conventions, and workflows whenever you analyze, modify, or add code to this project.

---

## 🤖 Multi-Agent Framework & Governance (`.agents/`)

WUD defines a formal multi-agent operating model with specialized personas and business workflows:
- **Personas & Roles**: Detailed boundaries and scopes are defined in [`.agents/personas/`](./.agents/personas/).
- **Orchestration Workflows**: Step-by-step playbooks for issue resolution, new features, and releases are in [`.agents/workflows/`](./.agents/workflows/).
- **OpenHands & Platform Portability**: Repository micro-agents and configuration are maintained in [`.openhands/`](./.openhands/) for self-hosted OpenHands compatibility.

Refer to [`.agents/README.md`](./.agents/README.md) for full governance details.

### 🛑 Strict Rule: Root Agent is an Orchestrator ONLY
When interacting directly with the user, the root agent **MUST NOT** directly implement features, fix bugs, edit codebase files in `app/`, `ui/`, `e2e/`, resolve git conflicts, or execute tests.
- **The root agent operates on Gemini 4 Hydrogen (Medium)** (`gemini-4-hydrogen-medium`; fallback: **Gemini 4 Hydrogen (High)** if dispatch quality is insufficient) for disciplined delegation and coordination only.
- **The root agent MUST delegate all operational work** to the dedicated subagent personas defined in [`.agents/personas/`](./.agents/personas/) via `invoke_subagent`.
- **Mandatory Routing & Model Allocation**:
  - `support_triage` (**Gemini 4 Hydrogen (Low)**) for bug qualification and user responses
  - `dev_fullstack` (**Gemini 4 Neon (Medium)**, Neon (High) only on escalation) for implementation, unit tests, git branch/conflict resolution, and PR creation
  - `qa_tester` (**Gemini 4 Hydrogen (Medium)**) for E2E tests and flakiness triage (CI watching runs as a background command)
  - `doc_specialist` (**Gemini 4 Hydrogen (Low)**) for Docusaurus documentation and linting
  - `release_manager` (**Gemini 4 Hydrogen (Low)**) for release preparation and announcements
  - `architect` (**Gemini 4 Neon (High)**) for architecture blueprints and provider designs
  - `pm` (**Gemini 4 Neon (Medium)**) for feature scoping and roadmap prioritization
  - `ux_designer` (**Gemini 4 Hydrogen (Medium)**) for UI/UX design and Vuetify styling

💰 See **Cost & Consumption Rules** in [`.agents/README.md`](./.agents/README.md) (no XHigh by default, skip conditional steps, background CI watching, short briefs, no `/swarm`).

---

## 🏗️ Project Architecture & Tech Stack

WUD is a modular monorepo structured as follows:

```text
wud/
├── app/          # Backend engine: Node.js (v24), Express, TypeScript, LokiJS, Dockerode, Pino, Joi
├── ui/           # Frontend SPA: Vue 3, Vuetify 3, TypeScript, Iconify (@iconify/vue)
├── e2e/          # Backend E2E API tests: Cucumber / Gherkin against live Docker containers
├── ui-e2e/       # Frontend UI E2E tests: Playwright
├── website/      # Documentation site: Docusaurus
├── scripts/      # Automation & test scripts (build-wud.sh, run-e2e-tests.sh, run-ui-tests.sh)
└── Dockerfile    # Multi-stage release build
```

### Key Subsystems (`app/`)
- **Watchers (`app/watchers/`)**: Scan container runtimes (e.g. Docker socket) for running containers.
- **Registries (`app/registries/`)**: Connect to container registries (Docker Hub, GitHub GHCR, Quay, ECR, etc.) to fetch tag/digest metadata. Inherit from Docker Registry v2 base classes where applicable.
- **Triggers (`app/triggers/`)**: Dispatch notifications or execute actions when updates are found (e.g., Apprise, Discord, Gotify, MQTT, Slack, Webhook, Docker Compose, etc.).
- **Validation (`Joi`)**: Every watcher, registry, trigger, and configuration option **must** define a Joi validation schema.
- **Storage (`app/store/`)**: In-memory document store using LokiJS.

---

## ⚡ Key Commands

### Backend (`app/`)
```bash
cd app
npm ci                 # Install dependencies
npm start              # Run development server with auto-reload (nodemon + ts-node + pino-pretty)
npm run build          # Compile TypeScript to dist/
npm test               # Run Jest unit tests with coverage
npm run lint           # Run ESLint
npm run lint:fix       # Auto-fix linting and Prettier formatting
```

### Frontend (`ui/`)
```bash
cd ui
npm ci                 # Install dependencies
npm run serve          # Start dev server with hot reload (proxies backend on :3000)
npm run build          # Build production SPA bundle to dist/
npm run test:unit      # Run unit tests with Jest
npm run test:unit:watch# Watch mode for unit tests
npm run lint           # Lint frontend code
```

### Backend E2E Tests (`e2e/`)
```bash
cd e2e
npm ci
npm run test:local     # Fast local run skipping @ci-only tests (public registries only)
# OR from root:
LOCAL_MODE=true ./scripts/run-e2e-tests.sh
```

### Frontend UI E2E Tests (`ui-e2e/`)
```bash
# Automated headless run (builds UI, starts containers, runs tests):
./scripts/run-ui-tests.sh

# Or directly:
cd ui-e2e
npm ci
npx playwright install # First time setup
npm test               # Run Playwright tests headless
```

### Documentation Website (`website/`)
```bash
cd website
npm ci
npm start              # Start local Docusaurus preview server
npm run build          # Build static documentation (must pass cleanly)
```

---

## 🌟 Golden Rules for AI Agents

Whenever implementing a feature or bugfix, **strictly adhere to the following workflow**:

### 1. Code Quality & Standards
- **Strict TypeScript**: Avoid `any` where possible; define explicit interfaces/types.
- **Validation**: When adding or updating watchers, registries, or triggers, provide or update the corresponding Joi validation schema.
- **Backward Compatibility**: Never break existing environment variables or configuration keys without an explicit deprecation path.
- **Dependencies**: Do NOT edit `package-lock.json` manually. Only install dependencies through `npm install` when strictly required.

### 2. Mandatory Tests
- **Backend Unit Tests**: Every change in `app/` must be covered by a corresponding `*.test.ts` file. Run `npm test` inside `app/` and ensure all tests pass.
- **Frontend Unit Tests**: Every UI change must be validated by component unit tests in `ui/tests/unit/`. Run `npm run test:unit` inside `ui/`.
- **E2E Tests**: If adding a new watcher, trigger, or registry, add or update Cucumber scenarios (`e2e/features/`) or Playwright tests (`ui-e2e/tests/`).

### 3. Linting and Formatting
- Always execute `npm run lint` (or `npm run lint:fix`) in the touched modules (`app`, `ui`, `e2e`) before submitting your changes.

### 4. Documentation
- If adding or changing configuration options, env vars, triggers, registries, or UI features:
  - Update the relevant markdown files in `website/docs/`.
  - Validate documentation build: `cd website && npm run build`.
  - Update `README.md` at root if it introduces high-level changes or new feature highlights.

### 5. Changelog Updates (`website/docs/changelog/next.md`)
- **Always** document your unreleased change in `website/docs/changelog/next.md`.
- Use the standard category emoji conventions:
  - ⚠️ `Breaking / Deprecation` (e.g. `- ⚠️ [CONFIG] Deprecate WUD_OLD_VAR in favor of WUD_NEW_VAR`)
  - 🚀 `Feature` / Enhancement (e.g. `- 🚀 [TRIGGER] Add new XYZ trigger`)
  - 🐛 `Bug Fix` (e.g. `- 🐛 [REGISTRY] Fix token refresh on 401`)
  - 📚 / 🛠️ `Documentation` (e.g. `- 📚 [DOCS] Document remote TLS configuration`)
- **Strict Grouping & Sorting by Type**: Changelog entries MUST NEVER mix features and fixes together. Always group and sort lines by category in the following order:
  1. ⚠️ `Breaking / Deprecation`
  2. 🚀 `Feature`
  3. 🐛 `Bug Fix`
  4. 📚 / 🛠️ `Documentation`
  Within each category, sort lines alphabetically by `[COMPONENT]` tag (e.g. `[AUTH]`, `[CORE]`, `[REGISTRY]`, `[TRIGGER]`, `[UI]`, `[WATCHER]`).
### 6. Release Process
- Use `./scripts/release.sh <version>` to automate release preparation (package bumps, changelog transfer, Docusaurus docs snapshotting).
- **Tag & Release Naming Convention**: NEVER prefix versions with `v` in Git tags or GitHub Release titles (e.g. use `9.0.0`, NOT `v9.0.0`).
- **GitHub Release Publication**: Immediately after pushing the tag to origin, publish the official GitHub Release with the extracted changelog notes (`gh release create <version> --title "<version>" --notes "$NOTES"`). Pushing a Git tag does NOT publish the GitHub Release automatically; omitting this step creates a discrepancy between the tag date and the GitHub release date.
- **Post-Release Announcements**: Once the CI release workflow finishes, post an announcement in GitHub Discussions under the `Announcements` category on Manfred's behalf.
- **Commit Author**: Must strictly inherit the user's configured Git author (`git config user.name` and `git config user.email`). Never attribute commits to an AI or bot identity.

### 7. Pull Requests & Merging
- **Explicit Approval Required**: NEVER merge Pull Requests into `main` automatically without Manfred's explicit approval. Always report the status of CI checks and wait for Manfred to validate before merging.

### 8. GitHub Issues & Communication Standards
- **Zero AI Fluff**: Never post verbose, corporate, or robot-like comments on GitHub issues or PRs. Keep all interactions short, direct, and human.
- **Silent Triage for Bugs**: When an issue is confirmed as a bug, **do NOT post intermediate analysis comments on the issue**. All technical context, root causes, and diff rationale belong on the Pull Request.
- **No Upstream Response on Fixable Issues**: When an issue is determined to be fixable, **do NOT respond to the user upstream** (no pre-announcements, promises, or intermediate analysis). Formulate a response only **AFTER** a fix has been implemented on a branch and a viable Pull Request with green CI checks exists.
- **Post-Merge Closure**: Once the PR is merged, close the issue with a single, concise 1-2 sentence acknowledgement (e.g. *"Fix merged via #123. It will be included in the next release. Thanks for reporting!"*).
- **Approval Required**: Never post comments or close issues directly without Manfred's prior review and approval.

---

## 🎯 PR Verification Checklist

Before finishing any task, check off the following:
- [ ] Backend unit tests pass: `cd app && npm test`
- [ ] Frontend unit tests pass (if UI touched): `cd ui && npm run test:unit`
- [ ] Code is linted without errors: `cd app && npm run lint` / `cd ui && npm run lint`
- [ ] Documentation updated in `website/docs/` and builds cleanly: `cd website && npm run build`
- [ ] `website/docs/changelog/next.md` updated with release entry
- [ ] Root `README.md` updated (if new trigger/watcher/feature added)
