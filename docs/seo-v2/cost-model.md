# SEO cost model

Published list prices in USD, read on 2026-11-24. Prices change; re-check before relying on them.

| Capability | DataForSEO (live) | AnyAPI | Cheaper |
|---|---|---|---|
| `keyword_metrics` | 0.012 + 0.00012 per keyword | 0.01438 + 0.00016 per keyword | DataForSEO (1 kw: 0.01212 vs 0.01454; 700: 0.096 vs 0.12638) |
| `keyword_suggestions` | 0.012 + 0.00012 per row | 0.01496 + 0.00016 per row | DataForSEO (100 rows: 0.024 vs 0.03096) |
| `ranked_keywords` | 0.012 + 0.00012 per row | 0.01496 + 0.00016 per row | DataForSEO (100 rows: 0.024 vs 0.03096) |
| `search_volume` | 0.09 per task (≤1000) | 0.108 per request (≤1000) | DataForSEO |
| `serp_organic` | 0.00012 per stored SERP; how many is unknown beforehand | 0.0005, at most 0.002 with failover | Not comparable: historical vs live |
| `youtube_search` | 0.002 per 20 results | 0.00034, at most 0.0012 with failover | AnyAPI |

**AnyAPI does not lower the cost of the four keyword operations: at list price it is 20–32 % dearer.** It is cheaper only for
YouTube and gives live Google results for 0.0005–0.002. Any saving in SEO V2 has to come from caching, batching and
deduplication, or from using each provider where it is cheaper.

| | DataForSEO | AnyAPI |
|---|---|---|
| Unit | Task plus item | Request, or base plus result |
| Minimum top-up | 50 USD | Not established ("may apply") |
| Expiry | Balance never expires | Purchased funds do not expire; promotional credit may |
| Free trial | 1 USD for new accounts | About 100 requests at sign-up |
| Refunds | Not established | Unused purchased funds, 14 days |

| Web capability | Tavily | Firecrawl |
|---|---|---|
| `web_search` | 0.008 (1 credit) | 0.0076 per 10 results, at most 0.0152 |
| `web_extract` | 0.008 (1 credit per 5 pages) | 0.019 (1 credit + 4 for extraction) |

Read on 2026-11-25; the dearest published credit (pay as you go; monthly Hobby). Neither reports what it charged, so the maximum is recorded: a free plan is billed less than shown.

Sources: dataforseo.com/pricing (`dataforseo-labs/dataforseo-google-api`, `keywords-data/google-ads`, `serp/youtube-serp-api`);
api.getanyapi.com/catalog; getanyapi.com/terms.

AnyAPI prices were confirmed by its own quote endpoint on 2026-11-24 for all six operations. The live
test billed 0.15378 USD, equal in the wallet (0.16 → 0.00622) and in `ai_spend_events`. YouTube was billed 0.0005, not its 0.00034
list price: another lane served it, within the quoted maximum.

## Budgets in force without configuration (USD)

| Budget | Limit |
|---|---|
| Platform | 25 a month, 5 a day |
| Each provider | 20 a month |
| Each plan, per workspace | 5 a month |
| Each workspace | 5 a month, 2 a day |
| Each site | 0.75 a month (recurring; 3 before SEO-V2-07), 1.5 in all while onboarding (2 before) (14 days), 1 a day, 0.5 a month for `search_volume` |
| Each workspace, web | 2 a month for `web_search`, 1 for `web_extract`, within its 5 |

They are initial assumptions, editable in the panel. All apply at once. Budgets start counting when SEO-V2-02 is deployed: earlier spending
has no reservations. Months and days are UTC. Background work may use 80 % of a recurring limit.

Targets per standard site, not limits: 0.25 a month and 0.5 for onboarding (`SEO_SITE_TARGETS_USD`). Passing the monthly one warns the administrators; Rentabilidad shows median, p90, p95, maximum and who is over.

## Accounting rules

- Prices live in `pricing.ts` (`SEO_PRICING_VERSION`); each reservation records its version. `null` means unknown: **nothing is
  bought**. DataForSEO's `serp_organic` is the only such case, so guides get no SERP sources until an administrator records a ceiling.
- A recorded ceiling never lowers a list price. Billing above the maximum settles the real amount, is logged (`seo.billed_over_quote`)
  and closes the operation until an administrator confirms a new maximum.
- An unreported cost is settled at the maximum, never zero (`seo.cost_unreported`).
- A failure with an unknown bill (a timeout) becomes `uncertain` and keeps holding its maximum.
- DataForSEO failures use the cost in their envelope; without one, only refused credentials or balance count as free.
- Live test: explicit authorization, known maximum price within the administrator's ceiling, and never above 0.25 USD.

## Where the saving comes from

- A plan buys nothing (SEO-V2-03). A research run costs at most 0.25 USD by default (`maxUsdPerRun`, up to 2): two seed batches and two domain batches (0.096 USD at list
  price), one metrics batch and three SERP lookups, only if useful. It stops once the good opportunities reach the target.
