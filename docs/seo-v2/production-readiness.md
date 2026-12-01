# SEO V2 production readiness

| Gate (SEO-V2-07) | State |
|---|---|
| 1 Providers: DataForSEO preserved, AnyAPI verified for what it declares | **Blocked**: DataForSEO has no balance (-0.079 USD) and only its account endpoint was called; AnyAPI verified in es-ES, its accuracy not compared, its automation locked |
| 2 Cost control | Met |
| 3 Data quality | Met in code and tests; accuracy of provider figures not validated |
| 4 Research | Met in tests; never run against a paid provider |
| 5 Editorial integration | Met |
| 6 Administration | Met |
| 7 Security | Met in code after fixing the platform-administrator escalation; production configuration not inspected |
| 8 Economics | **Blocked**: simulated only |
| 9 Operations | Met in development; alerts outside Studio depend on the server |
| 10 Production activation | **Blocked**: commercial rights of DataForSEO, Tavily and Firecrawl; storage and upstream of AnyAPI; balance and test budget; `GOOGLE_CLIENT_SECRET` and Google's verification; deployment approval |

Other pending items: maximum price of DataForSEO `serp_organic`; a second administrator in `PLATFORM_ADMIN_EMAILS`; subscription revenue (Auctorio has no billing). `SEO_LOCKS` stays closed.

## Deploying

- SEO-V2-07 (`20261125230000_seo_rollout`) is additive: one nullable column and two indexes. **On deployment external SEO is closed (stage 0)** until an administrator opens a stage in Operaciones SEO → Activación y salud, news and source discovery included.
  Production refuses to work without `STUDIO_PROXY_SHARED_SECRET`. Platform administrators that came through a workspace's SSO lose that role. Site limits fall to 0.75 a month and 1.5 for onboarding. Steps, smoke test and rollback: [operations-runbook.md](operations-runbook.md).
- SEO-V2-06 (`20261125180000_seo_operations`) is additive: three tables and one nullable column. Deploy API, workers and Studio together. Customer responses lose their amounts (`maxUsd`, `cost`, `seoCostUsd`…): any client
  that read them must stop. `PUT …/seo-research/policy` no longer takes `maxUsdPerRun` nor batch limits, `POST …/seo-research/runs` no longer takes `maxUsd`, and `GET …/seo-research/keywords` is now `GET …/seo-keywords`.
  Platforms that want to share market data need two administrators in `PLATFORM_ADMIN_EMAILS`.

- SEO-V2-05 has no migration. Deploy API and workers together. What changes on deployment: web discovery (news, sources, competitors, engagement) spends within the governor (2 USD a month per
  workspace for searches, 1 for pages, inside its 5) and stops with the kill switch and the emergency stop; search results of an article are bought only if needed and once; automation never
  publishes a change to a page that is already public, nor a news item without a current source. Review the web budgets first if a workspace searches a lot.
- SEO-V2-03 (`20261125120000_seo_persistent_knowledge`) is additive: six tables and new nullable columns. Deploy API and workers together: an older API would still buy while
  planning. Workers start research by themselves only once an administrator allows it (Operaciones SEO → Presupuestos → **Dejar que la investigación SEO empiece sola**, policy
  `automaticResearch`, off by default); then, at most 0.25 USD per run within the governor's budgets. Onboarding, a plan with too little knowledge and manual runs do not need it.
- SEO-V2-04 (`20261124220000_first_party_seo`) is additive: five tables and new nullable or defaulted columns in `content_opportunities`. Set
  `GOOGLE_CLIENT_SECRET` for the API and the automation worker; without it Search Console is not offered and everything else works.
0. SEO-V2-02 (`20261124180000_seo_cost_governor`) is additive: five tables and new nullable or defaulted columns. Deploy API and workers together: an
   older worker spends without reserving. Review the default budgets and record the `serp_organic` ceiling if guides need SERP sources.
1. `npx prisma migrate deploy` adds `seo_provider_states` and `seo_control_settings` (additive; nothing existing changes).
2. With no rows, behaviour is the previous one: DataForSEO only, with the credentials already in the server env.
3. `SOCIAL_TOKEN_ENCRYPTION_KEY` must be set to save credentials from the panel.
4. Rollback: the previous release ignores the two tables; they can stay.

## Operating

- Stop everything: Studio → Ajustes → Administración global → Operaciones SEO → Proveedores → **Desactivar todo el SEO externo** (or `PUT /v2/admin/seo/control` with `{"mode":"disabled"}`).
  Requests already sent are not recalled.
- Emergency stop: same page, **Parar todo ahora** (or `PUT /v2/admin/seo/emergency-stop` with `{"active":true}`); it keeps the mode.
- Requests without a known bill appear in **Peticiones sin confirmar** and hold budget until resolved with the provider's statement.
- Circuit breaker: 30 min after refused credentials or balance, 1 min after a rate limit, 5–60 min after three failures in a row. Saving credentials or **Reintentar ya** resets it.
- Health: last success and last error per provider on the same page.
- Research: Studio → Advanced → Investigación SEO, per site: request, pause, resume, cancel, retry. Every workspace: Operaciones SEO → Investigación, with automatic research off by workspace or site. Pausing, cancelling and
  stopping prevent what has not been sent; what was sent ends, is billed and is accounted for. The emergency stop halts every run and is at the top of every section of Operaciones SEO.
- Costs, reuse and CSV: Operaciones SEO → Costes. Exhausted budgets and the effective budget of one request: → Presupuestos.
- Log events: `seo_research.finished`, `seo_research.task_retry`, `seo_research.task_failed`, `seo_research.advance_failed`, `seo_research.check_failed`, `seo.cost_unreported`, `seo.cost_unknown_after_error`, `seo.billed_over_quote`, `seo.spend_not_recorded`, `seo.notes`, `seo.health_not_recorded`,
  `search_console.synced`, `search_console.sync_failed`, `seo_intelligence.analyzed`, `seo_intelligence.analysis_failed`, `seo.budget_exhausted`, `seo.circuit_open`, `seo.reservation_uncertain`, `seo.cache_not_written`, `keyword_metrics.skipped`.
- Live test: enable the provider, then **Autorizar y probar** with a ceiling. Automation stays locked while doing it.

## Unified with the Studio redesign

`feat/studio-settings-advanced-integration` (settings, advanced, social and Autopilot month plan) is merged into the SEO-V2-01
branch. Its month plan, keyword research and automation read the SEO manager instead of DataForSEO; research records the
provider that measured (`provider`, `selection.source`) or why there was none (`not_configured`, `disabled`, `unsupported_market`,
`provider_error`, `no_data`). Plans stored earlier keep `"dataforseo"` and are still read.

The unified branch also carries that branch's own migrations, which are dated before `20261124120000_seo_provider_control`.
