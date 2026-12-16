# Social engine: architecture and contracts

Shared types: `src/studio/social-types.ts`. Tables: migration `20261216100100_social_autopilot_engine`.
This file fixes the contracts between modules. Change it here first.

## Flow

```
site mode + channel mode ──► social-policy ──► who may plan, write, approve and publish now, and why not
strategy (tenant ► site ► channel ► campaign ► post) ──► social-strategy
articles, news, campaigns, history, metrics ──► social-planner (pure) ──► EditorialPlanItem (same calendar)
plan item due ──► SocialContent ──► social-prompts + social-generation ──► social-quality ──► draft or approved
approved ──► Publication ──► scheduler ──► release gate ──► worker: the same gate again ──► network
published ──► SocialPostMetric ──► social-analytics ──► social-optimizer ──► new strategy version
every step ──► SocialDecision (append-only)
```

## Rules

1. **Modes.** A channel inherits the site mode unless `SiteSocialSettings.channelModes` says otherwise. An explicit
   channel mode wins over the site mode, but never over a pause or the emergency stop.
   - `disabled`: the channel is off, for people too.
   - `manual`: nothing automatic. Approved posts wait as `ready` for a person to send them.
   - `assisted`: plans and writes drafts. A person approves; the approved post goes out at its time.
   - `autopilot`: also approves what passes the quality gate, and publishes.
2. **Pause** (site row, or the workspace row with no site) stops automatic work; a person can still publish.
   **Emergency stop** (either row) stops everything, website included, "publish now" included.
3. **Existing sites** carry `policyReviewPending`. Until the preview is accepted nothing is planned or written
   automatically for them; posts a person asks for behave as before.
4. **Automatic writing needs somewhere to publish.** A channel that inherits and has no operational account is
   blocked, not silently idle, and spends nothing. A channel set to `assisted` by hand still writes drafts.
5. **Approval.** `approvalSource = "auto"` only counts while the channel is on autopilot; `"user"` always counts.
6. **The gate runs twice**: when the scheduler queues a post and in the worker just before the external call.
   A post stopped by the gate goes back to `ready` with `failureReason = "release_blocked"`, is notified once, and
   returns to the calendar by itself when the cause clears.
7. **One delivery.** Social publish jobs run once in BullMQ (`attempts: 1`); retries belong to the publication ladder.
   A job that finds its attempt already `running` does not send again: it fails as `delivery_uncertain`.
8. **Posts without an article** hang from a `ContentProject` with `goal = "social_pack"`, `origin = "social"` and one
   approved `ContentVersion` holding the brief. Nothing with that origin may reach the website: the planner and
   `createPublication` refuse it. (Older `social_pack` projects hold a real article and keep working.)
9. **Prompts.** The user edits templates. Platform limits, factual rules, the output shape and the untrusted-data
   fence are added by code after the template and cannot be edited.
10. **No AI call without** a budget check before it and a spend record after it.
11. **Tenant isolation**: every query carries `tenantId`; every id from a request is checked against it.

## Modules

