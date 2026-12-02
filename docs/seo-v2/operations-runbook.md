# SEO operations runbook

For platform administrators. Everything is in Studio → Configuración → Administración global → **Operaciones SEO** (`/studio/admin/seo?tab=…`) unless an API route is given.
Reading any screen calls no provider. Every change is audited.

## First look

1. **Activación y salud** (`tab=rollout`, `GET /v2/admin/seo/health`): current stage and what needs attention. `ok`, `warning` or `critical`.
2. On the server: `npm run seo:smoke`. It reads stored state, calls nobody, and exits 1 if the next stage must not be opened.
3. Administrators get a Studio notification per problem, at most once a day. The same events are in the log as `seo.alert`.

The automation worker checks every ten minutes and recovers requests whose worker was lost. If it is down, nothing warns: `worker_stale` appears only when someone opens the page or runs the smoke test, so monitor the
worker process outside Auctorio too.

## Stopping

| To stop | Do | Effect |
|---|---|---|
| Everything, now | **Parar todo ahora** (`PUT /v2/admin/seo/emergency-stop` `{"active":true}`) | Nothing not yet sent is sent. Sent requests end and are accounted |
| Paid data, keeping Search Console | Proveedores → mode *disabled* | Same, Search Console keeps synchronizing |
| One provider | Proveedores → its switch | Same, for that provider |
| New customers | Activación → lower the stage | From the next reservation |
| One workspace or site, unattended research only | Investigación → hold | What people ask for continues |
| One run | Investigación → pause or cancel | Nothing new of that run is sent |

Content is still planned, written and published from stored data.

## A provider has no balance

Signs: `circuit_open … insufficient_balance` (critical), `Sin saldo en el proveedor` in runs. Automation stops asking for 30 minutes at a time; failures are not billed.

1. Proveedores → **Consultar saldo** (free).
2. Decide whether to top up, in the provider's own site. Auctorio never tops up.
3. After topping up, **Reintentar ya** closes the circuit. Runs left *partial* can be retried: what they already bought is not bought again.
4. Not topping up: leave it. Do not route to another provider to avoid the decision: its commercial rights and prices must be established first.

## Research costs increase unexpectedly

1. Costes: compare by provider, operation, workspace and site. Rentabilidad → *Distribución por sitio*: median, p90, p95, maximum and who is over the target.
2. If spending is still going on: emergency stop first, investigate later.
3. *Peticiones sin confirmar* hold their maximum: compare with the provider's statement and resolve them with the real amount (0 if not billed).
4. `price_changed`: see below.
5. One site: look at its runs (Investigación). Lower its intensity, add a hold, or set a site budget (Presupuestos, scope `site`).
6. Lift the stop only when the cause is known.

## A website exhausts its allowance

Signs: the workspace sees *asignación agotada*; Presupuestos → *Agotados*.

1. Nothing breaks: stored data keeps being used until the month renews.
2. Presupuestos → *Presupuesto efectivo* says which limit binds.
3. If it deserves more, **Autorizar** an amount with an expiry (one budget, 31 days at most). It does not raise the others.
4. If it is always short, set its own monthly limit. See *Research allowances* in [cost-model.md](cost-model.md). Do not raise the default for everyone.

## A provider changes its pricing

- **Dearer than the known maximum**: the request is settled at what was billed, the operation closes (`price_changed`) and nothing more is bought.
  Read the provider's tariff, then Presupuestos → Precios: record the new maximum with its source. Update `src/infrastructure/seo/pricing.ts` (and `SEO_PRICING_VERSION`) in the next release.
- **Cheaper**: the real amount is settled, nothing closes. Update `pricing.ts`.
- `price_review_due`: nobody checked the price in 90 days. Check it and record it; buying continues meanwhile.
- Tavily and Firecrawl do not report what they charge: compare with their monthly invoice. Auctorio records the maximum.

## A provider becomes unavailable

1. `circuit_open`: pauses of 1 to 60 minutes; it tries again by itself.
2. A timeout may have been billed: it is not repeated for 24 h and holds its maximum until resolved.
3. More than a day: switch the provider off, so that runs say *disabled* instead of failing. Use another one only if its gates are met.
4. Refused credentials: save new ones in Proveedores; that closes the circuit.

## Search Console disconnects

