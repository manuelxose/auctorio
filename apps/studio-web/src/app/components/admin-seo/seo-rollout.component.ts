import { TPipe } from '../../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AdminSeoOpsApiService, SeoHealth, SeoRollout } from '../../services/admin-seo-ops-api.service';
import { ConfirmService } from '../../services/confirm.service';
import { ToastService } from '../../services/toast.service';
import { SEO_LOCALE, seoError } from '../seo-labels';
import { AppIconComponent } from '../ui/app-icon.component';

const STAGES = [
  { id: 0, label: '0 · Cerrado', text: 'Nadie usa datos SEO externos. Se sigue con lo guardado.' },
  { id: 1, label: '1 · Interno', text: 'Solo los workspaces marcados: los propios y las cuentas de prueba autorizadas.' },
  { id: 2, label: '2 · Piloto', text: 'Solo los marcados, con límite mensual propio (Presupuestos) y derechos comerciales del proveedor confirmados.' },
  { id: 3, label: '3 · Ampliación', text: 'Los marcados y un porcentaje estable del resto. Exige derechos comerciales.' },
  { id: 4, label: '4 · General', text: 'Todos los workspaces. Exige derechos comerciales.' },
];
const CHECKS: Record<string, string> = {
  emergency_stop: 'Parada de emergencia activa', circuit_open: 'Proveedor en pausa', price_changed: 'Un proveedor cobró por encima de su máximo', price_review_due: 'Precio sin revisar desde hace más de 90 días', budget_near_limit: 'Presupuesto al 80 % o más',
  billing_uncertain: 'Peticiones sin confirmar', reservations_not_recovered: 'Reservas sin recuperar', site_over_target: 'Sitio por encima del objetivo mensual', search_console_disconnected: 'Sitios con Search Console desconectado',
  worker_stale: 'Worker sin actividad', commercial_rights_unverified: 'Derechos comerciales sin confirmar',
};
const STATUS = { ok: 'Sin incidencias', warning: 'Con avisos', critical: 'Requiere atención' } as const;

/** Who may use external SEO data, and what needs an operator. Reading it calls no provider. */
@Component({
  selector: 'app-seo-rollout',
  standalone: true,
  providers: SEO_LOCALE,
  imports: [TPipe, CommonModule, FormsModule, AppIconComponent],
  styles: [`
    :host { display: grid; gap: 14px; } :host > * { margin-block: 0 !important; min-width: 0; }
    fieldset { border: 0; margin: 12px 0 0; padding: 0; display: grid; gap: 8px; } legend { font-weight: 500; margin-bottom: 6px; padding: 0; }
    label.option { display: flex; gap: 10px; align-items: start; min-height: 24px; } label.option span { min-width: 0; overflow-wrap: anywhere; } label.option small { display: block; color: var(--au-muted); font-size: var(--au-fs-metadata); }
    .tenants { max-height: 260px; overflow: auto; } ul { margin: 10px 0 0; padding-left: 18px; } li { overflow-wrap: anywhere; }
  `],
  template: `
    @if (failed(); as reason) { <div class="au-banner au-banner--error" role="alert"><app-icon name="warning"></app-icon><span class="au-banner__text">{{ reason }}</span><button class="au-banner__action" type="button" (click)="load()">{{ 'Reintentar' | t }}</button></div> }
    @if (health(); as h) {
      <section class="au-panel au-panel--padded" aria-labelledby="sh-title">
        <h2 class="au-panel__title" id="sh-title">Salud: {{ statusLabel(h.status) | t }}</h2>
        @if (h.checks.length) { <ul>@for (check of h.checks; track $index) { <li><strong>{{ check.level === 'critical' ? 'Crítico' : 'Aviso' }}.</strong> {{ checkLabel(check.code) | t }}{{ check.subject ? ': ' + check.subject : '' }}{{ check.value !== null ? ' (' + check.value + (check.code === 'budget_near_limit' ? ' %' : '') + ')' : '' }}</li> }</ul> } @else { <p>No hay nada que revisar a las {{ h.at | date: 'HH:mm' }}.</p> }
      </section>
    }
    @if (rollout(); as r) {
      <form class="au-panel au-panel--padded" (ngSubmit)="save()" aria-labelledby="ro-title">
        <h2 class="au-panel__title" id="ro-title">{{ 'Activación gradual' | t }}</h2>
        <fieldset><legend>{{ 'Etapa' | t }}</legend>
          @for (stage of stages; track stage.id) { <label class="option"><input type="radio" name="stage" [value]="stage.id" [(ngModel)]="r.stage" /><span>{{ stage.label | t }}<small>{{ stage.text }}</small></span></label> }
        </fieldset>
        @if (r.stage === 3) { <label class="au-field au-mt-3"><span class="au-field__label">{{ 'Porcentaje de workspaces' | t }}</span><input class="au-input" type="number" name="percent" min="0" max="100" [(ngModel)]="r.percent" /></label> }
        @if (r.stage >= 1 && r.stage <= 3) {
          <fieldset><legend>{{ 'Workspaces marcados' | t }}</legend><div class="tenants">
            @for (tenant of r.tenants; track tenant.id) { <label class="option"><input type="checkbox" [name]="'t-' + tenant.id" [checked]="r.tenantIds.includes(tenant.id)" (change)="toggle(tenant.id)" /><span>{{ tenant.name }}{{ tenant.status === 'active' ? '' : ' (suspendido)' }}</span></label> } @empty { <p>{{ 'No hay workspaces.' | t }}</p> }
          </div></fieldset>
        }
        <button class="au-btn au-btn--primary au-mt-3" type="submit" [disabled]="busy()">{{ 'Guardar etapa' | t }}</button>
      </form>
    } @else if (!failed()) { <div class="au-skeleton" style="height: 160px" [attr.aria-label]="'Cargando la activación' | t"></div> }
  `,
})
export class SeoRolloutComponent implements OnInit {
  private readonly api = inject(AdminSeoOpsApiService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly stages = STAGES;
  readonly health = signal<SeoHealth | null>(null);
  readonly rollout = signal<SeoRollout | null>(null);
  readonly failed = signal('');
  readonly busy = signal(false);
  private savedStage = 0;

  ngOnInit(): void {
    void this.load();
  }

  statusLabel(status: SeoHealth['status']): string {
    return STATUS[status];
  }
  checkLabel(code: string): string {
    return CHECKS[code] ?? code;
  }

  toggle(id: string): void {
    this.rollout.update((value) => value && { ...value, tenantIds: value.tenantIds.includes(id) ? value.tenantIds.filter((entry) => entry !== id) : [...value.tenantIds, id] });
  }

  async load(): Promise<void> {
    try {
      const [health, rollout] = await Promise.all([firstValueFrom(this.api.health()), firstValueFrom(this.api.rollout())]);
      this.failed.set('');
      this.health.set(health);
      this.rollout.set(rollout);
      this.savedStage = rollout.stage;
    } catch (error) {
      this.failed.set(seoError(error, 'No se ha podido leer la activación.'));
    }
  }

  async save(): Promise<void> {
    const { stage, percent, tenantIds } = this.rollout()!;
    if (stage > this.savedStage && !(await this.confirm.confirm({ title: '¿Abrir los datos SEO externos?', message: 'Los workspaces de esta etapa podrán gastar dentro de los presupuestos.', confirmLabel: 'Abrir', cancelLabel: 'Cancelar' }))) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.saveRollout({ stage, percent: Number(percent), tenantIds }));
      this.toast.success('Etapa guardada.');
      await this.load();
    } catch (error) {
      this.toast.error(seoError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