| File | Exports (async unless pure) |
|---|---|
| `social-policy.ts` | `resolveChannelPolicy(input)` pure; `getChannelPolicy(tenantId, siteId, channel, opts?: { contentType?, now? })`; `getSitePolicies(tenantId, siteId)`; `getPostBlockers(publicationId)`; `previewPolicyMigration(tenantId, siteId)`; `setChannelModes(tenantId, siteId, modes, userId)`; `acceptPolicyMigration(tenantId, siteId, modes, userId)`; `setEmergencyStop(tenantId, siteId \| null, { active, reason }, userId)`; `isEmergencyStopped(tenantId, siteId)` |
| `social-strategy.ts` | `SOCIAL_STRATEGY_DEFAULTS`; `STRATEGY_TEMPLATES`; `validateStrategyPatch(value)` pure, throws `invalid_strategy: <path>`; `resolveSocialStrategy(tenantId, siteId, { channel?, campaignId? })`; `getStrategyLevel(tenantId, scope)`; `saveStrategyLevel(tenantId, scope, patch, { userId, note, source })`; `listStrategyVersions(tenantId, scope)`; `restoreStrategyVersion(tenantId, scope, version, userId)`; campaign CRUD |
| `social-planner.ts` | `planSocialPosts(input): PlannedPost[]` pure and deterministic; `distributionStatus(target, actual)` pure |
| `social-autopilot.ts` | `runSocialAutopilotTick(now?)`; `planSiteChannel(tenantId, siteId, channel, now)`; `startDueSocialItems(tenantId, siteId, now)`; `reconcileBlockedPosts(tenantId, siteId, now)`; `createStandalonePost(tenantId, siteId, input, userId)`; `ensureSocialPlan(tenantId, siteId, date)` |
| `social-decisions.ts` | `recordDecision(input)`; `listDecisions(tenantId, { socialContentId?, planItemId?, siteId?, limit? })` |
| `social-prompts.ts` | `SOCIAL_SURFACES` (id, label, kind `call` or `fragment`, parent, variables, default template); `resolveSocialPrompt(tenantId, selector)`; `renderSocialPrompt(resolved, variables)`; `validateSocialTemplate(surface, template)` pure; `previewSocialPrompt(...)` |
| `social-generation.ts` | `generateSocialPost(tenantId, socialContentId, { instructions?, reason })`; `saveRevision(...)`; `listRevisions(...)`; `restoreRevision(...)`; `discoverSocialTopics(tenantId, siteId, channel)` |
| `social-quality.ts` | `checkSocialPost(input): QualityReport` pure; `textSimilarity(a, b)` pure |
| `social-budget.ts` | `checkSocialBudget(tenantId, siteId, strategy, estimateUsd)`; `recordSocialSpend(...)` |
| `social-capabilities.ts` | `getPlatformCapabilities(platform, provider)`; `listPlatformCapabilities(tenantId, siteId)`; `supportsFormat(platform, provider, contentType)` pure |
| `social-analytics.ts` | `getSocialAnalytics(tenantId, siteId, { channel?, from, to, groupBy })` |
| `social-optimizer.ts` | `proposeOptimization(input)` pure; `runSocialOptimization(tenantId, siteId, now)`; `decideOptimization(tenantId, id, "apply" \| "reject", userId)` |

## Prompt precedence

`post override ► campaign ► site + channel ► site ► tenant ► system default`. Within a level, the assignment that
matches more selectors (format, intent, audience) wins. It reuses `StudioPromptAssignment`; the level and selectors
live in `assignmentKey`:

```
campaign:<id> | site:<siteId>:<channel> | <siteId> | global   then optionally  |format=<f>|intent=<i>|audience=<a>
```

`<siteId>` and `global` are the keys the article prompts already use. Approved versions are read-only: editing one
creates the next version, and restoring one copies it into a new version.

Surfaces marked `fragment` add their text to the call that contains them, so they change the result without another
AI request: topic discovery contains planning, selection and intent; post, thread and carousel contain adaptation and
CTA; performance analysis contains scheduling and strategy optimization.

## HTTP API (`/v2`, JSON)

Errors are `{ error: { code, message, requestId } }`, so a client reads `body.error.message`. The one exception is a missing permission (403), which is `{ error: "forbidden", message }`. `apiErrorMessage` in the Studio reads both.

