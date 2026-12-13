# ScriptRunner-Lite Showcase (`scriptrunner-lite-showcase`)

A complete, production-structured **Atlassian Forge** replacement for **ScriptRunner for Jira Cloud** — built natively on Forge (`nodejs22.x`, UI Kit `render: native`, Custom UIM client, and `@forge/kvs` encrypted secret storage) with **zero external remote backend** so all code, metadata, and secrets stay inside Atlassian's security boundary.

---

## ScriptRunner Capabilities Reproduced

Every module is connected through a single shared Jira issue property — `properties/showcase.meta` — plus tenant-scoped configuration in `@forge/kvs`:

```json
{
  "escalatedAt": "ISO-8601 timestamp or null",
  "closedAt": "ISO-8601 timestamp or null",
  "lastStalePingAt": "ISO-8601 timestamp or null",
  "rootCauseSummary": "string or null"
}
```

| ScriptRunner Feature | Forge Module | Immutable Key(s) | What It Does |
| :--- | :--- | :--- | :--- |
| **Script Listeners** | `trigger` (`avi:jira:updated:issue`, `created`, `commented`) | `high-priority-listener`, `issue-created-automation-listener`, `issue-commented-automation-listener` | Idempotently escalates issues transitioning to `High`/`Highest` (checking `showcase.meta.escalatedAt` first), stamps metadata, posts an escalation comment, and evaluates custom KVS event rules. |
| **Behaviours** | `jira:uiModifications` | `bug-field-behaviour` | Dynamically requires **Root Cause / Description** with helper guidance when `issueType == Bug`, leaves non-Bug defaults untouched, and applies dynamic KVS field rules (`required`, `hidden`, `readOnly`, `defaultValue`, `helperText`). |
| **Workflow Validators** | `jira:workflowValidator` (Jira Expression) | `require-resolution-note`, `require-showcase-meta-root-cause` | Zero-cold-start declarative Jira Expressions blocking transitions unless description plainText length ≥ 10 or `rootCauseSummary` is set in `properties/showcase.meta`. |
| **Workflow Conditions** | `jira:workflowCondition` (Jira Expression) | `require-assignee-condition` | Restricts transitions unless `issue.assignee != null`. |
| **Workflow Post Functions** | `jira:workflowPostFunction` | `stamp-closed-date` | Asynchronously stamps `closedAt` into `properties/showcase.meta` after transition commits, with optional audit comment and follow-up Sub-task creation. |
| **Automations** | Event Triggers + `@forge/kvs` Rule Engine | KVS-backed rules | Configurable Trigger → Conditions → Actions engine (`comment`, `add_label`, `stamp_meta`) with Dry-Run testing and execution audit log. |
| **Scheduled Jobs** | `scheduledTrigger` (`interval: day`) | `daily-stale-check` | Queries `In Progress` issues untouched for >5 days, skips issues pinged within 24 hours (`lastStalePingAt`), posts reminder comments, and runs custom KVS scheduled jobs. Includes a **Run stale check now** button in the Admin UI. |
| **Enhanced Search (JQL)** | `jira:jqlFunction` | `stale-issues-jql`, `meta-issues-jql`, `linked-issues-jql`, `subtasks-of-jql` | Provides `showcaseStaleIssues(days)` (default 5, clamped `1..90`), `issuesWithShowcaseMeta(field)`, `linkedIssuesOfQuery(subquery)`, and `subtasksOfQuery(subquery)`. |
| **Script Console** | `jira:globalPage` + `jira:adminPage` + `/rest/api/3/expression/eval` + Playbook DSL | `showcase-global-page`, `showcase-admin-page` | Accessible right under Jira's left-sidebar **Apps** menu (`jira:globalPage`) and Jira Admin settings (`jira:adminPage`). Interactive **Jira Expression Evaluator** (live against any issue key) plus a sandbox-safe **Admin Playbook Runner** (`search_and_inspect`, `bulk_add_label`, `bulk_comment`, `stamp_meta`, `vault_check`) with dry-run support and saved snippets. |
| **Secrets Vault** | `@forge/kvs` Secret Store (`kvs.setSecret`) | `src/vault.js` | Encrypted at-rest write-only secrets manager. Plaintext is never returned to the browser; backend automations and playbooks resolve `{{vault.SECRET_NAME}}` strictly server-side. |
| **Issue Inspector Panel** | `jira:issuePanel` (`render: native`) | `showcase-issue-meta-panel` | Displays live `properties/showcase.meta`, workflow validator/condition readiness badges, inline `rootCauseSummary` editor, and per-issue execution audit trail. |

