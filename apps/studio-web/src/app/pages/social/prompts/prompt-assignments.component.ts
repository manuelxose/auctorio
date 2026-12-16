import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { SocialCampaign, SocialChannel, SocialSurface } from '../../../models/social-engine.models';
import { apiErrorMessage } from '../../../services/api-error';
import { SocialEngineApiService } from '../../../services/social-engine-api.service';
import { TPipe, tr } from '../../../services/studio-i18n.service';
import { ToastService } from '../../../services/toast.service';
import { SOCIAL_CHANNELS } from '../../../components/social/social-channel';
import { CHANNEL_LABELS, FORMAT_LABELS, INTENT_LABELS, labelOf } from '../../../components/social/social-labels';
import { LEVEL_LABELS, winningAssignment, type AssignmentLevel, type LibraryAssignment, type LibraryPreset } from './prompts-model';


/** Where each published version is used, a form to add one, and a check of which one wins for a combination. */
@Component({
  selector: 'app-prompt-assignments',
  standalone: true,
  imports: [FormsModule, TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: grid; gap: var(--au-s3, 12px); }
    .as__list { margin: 0; padding: 0; list-style: none; display: grid; }
    .as__list li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid var(--au-border); font-size: var(--au-fs-body-sm); }
    .as__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
    .as__win { margin: 0; padding: 8px 12px; border: 1px solid var(--au-border); border-radius: var(--au-r-sm); background: var(--au-surface-2); font-size: var(--au-fs-body-sm); }
  `],
  template: `
    <h4 class="au-panel__title">{{ 'Dónde se usa' | t }}</h4>
    @if (rows().length) {
      <ul class="as__list">
        @for (row of rows(); track row.a.id) {
          <li>
            <span><strong>{{ row.where | t }}</strong>@if (row.extra) { · {{ row.extra | t }} } — {{ row.version }}</span>
            @if (canEdit()) { <button type="button" class="au-btn au-btn--ghost au-btn--sm" (click)="remove(row.a)">{{ 'Quitar' | t }}</button> }
          </li>
        }
      </ul>
    } @else {
      <p class="au-muted">{{ 'Ninguna versión propia se usa todavía: se aplica el texto predeterminado de Auctorio.' | t }}</p>
    }

    @if (canEdit()) {
      @if (published().length) {
        <details>
          <summary>{{ 'Usar una versión publicada' | t }}</summary>
          <div class="as__grid au-mt-2">
            <div class="au-field">
              <label class="au-field__label" for="as-version">{{ 'Versión' | t }}</label>
              <select id="as-version" class="au-select" [ngModel]="versionId()" (ngModelChange)="versionId.set($event)">
                @for (v of published(); track v.id) { <option [value]="v.id">{{ v.label }}</option> }
              </select>
            </div>
            <div class="au-field">
              <label class="au-field__label" for="as-level">{{ 'Se aplica a' | t }}</label>
              <select id="as-level" class="au-select" [ngModel]="level()" (ngModelChange)="level.set($event)">
                @for (item of levels; track item) { <option [value]="item">{{ levelLabels[item] | t }}</option> }
              </select>
            </div>
            @if (level() === 'channel') {
              <div class="au-field">
                <label class="au-field__label" for="as-channel">{{ 'Red' | t }}</label>
                <select id="as-channel" class="au-select" [ngModel]="channel()" (ngModelChange)="channel.set($event)">
                  @for (item of channels; track item) { <option [value]="item">{{ channelLabels[item] | t }}</option> }
                </select>
              </div>
            }
            @if (level() === 'campaign') {
              <div class="au-field">
                <label class="au-field__label" for="as-campaign">{{ 'Campaña' | t }}</label>
                <select id="as-campaign" class="au-select" [ngModel]="campaignId()" (ngModelChange)="campaignId.set($event)">
                  <option value="">{{ 'Elige una campaña' | t }}</option>
                  @for (c of campaigns(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
                </select>
              </div>
            }
            <div class="au-field">
              <label class="au-field__label" for="as-format">{{ 'Solo para este formato (opcional)' | t }}</label>
              <select id="as-format" class="au-select" [ngModel]="format()" (ngModelChange)="format.set($event)">
                <option value="">{{ 'Cualquiera' | t }}</option>
                @for (f of formats; track f.id) { <option [value]="f.id">{{ f.label | t }}</option> }
              </select>
            </div>
            <div class="au-field">
              <label class="au-field__label" for="as-intent">{{ 'Solo para esta intención (opcional)' | t }}</label>
              <select id="as-intent" class="au-select" [ngModel]="intent()" (ngModelChange)="intent.set($event)">
                <option value="">{{ 'Cualquiera' | t }}</option>
                @for (i of intents; track i.id) { <option [value]="i.id">{{ i.label | t }}</option> }
              </select>
            </div>
            <div class="au-field">
              <label class="au-field__label" for="as-audience">{{ 'Solo para esta audiencia (opcional)' | t }}</label>
              <input id="as-audience" class="au-input" maxlength="60" [ngModel]="audience()" (ngModelChange)="audience.set($event)" />
            </div>
          </div>
          <button type="button" class="au-btn au-btn--primary au-mt-2" [disabled]="!canAssign()" (click)="assign()">{{ 'Usar esta versión' | t }}</button>
        </details>
      } @else {
        <p class="au-hint">{{ 'Publica una versión para poder usarla.' | t }}</p>
      }
    }

    <h4 class="au-panel__title">{{ 'Cuál gana' | t }}</h4>
    <p class="au-muted">{{ 'Elige una situación y se muestra qué versión se usaría. Gana lo más concreto: campaña, red de un sitio, sitio, espacio de trabajo y, si no hay nada, el texto predeterminado.' | t }}</p>
    <div class="as__grid">
      <div class="au-field">
        <label class="au-field__label" for="tc-channel">{{ 'Red' | t }}</label>
        <select id="tc-channel" class="au-select" [ngModel]="testChannel()" (ngModelChange)="testChannel.set($event)">
          <option value="">{{ 'Cualquiera' | t }}</option>
          @for (item of channels; track item) { <option [value]="item">{{ channelLabels[item] | t }}</option> }
        </select>
      </div>
      <div class="au-field">
        <label class="au-field__label" for="tc-campaign">{{ 'Campaña' | t }}</label>
        <select id="tc-campaign" class="au-select" [ngModel]="testCampaign()" (ngModelChange)="testCampaign.set($event)">
          <option value="">{{ 'Ninguna' | t }}</option>
          @for (c of campaigns(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
        </select>
      </div>
      <div class="au-field">
        <label class="au-field__label" for="tc-format">{{ 'Formato' | t }}</label>
        <select id="tc-format" class="au-select" [ngModel]="testFormat()" (ngModelChange)="testFormat.set($event)">
          <option value="">{{ 'Cualquiera' | t }}</option>
          @for (f of formats; track f.id) { <option [value]="f.id">{{ f.label | t }}</option> }
        </select>
      </div>
      <div class="au-field">
        <label class="au-field__label" for="tc-intent">{{ 'Intención' | t }}</label>
        <select id="tc-intent" class="au-select" [ngModel]="testIntent()" (ngModelChange)="testIntent.set($event)">
          <option value="">{{ 'Cualquiera' | t }}</option>
          @for (i of intents; track i.id) { <option [value]="i.id">{{ i.label | t }}</option> }
        </select>
      </div>
      <div class="au-field">
        <label class="au-field__label" for="tc-audience">{{ 'Audiencia' | t }}</label>
        <input id="tc-audience" class="au-input" maxlength="60" [ngModel]="testAudience()" (ngModelChange)="testAudience.set($event)" />
      </div>
    </div>
    <p class="as__win" role="status">
      @if (winner(); as w) { <strong>{{ w.version }}</strong> — {{ w.where | t }} } @else { <strong>{{ 'Texto predeterminado de Auctorio' | t }}</strong> }
    </p>
  `,
})
export class PromptAssignmentsComponent {
  private readonly api = inject(SocialEngineApiService);
  private readonly toast = inject(ToastService);

  readonly surface = input.required<SocialSurface>();
  readonly presets = input.required<readonly LibraryPreset[]>();
  readonly siteId = input.required<string>();
  readonly campaigns = input<readonly SocialCampaign[]>([]);
  readonly canEdit = input(false);
  readonly changed = output<void>();

  readonly levels: readonly AssignmentLevel[] = ['tenant', 'site', 'channel', 'campaign'];
  readonly levelLabels = LEVEL_LABELS;
  readonly channels = SOCIAL_CHANNELS;
  readonly channelLabels = CHANNEL_LABELS;
  readonly formats = Object.entries(FORMAT_LABELS).map(([id, label]) => ({ id, label }));
  readonly intents = Object.entries(INTENT_LABELS).map(([id, label]) => ({ id, label }));

  readonly versionId = signal('');
  readonly level = signal<AssignmentLevel>('site');
  readonly channel = signal<SocialChannel>('instagram');
  readonly campaignId = signal('');
  readonly format = signal('');
  readonly intent = signal('');
  readonly audience = signal('');
  readonly testChannel = signal('');
  readonly testCampaign = signal('');
  readonly testFormat = signal('');
  readonly testIntent = signal('');
  readonly testAudience = signal('');

  private readonly versionLabels = computed(() => new Map(this.presets().flatMap((p) => p.versions.map((v) => [v.id, `${p.name} v${v.versionNumber}`] as const))));
  readonly published = computed(() => this.presets().flatMap((p) => p.versions.filter((v) => v.status === 'approved').map((v) => ({ id: v.id, label: `${p.name} v${v.versionNumber}` }))));
  private readonly publishedIds = computed(() => new Set(this.published().map((v) => v.id)));
  private readonly all = computed(() => this.presets().flatMap((p) => p.assignments));

  readonly rows = computed(() => this.all().map((a) => this.describe(a)));
  readonly canAssign = computed(() => !!this.versionId() && (this.level() !== 'campaign' || !!this.campaignId()));

  readonly winner = computed(() => {
    const a = winningAssignment(this.all(), this.publishedIds(), {
      siteId: this.siteId(), channel: (this.testChannel() || null) as SocialChannel | null, campaignId: this.testCampaign() || null,
      format: this.testFormat() || null, intent: this.testIntent() || null, audience: this.testAudience().trim() || null,
    });
    return a ? this.describe(a) : null;
  });

  constructor() {
    effect(() => { if (!this.published().some((v) => v.id === this.versionId())) this.versionId.set(this.published()[0]?.id ?? ''); });
  }

  private describe(a: LibraryAssignment) {
    const here = !a.siteId || a.siteId === this.siteId();
    const campaign = this.campaigns().find((c) => c.id === a.campaignId)?.name;
    let where: string = LEVEL_LABELS[a.level];
    if (a.level === 'campaign') where = campaign ? tr('Campaña «{name}»', { name: campaign }) : tr('Una campaña');
    else if (a.level === 'channel') where = tr('{channel} de este sitio', { channel: labelOf(CHANNEL_LABELS, a.channel) });
    else if (a.level === 'site') where = tr('Este sitio');
    if (!here) where = tr('Otro sitio');
    const parts = [a.format && labelOf(FORMAT_LABELS, a.format), a.intent && labelOf(INTENT_LABELS, a.intent), a.audience].filter((x): x is string => !!x);
    return { a, where, extra: parts.length ? tr('solo {parts}', { parts: parts.map((p) => tr(p)).join(', ') }) : '', version: this.versionLabels().get(a.versionId) ?? tr('Versión retirada') };
  }

  assign(): void {
    const level = this.level();
    const selectors = { format: this.format() || undefined, intent: this.intent() || undefined, audience: this.audience().trim() || undefined };
    const target = level === 'tenant' ? {} : level === 'campaign' ? { campaignId: this.campaignId() } : level === 'channel' ? { siteId: this.siteId(), channel: this.channel() } : { siteId: this.siteId() };
    this.api.assignPrompt({ surface: this.surface().id, versionId: this.versionId(), ...target, ...selectors }).subscribe({
      next: () => { this.toast.success(tr('Versión asignada.')); this.changed.emit(); },
      error: (e) => this.toast.error(apiErrorMessage(e, tr('No se pudo asignar la versión.'))),
    });
  }

  remove(a: LibraryAssignment): void {
    this.api.unassignPrompt({ surface: this.surface().id, siteId: a.siteId ?? undefined, channel: a.channel ?? undefined, campaignId: a.campaignId ?? undefined, format: a.format ?? undefined, intent: a.intent ?? undefined, audience: a.audience ?? undefined }).subscribe({
      next: () => { this.toast.success(tr('Asignación quitada.')); this.changed.emit(); },
      error: (e) => this.toast.error(apiErrorMessage(e, tr('No se pudo quitar la asignación.'))),
    });
  }
}