| Method and path | Permission | Body → response |
|---|---|---|
| GET `/sites/:id/social/policy` | session | → `{ siteMode, paused, emergencyStop: { active, scope, reason, at }, reviewPending, channels: EffectiveChannelPolicy[] }` |
| PUT `/sites/:id/social/policy` | `workspace.manage` | `{ modes: { x?: ChannelMode, ... } }` → same as GET |
| GET `/sites/:id/social/policy/migration` | session | → `{ pending, channels: [{ channel, before, proposed, effect }] }` |
| POST `/sites/:id/social/policy/migration` | `workspace.manage` | `{ modes }` → same as GET policy |
| POST `/automation/emergency-stop` | `workspace.manage` | `{ active, siteId?, reason? }` → `{ active }` |
| GET `/sites/:id/social/strategy?channel=&campaignId=` | session | → `{ effective: ResolvedSocialStrategy, level: { patch, version } \| null, templates }`. `level=tenant\|site\|channel\|campaign` picks the stored level that is read (default: the most specific one named by `channel` and `campaignId`) |
| PUT `/sites/:id/social/strategy` | `projects.manage` | `{ level: "tenant" \| "site" \| "channel" \| "campaign", channel?, campaignId?, patch, note? }` → same as GET. `tenant` needs `workspace.manage` |
| GET `/sites/:id/social/strategy/versions?level=&channel=&campaignId=` | session | → `{ items: [{ version, note, source, createdAt, active }] }` |
| POST `/sites/:id/social/strategy/restore` | `projects.manage` | `{ level, channel?, campaignId?, version }` → same as GET |
| GET `/sites/:id/social/strategy/preview?channel=` | session | → `{ posts: PlannedPost[], distribution }`. Writes nothing and calls no AI |
| GET, POST `/sites/:id/social/campaigns`, PATCH, DELETE `/social/campaigns/:id` | session, `projects.manage` | `{ name, description, startAt, endAt, status, meta: SocialCampaignMeta }` |
| GET `/sites/:id/social/calendar?from=&to=&channel=` | session | → `{ items: [{ kind: "plan_item" \| "post", id, channel, scheduledFor, title, status, dimensions, postId, reasons, overrides, simulated }] }`. `overrides` is what a person fixed for that entry (the plan item's, or the post's), `null` when none; `simulated` is true when the latest publication went out as a dry run (`externalId` starting `dryrun-`, or `metadata.simulated`) |
| POST `/sites/:id/social/plan` | `projects.manage` | `{ channel? }` → `{ planned }`. Plans now, with no AI call |
| POST `/sites/:id/social/posts` | `projects.manage` | `{ channel, topic, brief?, url?, format?, scheduledFor?, overrides? }` → `{ id }` |
| POST `/social/plan-items/:id/start` | `projects.manage` | → `{ id }`. "Escribir ahora": makes the post of an approved plan item and queues its writing (spends AI). A second call returns the same post id. 404 when the item is not in the workspace; 409 with a Spanish message when it is not approved or has no date, the channel is `disabled`, or the emergency stop is on |
| PATCH `/social/plan-items/:id` | `projects.manage` | `{ topic?, scheduledFor?, status?, overrides? }` → item |
| PATCH `/social/:id/overrides` | `projects.manage` | `SocialPostOverrides` → post |
| GET `/social/:id/decisions` | session | → `{ items: [{ kind, summary, snapshot, createdAt, actorUserId }] }` |
| GET `/social/:id/blockers` | session | → `{ blockers: SocialBlocker[] }` |
| GET `/social/:id/revisions`, POST `/social/:id/revisions/:revision/restore` | session, `projects.manage` | → `{ items }`, post |
| GET `/social/prompts/surfaces` | `prompts.manage` | → `{ items: SOCIAL_SURFACES }` |
| GET `/social/prompts` | `prompts.manage` | → `{ items: [{ id, key, name, surface, scope, siteId, versions: [{ id, versionNumber, status, notes, systemTemplate, userTemplate, approvedAt, createdAt }], assignments: [{ id, surface, versionId, assignmentKey, level, siteId, channel, campaignId, format, intent, audience }] }] }`. All social presets with every version and assignment; `GET /prompts` shows one assignment per preset and no templates |
| POST `/social/prompts/preview` | `prompts.manage` | `{ siteId, surface, systemTemplate, userTemplate, postId?, run?: boolean }` → `{ systemPrompt, userPrompt, problems, output? }`. `run` makes one budgeted AI call and saves nothing. A fragment cannot run alone (it runs inside its parent); `social_image` cannot be tried |
| POST, DELETE `/social/prompts/assignments` | `prompts.manage` | `{ surface, versionId, siteId?, channel?, campaignId?, format?, intent?, audience? }` (DELETE has no `versionId` and answers 204, or 404 when none exists). `promptVersionId` in overrides and plan items must be an approved version of the workspace (404 otherwise) |
| POST `/prompts/:id/duplicate`, POST `/prompts/:id/versions/:versionId/restore` | `prompts.manage` | → preset detail |
| GET `/sites/:id/social/capabilities` | session | → `{ items: PlatformCapabilities[] }` |
| POST `/social/:id/regenerate` | `projects.manage` | `{ instructions?, parts?: ("text" \| "hashtags" \| "slides")[] }` → 202 `{ job_id, status }`. Any other part, or an empty `parts`, is 400; the chosen parts go to `metadata.regenerateParts` and the generator clears them |
| GET `/sites/:id/social/analytics?channel=&from=&to=&groupBy=` | `analytics.read` | → `{ groups: [{ key, label, posts, measured, metrics: { [name]: { value, status } } }], minSamples }`. `status` is `measured`, `estimated`, `unavailable` or `insufficient_data` |
| POST `/sites/:id/social/analytics/analyze` | `projects.manage` | `{ channel?, from?, to?, groupBy? }` → `{ analytics, analysis }`. One budgeted AI call that reads the figures and never changes the strategy. 502 `analysis_failed` with a Spanish message when the model fails |
| GET `/sites/:id/social/optimizations`, POST `/social/optimizations/:id/:decision` | `analytics.read`, `projects.manage` | → `{ items }` |
| GET `/sites/:id/social/overview` | session | → `{ policy, next: [...], attention: [{ kind, id, socialContentId, channel, reason, detail, at }], pendingPosts: { drafts, failed }, spend: { todayUsd, monthUsd, dailyLimitUsd, monthlyLimitUsd } }`. `kind` is `publication`, `post` or `plan_item`; `reason` is a raw code (a failure reason, `ready`, `review_required`, `draft_review` or `generation_failed`): a client maps it to text. `draft_review` is a post written and waiting for a person (`generationStatus` done, `editorialStatus` draft); `generation_failed` is a post whose writing failed. Thread parts after the first and posts of an archived project are left out, and a post appears once (a failed publication wins over its draft, a post wins over its plan item). `attention` lists at most 20 of each kind; `pendingPosts` holds the true totals |