---

## Verified UI Screenshots

All screenshots were captured at `1440×900` desktop viewport against the local Atlassian Design System preview harness (`preview/index.html`) with zero console errors.

### 1. Admin Control & Status Page
Shows the 8-module inventory table, live `UIM Context: Registered` badge, project/issue-type UIM registration controls, and the **Run stale check now** action bar.

![Admin Control and Status Page](docs/screenshots/01-admin-overview.png)

### 2. Behaviours (`jira:uiModifications`) — Bug Create Issue Modal
Simulated Jira Create Issue modal with `Issue Type = Bug`, showing the dynamically required **Root Cause / Description** field highlighted with helper copy from `bug-field-behaviour`.

![Behaviours Bug Create Modal](docs/screenshots/02-uim-bug-create-modal.png)

### 3. Workflow Validator & `properties/showcase.meta` Inspector
Issue view displaying the blocked transition banner from `require-resolution-note` alongside the **ScriptForge Inspector** panel rendering `escalatedAt`, `closedAt`, `lastStalePingAt`, and `rootCauseSummary`.

![Workflow Validator and Meta Inspector](docs/screenshots/03-validator-and-meta-panel.png)

### 4. Enhanced Search (`jira:jqlFunction`) — Stale Issues Navigator
Jira Issue Navigator executing `issue in showcaseStaleIssues("5")` with summary metrics, resolved issue ID fragment, and inline `properties/showcase.meta` JSON payloads.

![Enhanced Search Stale Issues JQL](docs/screenshots/04-jql-stale-issues.png)

### 5. Interactive Script Console & Encrypted Secrets Vault
Live Jira Expression evaluator (`/rest/api/3/expression/eval`), safe Admin Playbook runner, and write-only encrypted Secrets Vault backed by `@forge/kvs`.

![Script Console and Secrets Vault](docs/screenshots/05-console-and-vault.png)

---

## Repository Structure

```text
├── manifest.yml                  # Immutable Forge modules, resources, scopes, and runtime config
├── package.json                  # build, lint, test, and preview scripts
├── scripts/
│   ├── build-uim.mjs             # esbuild bundler for static/uim/index.js -> static/uim/dist/
│   └── preview-server.mjs        # Local HTTP server for preview/ harness
├── src/
│   ├── index.js                  # Forge handler exports wired to manifest.yml
│   ├── meta.js                   # properties/showcase.meta helpers & idempotency checks
│   ├── store.js                  # @forge/kvs persistence & audit log
│   ├── vault.js                  # @forge/kvs encrypted secret storage & server-side interpolation
│   ├── listeners.js              # High-priority escalation listener & custom automation engine
│   ├── scheduled.js              # Daily stale check & custom scheduled jobs
│   ├── jql.js                    # Enhanced Search JQL functions (4 custom JQL functions)
│   ├── workflows.js              # Async workflow post-function (stamp-closed-date)
│   ├── uim.js                    # Jira UI Modifications REST API context registration
│   ├── console.js                # Jira Expression evaluator & safe Admin Playbook runner
│   └── resolvers.js              # Forge resolvers (adminResolver, issuePanelResolver, uimResolver)
├── static/
│   ├── admin/index.jsx           # UI Kit (render: native) Admin Control & Status Page
│   ├── issue-panel/index.jsx     # UI Kit (render: native) Issue Inspector Panel
│   └── uim/
│       ├── index.js              # jira:uiModifications client entry (@forge/jira-bridge)
│       └── dist/                 # Compiled UIM iframe bundle (index.html + bundle.js)
├── preview/index.html            # Standalone interactive Atlassian Design System preview harness
├── tests/handlers.test.js        # Unit tests mocking @forge/api and @forge/kvs (13 tests)
└── docs/screenshots/             # Verified 1440×900 desktop screenshots
```