- A subject answered in the last 60 days is not asked again, whatever the run.
- Volume, CPC, difficulty and intent that came with discovery are not bought again; a missing difficulty does not trigger an overview.
- `search_volume` costs 0.09 USD flat: it waits until at least 10 keywords need it.
- An article asks for its search results once. Retries, rewrites and revisions use what it found, even when the cache has expired (90 days; 3 for news).
- A plan with enough plan sources and a measured intent buys no search results; a template with room for a video buys none.
- Web search answers last 7 days (6 hours for news): competitor, source and news discovery stop paying twice for the same question.
- Freshness: keyword data 75 days (60–90), rankings 60 (30–90), SERP and YouTube 21 (14–30), time-sensitive SERP 3. Nothing is refreshed on a schedule.

## Research intensity (SEO-V2-06)

| Intensity | Ceiling per run (USD) | Seed, domain, SERP and metrics batches |
|---|---|---|
| light | 0.10 | 1, 1, 1, 1 |
| balanced (default) | 0.25 | 2, 2, 3, 1 |
| intensive | 0.50 | 4, 4, 6, 2 |

They are initial assumptions. Workspaces see the names; the amounts are the platform's, and every budget applies on top.

## Economic validation (SEO-V2-07)

**Simulated**: the real engine, governor and database, with a synthetic keyword universe billed at DataForSEO's list price. It shows how the engine spends, not what real keywords yield. Reproduce with
`scripts/seo-economics-sim.ts`; full distributions in [economics.json](milestones/SEO-V2-07/economics.json). Balanced intensity, 10 sites per scenario (a thin sample for a p95), USD:

| Scenario | Onboarding median / p90 / p95 | Month median / p90 / p95 | Requests: onboarding, month | Opportunities: onboarding, month 3 | Sites below 15 opportunities in month 3 |
|---|---|---|---|---|---|
| A new, no Search Console | 0.055 / 0.070 / 0.079 | 0.015 / 0.027 / 0.030 | 3, 0.7 | 11, 11 | 5 of 10 |
| B established | 0.054 / 0.063 / 0.065 | 0.011 / 0.020 / 0.036 | 3, 0.7 | 25, 15 | 4 of 10 |
| C editorial, 30 a month | 0.067 / 0.079 / 0.088 | 0.024 / 0.029 / 0.052 | 4, 1.3 | 27, 12 | 9 of 10 |
| D local | 0.074 / 0.080 / 0.087 | 0.007 / 0.033 / 0.042 | 4, 0.3 | 14, 5 | 5 of 10 |
| E e-commerce | 0.074 / 0.078 / 0.085 | 0.014 / 0.027 / 0.045 | 4, 0.7 | 25, 9 | 8 of 10 |
| F multi-country | 0.075 / 0.263 / 0.263 | 0.013 / 0.038 / 0.046 | 4, 0.7 | 25, 16 | 4 of 10 |

- No site reached a limit at any intensity; the dearest onboarding was 0.263 (F), three to four times its median. Multi-country sites are the outliers.
- **Money is not what limits quality**: C ends short in 9 of 10 sites at *balanced* and 4 of 4 at *intensive*, spending a tenth of its target. What limits it is the number of subjects and the 60 days before asking for one again.
- *light* leaves four of the six scenarios without qualified opportunities after onboarding: do not use it for onboarding.
- Text and image generation cost per article was not simulated: unknown here. Real charges are in Rentabilidad.

**Measured** (the only real data): the previous flow, GuíaTV, 2026-11-17/18, es-ES: 8 `keyword_overview` requests, 0.09732 USD, 24 keywords asked, 11 with data (46 %): 10 with volume, 10 with difficulty, 3 with CPC, 11 with intent. 0.0088 USD per
keyword with data. The same keywords in one batch cost 0.0133 at list price: the base per request is what batching saves.

## Research allowances

| Site | Intensity | Monthly limit | Expect |
|---|---|---|---|
| Standard | balanced | 0.75 (default) | About 0.02, at most 0.05 simulated |
| Up to 10 new articles a month | balanced | default | Enough in half of the simulated sites or more; the rest, fewer articles |
| Editorial, 30 a month; e-commerce | intensive, more topics and competitors declared | default | **Short of opportunities** with the present engine. Fewer measured articles, or the rest from own data, marked as unmeasured |
| Local, poor niche | balanced | default | Runs out of demand, not of money |
| Multi-country | balanced | 0.75; onboarding 1.5 | Up to 0.26 of onboarding per site with four markets |

## Quality against cost

1. A saving counts only if qualified opportunities per article published, source quality and market coverage do not fall.
2. Order of what is given up when money is short: refreshing stale data, SERP lookups of low-value pieces, competitor batches, seed batches. **Never** given up: checking facts, sources of an article, cannibalization checks, the date of each figure.
3. Stale data may be used for choosing topics, with its date. It is never shown as current. For news nothing older than three days is used.
4. Missing is missing: no figure is estimated to fill it, and a plan may leave slots empty.
5. An expensive site is not averaged away: p95 and maximum decide the limits; over the target it is reviewed, not cut.
6. A site that cannot reach useful quality within its allowance gets an explicit one, or fewer articles. The default is not raised for all.