Existing endpoints (`/sites/:id/social`, `/social/:id`, `/social/:id/schedule`, `/social-settings`, `/prompts`...) keep
their shape. `PUT /social-settings` still accepts `workflow` and translates it to channel modes; it no longer stores it.

## Differences found at integration

- **Blocker `content_generating`** (severity `all`): the post's text is still `queued` or `processing`. It also stops a manual release and clears by itself; posts written by hand are created as `done`.
- **Website releases stopped by the gate** go back to `ready` with `failureReason = "release_blocked"`; the scheduler tick calls `reconcileBlockedWebsitePublications()` and returns them to `scheduled` once the gate is open. Rows with `manualOverride` wait for a person.
- **The worker rechecks the emergency stop** right before the publisher call (publish and draft, not unpublish) and closes the attempt as `release_blocked`; that failure is not counted twice and does not touch the circuit of the website.
- **A 429 wait** (`retryAfterMs`) lengthens the next retry beyond the ladder delay.
- **X threads of a social-origin post** use its own body plus `metadata.sourceUrl`; every other project still needs a published article.
- **Instagram needs an image** for every format except the carousel. The planner switches to a carousel when the article has no cover; `generatePostImage` draws one only when `media.generateImages` is on and the format or `media.required` asks for it, and records its spend.
- **Overdue items:** approved plan items more than 24 hours late are closed as `canceled` with a `rejected` decision.
- **System roles** have no `viewer`; read-only is `reviewer` (no `workspace.manage`).
