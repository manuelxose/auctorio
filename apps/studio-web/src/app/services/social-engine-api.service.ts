import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { STUDIO_ORIGIN } from '../infrastructure/http/studio-origin.token';
import type {
  AnalyticsAnalysis,
  AnalyticsQuery,
  AssignSocialPromptInput,
  CampaignInput,
  ChannelModesPatch,
  CreatePromptInput,
  CreatePromptVersionInput,
  OptimizationDecisionResult,
  PlanItemPatch,
  PlatformCapabilities,
  PolicyMigration,
  PromptAssignment,
  PromptPresetDetail,
  PromptPresetSummary,
  PromptPreview,
  PromptPreviewInput,
  PromptVersionDetail,
  RegenerateInput,
  RegenerateResult,
  RestoreStrategyInput,
  SaveStrategyInput,
  SitePolicy,
  SocialAnalytics,
  SocialBlocker,
  SocialCalendarItem,
  SocialCalendarQuery,
  SocialCampaign,
  SocialChannel,
  SocialDecision,
  SocialOptimization,
  SocialOverview,
  SocialPostOverrides,
  SocialRevisions,
  SocialSurface,
  StandalonePostInput,
  StrategyPreview,
  StrategyScopeQuery,
  StrategyVersion,
  StrategyView,
  UnassignSocialPromptInput,
  UpdatePromptVersionInput,
} from '../models/social-engine.models';
import type { StudioSocialContent } from '../models/studio.models';
import type { LibraryPreset } from '../pages/social/prompts/prompts-model';

/** Query values that are undefined are left out. */
function query(values: Record<string, string | undefined>): HttpParams {
  return new HttpParams({ fromObject: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined && value !== '')) as Record<string, string> });
}

/**
 * Social engine endpoints (policy, strategy, plan, calendar, prompts, analytics) and the /v2/prompts library.
 * Errors reach the caller as HttpErrorResponse: show `error.error.message`, never the code.
 */
