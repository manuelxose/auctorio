import { TPipe } from '../services/studio-i18n.service';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SocialSetupGuideComponent } from '../components/social-setup-guide.component';
import type { SiteSocialSettings, SocialChannel } from '../models/studio.models';
import { AppContextService } from '../services/app-context.service';
import { StudioApiService } from '../services/studio-api.service';
import { ToastService } from '../services/toast.service';

const WORKFLOWS: Array<{ id: SiteSocialSettings['workflow']; label: string; hint: string }> = [
  { id: 'auto', label: 'Automático', hint: 'Los posts se aprueban y programan en cuanto se generan.' },
  { id: 'approve', label: 'Aprobar antes', hint: 'Recomendado. Revisas cada post y después se programa.' },
  { id: 'manual', label: 'Manual', hint: 'Los posts aprobados quedan listos para publicarlos a mano.' },
];
const DAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const CATEGORIES = [
  { id: 'educational', label: 'Educativo' },
  { id: 'philosophical', label: 'Filosófico' },
  { id: 'myths', label: 'Mitos' },
  { id: 'storytelling', label: 'Storytelling' },
];


@Component({
  selector: 'app-social-settings-page',
  standalone: true,
  imports: [TPipe, FormsModule, RouterLink, SocialSetupGuideComponent],
  template: `
    <section class="au-page soc-settings">
    <header class="au-page__header">
      <div><p class="au-page__eyebrow">{{ 'Configuración · Redes' | t }}</p>
      <h1 class="au-page__title">{{ 'Ajustes de redes' | t }}</h1>
      <p class="au-page__subtitle">{{ 'Flujo, horarios y estilo de las publicaciones de este sitio.' | t }}</p>
      </div><a class="au-btn au-btn--secondary" routerLink="/studio/social">{{ 'Ver publicaciones' | t }}</a>
    </header>

    <label class="au-field">
      <span>{{ 'Canal de conexión' | t }}</span>
      <select class="au-input" [ngModel]="channel()" (ngModelChange)="channel.set($event)">
        <option value="instagram">{{ 'Instagram' | t }}</option>
        <option value="x">{{ 'X' | t }}</option>
      </select>
    </label>
    <app-social-setup-guide [platform]="channel()" />

    @if (settings(); as s) {
      <section class="au-panel" aria-labelledby="soc-workflow">
        <div class="au-panel__header"><h2 id="soc-workflow" class="au-panel__title">{{ 'Flujo de publicación' | t }}</h2></div>
        <div class="soc-cards" role="radiogroup" [attr.aria-label]="'Flujo de publicación' | t">
          @for (w of workflows; track w.id) {
            <button type="button" class="au-btn soc-card" role="radio" [attr.aria-checked]="s.workflow === w.id"
              [class.au-btn--primary]="s.workflow === w.id" [class.au-btn--secondary]="s.workflow !== w.id" (click)="s.workflow = w.id">
              <strong>{{ w.label | t }}</strong><span>{{ w.hint }}</span>
            </button>
          }
        </div>
      </section>

      <section class="au-panel" aria-labelledby="soc-schedule">
        <div class="au-panel__header"><h2 id="soc-schedule" class="au-panel__title">{{ 'Calendario' | t }}</h2></div>
        <fieldset class="soc-days"><legend>{{ 'Días' | t }}</legend>
          @for (d of days; track $index) {
            <label><input type="checkbox" [checked]="s.postDays.includes($index)" (change)="toggleDay($index)" /> {{ d }}</label>
          }
        </fieldset>
        <label class="au-field"><span>{{ 'Hora' | t }}</span>
          <select class="au-input" [(ngModel)]="s.postTime" name="postTime" [attr.aria-label]="'Hora' | t">
            @for (t of times; track t) { <option [value]="t">{{ t }}</option> }
          </select>
        </label>
        <label class="au-field"><span>{{ 'Zona horaria' | t }}</span><input class="au-input" [(ngModel)]="s.timezone" name="timezone" /></label>
      </section>

      <section class="au-panel" aria-labelledby="soc-content">
        <div class="au-panel__header"><h2 id="soc-content" class="au-panel__title">{{ 'Contenido' | t }}</h2></div>
        <fieldset class="soc-days"><legend>{{ 'Categorías' | t }}</legend>
          @for (c of categories; track c.id) {
            <label><input type="checkbox" [checked]="s.categories.includes(c.id)" (change)="toggleCategory(c.id)" /> {{ c.label | t }}</label>
          }
        </fieldset>
        <label class="au-field"><span>{{ 'Estilo de imagen' | t }}</span>
          <select class="au-input" [(ngModel)]="s.imageStyle" name="imageStyle"><option value="photo">{{ 'Foto' | t }}</option><option value="sketch">{{ 'Boceto' | t }}</option></select>
        </label>
        <label class="au-field"><span>{{ 'Fuente' | t }}</span>
          <select class="au-input" [(ngModel)]="s.fontFamily" name="fontFamily"><option value="sans">{{ 'Sans' | t }}</option><option value="serif">{{ 'Serif' | t }}</option><option value="mono">{{ 'Mono' | t }}</option></select>
        </label>
        <label class="au-field"><span>{{ 'Resaltado' | t }}</span>
          <select class="au-input" [(ngModel)]="s.highlightStyle" name="highlightStyle">
            <option value="color">{{ 'Color' | t }}</option><option value="marker">{{ 'Marcador' | t }}</option><option value="underline">{{ 'Subrayado' | t }}</option><option value="none">{{ 'Ninguno' | t }}</option>
          </select>
        </label>
        <label><input type="checkbox" [(ngModel)]="s.useLogo" name="useLogo" /> {{ 'Usar logo en vez del dominio' | t }}</label>
        <label><input type="checkbox" [(ngModel)]="s.showBrandMark" name="showBrandMark" /> {{ 'Marca en cada slide' | t }}</label>
        <div><button type="button" class="au-btn au-btn--primary" [disabled]="saving()" (click)="save()">{{ 'Guardar ajustes' | t }}</button></div>
      </section>

      <section class="au-panel" aria-labelledby="soc-preview">
        <div class="au-panel__header"><h2 id="soc-preview" class="au-panel__title">{{ 'Vista previa' | t }}</h2></div>
        <div class="soc-preview" [attr.data-font]="s.fontFamily" [attr.data-highlight]="s.highlightStyle" [attr.data-style]="s.imageStyle">
          <figure class="soc-slide" [attr.aria-label]="'Primer slide' | t">
            <p class="soc-slide__title">5 <mark>{{ 'claves' | t }}</mark> {{ 'del artículo' | t }}</p>
            @if (s.showBrandMark) { <span class="soc-slide__brand">{{ brand() }}</span> }
          </figure>
          <figure class="soc-slide" [attr.aria-label]="'Último slide' | t">
            <p class="soc-slide__title">{{ 'Lee el artículo' | t }} <mark>{{ 'completo' | t }}</mark></p>
            <span class="soc-slide__brand">{{ s.useLogo ? 'Logo' : brand() }}</span>
          </figure>
        </div>
      </section>
    }
    </section>
  `,
  styles: [`
    .soc-settings { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .soc-settings > .au-field { max-width: 360px; margin: 0; }
    .soc-preview { flex-wrap: wrap; }
    .soc-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    .soc-card { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; text-align: left; white-space: normal; height: auto; padding: 12px; }
    .soc-days { display: flex; flex-wrap: wrap; gap: 12px; border: 0; padding: 0; margin: 0 0 12px; }
    .soc-preview { display: flex; gap: 12px; }
    .soc-slide { position: relative; width: 160px; height: 200px; margin: 0; padding: 14px; border-radius: 8px; background: var(--au-text); color: var(--au-surface); display: flex; align-items: center; font-family: system-ui, sans-serif; }
    .soc-preview[data-style="sketch"] .soc-slide { background: var(--au-warning-soft); color: var(--au-text); }
    .soc-preview[data-font="serif"] .soc-slide { font-family: Georgia, serif; }
    .soc-preview[data-font="mono"] .soc-slide { font-family: ui-monospace, monospace; }
    .soc-slide__title { font-size: 18px; font-weight: 500; margin: 0; }
    .soc-slide mark { background: none; color: inherit; }
    .soc-preview[data-highlight="color"] mark { color: var(--au-warning); }
    .soc-preview[data-highlight="marker"] mark { background: var(--au-warning); color: var(--au-text); }
    .soc-preview[data-highlight="underline"] mark { text-decoration: underline 3px var(--au-warning); }
    .soc-slide__brand { position: absolute; bottom: 8px; left: 14px; font-size: 11px; opacity: .8; }
  `],
})
export class SocialSettingsPageComponent implements OnInit {
  private readonly api = inject(StudioApiService);
  private readonly appContext = inject(AppContextService);
  private readonly toast = inject(ToastService);