1. `search_console_disconnected` counts them; Datos y gobierno → sync names them and their last error.
2. `revoked`: the person withdrew access. The token is already deleted; figures stay until the workspace deletes them. The workspace connects again in Configuración → SEO del sitio → Datos.
3. `forbidden`: the Google account lost the property. Its owner must restore it.
4. Many at once: look at the Google project (secret, API enabled, consent screen, quota).
5. Meanwhile the analysis keeps its last data with its date. It is never shown as current.

## The opportunity inventory becomes insufficient

1. The plan says how many slots stayed empty and why (*carencia*). It is not filled with invented data.
2. Check, in order: Search Console connected; topics and market of the site; competitors accepted; allowance; provider health; stage of the rollout.
3. Ask for a research (Investigación SEO) with a new topic or market. The same subject is not asked again in 60 days.
4. A niche without measurable demand will not give opportunities by spending more: publish from own data or fewer articles.

## Opening a stage

| Stage | Who | Before opening it |
|---|---|---|
| 0 Cerrado | Nobody (default on deployment) | — |
| 1 Interno | Listed workspaces | `seo:smoke` ok; provider with balance and verified live; test budget authorized by the owner |
| 2 Piloto | Listed workspaces | Commercial rights recorded and approved by two administrators; a monthly limit (scope `tenant`) per pilot workspace: without it nothing is bought |
| 3 Ampliación | Listed and a stable percentage | Two weeks of pilot within targets: no `critical`, p95 of cost per site under its limit, opportunity quality accepted by people |
| 4 General | Everyone | The same at 25 % or more, and the owner's approval |

Raising the percentage only adds workspaces. Lowering the stage closes the rest from the next reservation.

## Deployment

1. Back up: `pg_dump -Fc "$DATABASE_URL" -f auctorio-$(date +%F).dump`.
2. Stop API and workers (`content-ai-*`). Deploy API, workers and Studio together: an older worker spends without reserving.
3. `npx prisma migrate deploy`, start, `npm run seo:smoke`.
4. Stage is 0 until opened. Workspaces that used news and source discovery (Tavily, Firecrawl) stop buying it until they are listed in stage 1.
5. Required: `STUDIO_PROXY_SHARED_SECRET` (production refuses to run requests without it), `SOCIAL_TOKEN_ENCRYPTION_KEY`, `PLATFORM_ADMIN_EMAILS`. Search Console needs nothing on the server: each site connects its own service account from Studio.

## Rollback

1. **Emergency stop first.** It stays in the database and SEO-V2-02 or later honours it.
2. Roll back code only to a release that has the cost governor (SEO-V2-06 or later). **Never to one earlier than SEO-V2-02, nor to one earlier than SEO-V2-05 with Tavily or Firecrawl keys present**: they buy without reserving.
   If it is unavoidable, remove first the provider keys from the server environment and from Proveedores.
3. A SEO-V2-06 release ignores the rollout column and the stage: keep the emergency stop, or mode *disabled*, until going forward again.
4. Migrations are additive and stay. Restoring a backup loses the reservations since then: compare with the providers' statements before lifting the stop.

## Backup and restore

- One PostgreSQL database holds everything (ledger, knowledge, encrypted credentials and tokens). The encryption keys are in the environment, not in the dump: keep them apart, a dump without them cannot read credentials.
- Restore: stop API and workers, `pg_restore --clean --if-exists -d "$DATABASE_URL" file.dump`, emergency stop, `migrate deploy`, smoke test, reconcile, lift the stop.
- Redis holds no SEO state that cannot be rebuilt: runs, tasks and reservations are in PostgreSQL.
- The scheduled backup is on the server and not in this repository: verify it there.

## API

| Route (platform administrators) | Use |
|---|---|
| `GET /v2/admin/seo/health` | Health checks |
| `GET`, `PUT /v2/admin/seo/rollout` | Stage, listed workspaces, percentage |
| `GET /v2/admin/seo`, `PUT …/control`, `PATCH …/providers/:id`, `PUT …/providers/:id/credentials` | Providers and mode |
| `GET …/governor`, `PUT …/budgets`, `…/policy`, `…/emergency-stop` | Budgets, policy, stop |
| `GET …/costs`, `…/costs/export`, `…/economics`, `…/effective-budget`, `…/exhaustion` | Costs |
| `GET …/research`, `POST …/research/:id/{pause,resume,cancel,retry}`, `PUT …/research-holds` | Research |

Customer routes are under `/v2/sites/:siteId/…`, never carry amounts, and accept 60 writes a minute per person (or per workspace key).