@Injectable({ providedIn: 'root' })
export class SocialEngineApiService {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(STUDIO_ORIGIN)}/studio/api/backend/v2`;
  private site(siteId: string) {
    return `${this.base}/sites/${siteId}/social`;
  }

  // ─── Policy and modes ────────────────────────────────────────────────

  getPolicy(siteId: string): Observable<SitePolicy> {
    return this.http.get<SitePolicy>(`${this.site(siteId)}/policy`);
  }
  /** workspace.manage. A channel left out keeps its mode. */
  setPolicy(siteId: string, modes: ChannelModesPatch): Observable<SitePolicy> {
    return this.http.put<SitePolicy>(`${this.site(siteId)}/policy`, { modes });
  }
  getPolicyMigration(siteId: string): Observable<PolicyMigration> {
    return this.http.get<PolicyMigration>(`${this.site(siteId)}/policy/migration`);
  }
  /** workspace.manage. `modes` are the modes chosen per channel; a channel left out takes the proposed one. */
  acceptPolicyMigration(siteId: string, modes: ChannelModesPatch): Observable<SitePolicy> {
    return this.http.post<SitePolicy>(`${this.site(siteId)}/policy/migration`, { modes });
  }
  /** workspace.manage. Without `siteId` it stops the whole workspace. */
  setEmergencyStop(input: { active: boolean; siteId?: string | null; reason?: string | null }): Observable<{ active: boolean }> {
    return this.http.post<{ active: boolean }>(`${this.base}/automation/emergency-stop`, input);
  }
  getCapabilities(siteId: string): Observable<{ items: PlatformCapabilities[] }> {
    return this.http.get<{ items: PlatformCapabilities[] }>(`${this.site(siteId)}/capabilities`);
  }
  /** What stops this post now. */
  getPostBlockers(socialId: string): Observable<{ blockers: SocialBlocker[] }> {
    return this.http.get<{ blockers: SocialBlocker[] }>(`${this.base}/social/${socialId}/blockers`);
  }

  // ─── Strategy and campaigns ──────────────────────────────────────────

  getStrategy(siteId: string, scope: StrategyScopeQuery = {}): Observable<StrategyView> {
    return this.http.get<StrategyView>(`${this.site(siteId)}/strategy`, { params: query({ level: scope.level, channel: scope.channel, campaignId: scope.campaignId }) });
  }
  /** projects.manage (tenant level: workspace.manage). The patch replaces whole sections. */
  saveStrategy(siteId: string, input: SaveStrategyInput): Observable<StrategyView> {
    return this.http.put<StrategyView>(`${this.site(siteId)}/strategy`, input);
  }
  listStrategyVersions(siteId: string, scope: StrategyScopeQuery): Observable<{ items: StrategyVersion[] }> {
    return this.http.get<{ items: StrategyVersion[] }>(`${this.site(siteId)}/strategy/versions`, { params: query({ level: scope.level, channel: scope.channel, campaignId: scope.campaignId }) });
  }
  restoreStrategy(siteId: string, input: RestoreStrategyInput): Observable<StrategyView> {
    return this.http.post<StrategyView>(`${this.site(siteId)}/strategy/restore`, input);
  }
  /** The next two weeks the strategy would plan. Writes nothing and calls no AI. */
  previewStrategy(siteId: string, channel: SocialChannel): Observable<StrategyPreview> {
    return this.http.get<StrategyPreview>(`${this.site(siteId)}/strategy/preview`, { params: { channel } });
  }
  listCampaigns(siteId: string, status?: string): Observable<{ items: SocialCampaign[] }> {
    return this.http.get<{ items: SocialCampaign[] }>(`${this.site(siteId)}/campaigns`, { params: query({ status }) });
  }
  createCampaign(siteId: string, input: CampaignInput): Observable<SocialCampaign> {
    return this.http.post<SocialCampaign>(`${this.site(siteId)}/campaigns`, input);
  }
  updateCampaign(id: string, input: CampaignInput): Observable<SocialCampaign> {
    return this.http.patch<SocialCampaign>(`${this.base}/social/campaigns/${id}`, input);
  }
  deleteCampaign(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/social/campaigns/${id}`);
  }

  // ─── Calendar, plan and posts ────────────────────────────────────────

  /** Range of at most 93 days; without `from` it starts now and lasts 30 days. */
  getCalendar(siteId: string, range: SocialCalendarQuery = {}): Observable<{ items: SocialCalendarItem[] }> {
    return this.http.get<{ items: SocialCalendarItem[] }>(`${this.site(siteId)}/calendar`, { params: query({ from: range.from, to: range.to, channel: range.channel }) });
  }
  /** Plans now, with no AI call. Without `channel` it plans every channel. */
  planNow(siteId: string, channel?: SocialChannel): Observable<{ planned: number }> {
    return this.http.post<{ planned: number }>(`${this.site(siteId)}/plan`, channel ? { channel } : {});
  }
  createPost(siteId: string, input: StandalonePostInput): Observable<{ id: string }> {
    return this.http.post<{ id: string }>(`${this.site(siteId)}/posts`, input);
  }
  /** Answers the updated plan item (409 `plan_item_started` once its post exists). */
  updatePlanItem(id: string, patch: PlanItemPatch): Observable<unknown> {
    return this.http.patch<unknown>(`${this.base}/social/plan-items/${id}`, patch);
  }
  /** projects.manage. "Escribir ahora": makes the post of an approved item and queues its writing, which spends AI. A repeat answers the same id. */
  startPlanItem(id: string): Observable<{ id: string }> {
    return this.http.post<{ id: string }>(`${this.base}/social/plan-items/${id}/start`, {});
  }
  /** Answers the updated SocialContent row. */
  setPostOverrides(socialId: string, overrides: SocialPostOverrides): Observable<StudioSocialContent> {
    return this.http.patch<StudioSocialContent>(`${this.base}/social/${socialId}/overrides`, overrides);
  }
  getDecisions(socialId: string): Observable<{ items: SocialDecision[] }> {
    return this.http.get<{ items: SocialDecision[] }>(`${this.base}/social/${socialId}/decisions`);
  }
  getRevisions(socialId: string): Observable<SocialRevisions> {
    return this.http.get<SocialRevisions>(`${this.base}/social/${socialId}/revisions`);
  }
  /** projects.manage. Copies an old text in as a new revision; answers the updated SocialContent row. */
  restoreRevision(socialId: string, revision: number): Observable<StudioSocialContent> {
    return this.http.post<StudioSocialContent>(`${this.base}/social/${socialId}/revisions/${revision}/restore`, {});
  }
  /** Same route as StudioApiService.regenerateSocial, with the parts to rewrite. Instructions: up to 500 characters. */
  regenerate(socialId: string, input: RegenerateInput = {}): Observable<RegenerateResult> {
    return this.http.post<RegenerateResult>(`${this.base}/social/${socialId}/regenerate`, input);
  }

  // ─── Overview, analytics, optimizations ──────────────────────────────

  getOverview(siteId: string): Observable<SocialOverview> {
    return this.http.get<SocialOverview>(`${this.site(siteId)}/overview`);
  }
  /** analytics.read. */
  getAnalytics(siteId: string, input: AnalyticsQuery = {}): Observable<SocialAnalytics> {
    return this.http.get<SocialAnalytics>(`${this.site(siteId)}/analytics`, { params: query({ channel: input.channel, from: input.from, to: input.to, groupBy: input.groupBy }) });
  }
  /** projects.manage. One budgeted AI call over the numbers; it never changes the strategy. */
  analyzeAnalytics(siteId: string, input: AnalyticsQuery = {}): Observable<AnalyticsAnalysis> {
    return this.http.post<AnalyticsAnalysis>(`${this.site(siteId)}/analytics/analyze`, input);
  }
  /** analytics.read. The last 50. */
  listOptimizations(siteId: string): Observable<{ items: SocialOptimization[] }> {
    return this.http.get<{ items: SocialOptimization[] }>(`${this.site(siteId)}/optimizations`);
  }
  /** projects.manage. */
  decideOptimization(id: string, decision: 'apply' | 'reject'): Observable<OptimizationDecisionResult> {
    return this.http.post<OptimizationDecisionResult>(`${this.base}/social/optimizations/${id}/${decision}`, {});
  }

  // ─── Social prompts (prompts.manage) ─────────────────────────────────

  listSocialSurfaces(): Observable<{ items: SocialSurface[] }> {
    return this.http.get<{ items: SocialSurface[] }>(`${this.base}/social/prompts/surfaces`);
  }
  /** Every social preset with its versions, templates and assignments, in one call. */
  listSocialPrompts(): Observable<{ items: LibraryPreset[] }> {
    return this.http.get<{ items: LibraryPreset[] }>(`${this.base}/social/prompts`);
  }
  /** `run: true` makes one paid AI call and saves nothing. */
  previewPrompt(input: PromptPreviewInput): Observable<PromptPreview> {
    return this.http.post<PromptPreview>(`${this.base}/social/prompts/preview`, input);
  }
  assignPrompt(input: AssignSocialPromptInput): Observable<PromptAssignment> {
    return this.http.post<PromptAssignment>(`${this.base}/social/prompts/assignments`, input);
  }
  /** 204 on success, 404 when no such assignment exists. */
  unassignPrompt(input: UnassignSocialPromptInput): Observable<void> {
    return this.http.delete<void>(`${this.base}/social/prompts/assignments`, { body: input });
  }

  // ─── Prompt library (/v2/prompts, prompts.manage) ────────────────────

  listPrompts(): Observable<PromptPresetSummary[]> {
    return this.http.get<PromptPresetSummary[]>(`${this.base}/prompts`);
  }
  getPrompt(id: string, projectId?: string): Observable<PromptPresetDetail> {
    return this.http.get<PromptPresetDetail>(`${this.base}/prompts/${id}`, { params: query({ projectId }) });
  }
  createPrompt(input: CreatePromptInput): Observable<PromptPresetDetail> {
    return this.http.post<PromptPresetDetail>(`${this.base}/prompts`, input);
  }
  duplicatePrompt(id: string): Observable<PromptPresetDetail> {
    return this.http.post<PromptPresetDetail>(`${this.base}/prompts/${id}/duplicate`, {});
  }
  createPromptVersion(id: string, input: CreatePromptVersionInput): Observable<PromptVersionDetail> {
    return this.http.post<PromptVersionDetail>(`${this.base}/prompts/${id}/versions`, input);
  }
  /** An approved version is read-only: editing creates the next version. */
  updatePromptVersion(id: string, versionId: string, input: UpdatePromptVersionInput): Observable<PromptVersionDetail> {
    return this.http.patch<PromptVersionDetail>(`${this.base}/prompts/${id}/versions/${versionId}`, input);
  }
  approvePromptVersion(id: string, versionId: string): Observable<PromptVersionDetail> {
    return this.http.post<PromptVersionDetail>(`${this.base}/prompts/${id}/versions/${versionId}/approve`, {});
  }
  /** Copies an old version into a new one; answers the preset detail. */
  restorePromptVersion(id: string, versionId: string): Observable<PromptPresetDetail> {
    return this.http.post<PromptPresetDetail>(`${this.base}/prompts/${id}/versions/${versionId}/restore`, {});
  }
  /** Article prompts only (workspace or site). Social prompts use assignPrompt. */
  assignPromptVersion(id: string, input: { versionId: string; siteId?: string }): Observable<PromptAssignment> {
    return this.http.post<PromptAssignment>(`${this.base}/prompts/${id}/assignments`, input);
  }
}