---

## Local Development, Testing & Preview

```bash
# Install dependencies
npm install

# Build the jira:uiModifications client bundle
npm run build

# Run unit tests (Node built-in test runner, mocking @forge/api & @forge/kvs)
npm test

# Validate manifest.yml and Forge modules
npm run lint

# Launch the interactive local preview harness at http://127.0.0.1:4173
npm run preview
```

---

## Deploying & Installing on Jira Cloud

```bash
# 1. Register the app in your Atlassian Developer Space (only needed once per new clone)
forge register "scriptrunner-lite-showcase"

# 2. Build UIM static bundle and deploy to Forge
npm run build
forge deploy

# 3. Install onto your Jira Cloud site
forge install -p Jira -s forgeshowcase.atlassian.net --confirm-scopes
```

### Post-Install Wiring in Jira Cloud

1. **Register UIM Context (Behaviours)**:
   Open **Apps → Manage your apps → ScriptRunner-Lite Showcase** (`jira:adminPage`), select a project (e.g. `CORE`) and issue type (`Bug`), and click **Register UIM Context**.
2. **Bind Workflow Rules** (company-managed projects):
   Go to **Project Settings → Workflows → Edit** on a transition (e.g., *In Progress → Done*):
   - **Validators**: Add **Require resolution note** (`require-resolution-note`) and optionally **Require Root Cause metadata** (`require-showcase-meta-root-cause`).
   - **Conditions**: Add **Require issue assignee** (`require-assignee-condition`).
   - **Post Functions**: Add **Stamp closed metadata** (`stamp-closed-date`).
3. **Test Enhanced Search JQL**:
   In Jira Issue Search, switch to JQL and run:
   ```jql
   issue in showcaseStaleIssues("5")
   ```
   ```jql
   issue in issuesWithShowcaseMeta("escalatedAt")
   ```

---

## Required Scopes & Platform Caveats

Declared in `manifest.yml`:
- `read:jira-work` — Read issues, projects, issue types, links, subtasks, and issue properties.
- `write:jira-work` — Write `properties/showcase.meta`, post comments, add labels, and optionally create follow-up subtasks.
- `read:jira-user` — Read assignee/user metadata in issue views and rules.
- `manage:jira-configuration` — Register and manage `jira:uiModifications` contexts via `/rest/api/3/uiModifications`.
- `storage:app` — Persist rule configurations, audit logs, and encrypted secrets (`kvs.setSecret`) in `@forge/kvs`.

### Key Forge Platform Caveats
- **UIM Concurrency**: Jira Cloud allows up to **5 `jira:uiModifications` apps** to execute simultaneously per `(project, issueType, viewType)` context in non-deterministic async order. Keep mutations idempotent and targeted.
- **At-Least-Once Listeners**: Forge product triggers deliver asynchronously and at-least-once. `high-priority-listener` checks `properties/showcase.meta.escalatedAt` before writing or commenting.
- **Async Post Functions**: `jira:workflowPostFunction` executes *after* the transition commits and cannot roll back transitions on failure; all errors are caught and logged to the audit stream.
- **Immutable Module Keys**: Once wired into Jira workflows, never rename `require-resolution-note`, `require-assignee-condition`, or `stamp-closed-date`.
- **Scheduled Triggers & JQL Limits**: Forge caps apps at 5 `scheduledTrigger` modules (max 1 at `fiveMinute`), and `jira:jqlFunction` handlers are subject to the 55-second timeout and Jira's JQL clause ID list caps (bounded to 200 IDs in `src/jql.js`).