  readonly workflows = WORKFLOWS;
  readonly days = DAYS;
  readonly times = TIMES;
  readonly categories = CATEGORIES;
  readonly settings = signal<SiteSocialSettings | null>(null);
  readonly channel = signal<SocialChannel>('instagram');
  readonly saving = signal(false);
  private readonly siteId = computed(() => this.appContext.activeSite()?.id ?? null);
  readonly brand = computed(() => this.appContext.activeSite()?.name || 'tu-sitio.com');

  ngOnInit(): void {
    const siteId = this.siteId();
    if (siteId) this.api.getSocialSettings(siteId).subscribe({ next: (s) => this.settings.set(s), error: () => this.toast.error('No se pudieron cargar los ajustes sociales.') });
  }

  toggleDay(day: number): void {
    const s = this.settings();
    if (s) s.postDays = s.postDays.includes(day) ? s.postDays.filter((d) => d !== day) : [...s.postDays, day].sort();
  }

  toggleCategory(category: string): void {
    const s = this.settings();
    if (s) s.categories = s.categories.includes(category) ? s.categories.filter((c) => c !== category) : [...s.categories, category];
  }

  save(): void {
    const s = this.settings();
    const siteId = this.siteId();
    if (!s || !siteId) return;
    const { siteId: _ignored, ...patch } = s;
    this.saving.set(true);
    this.api.putSocialSettings(siteId, patch).subscribe({
      next: (saved) => { this.settings.set(saved); this.saving.set(false); this.toast.success('Ajustes guardados. Se aplican a los posts nuevos.'); },
      error: (err) => { this.saving.set(false); this.toast.error(err?.error?.message ?? 'No se pudieron guardar los ajustes.'); },
    });
  }
}