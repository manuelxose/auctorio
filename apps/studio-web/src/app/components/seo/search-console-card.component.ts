import { tr } from '../../services/studio-i18n.service';
import { TPipe } from '../../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AppContextService } from '../../services/app-context.service';
import { ConfirmService } from '../../services/confirm.service';
import { SearchConsoleStatus, SeoIntelligenceApiService } from '../../services/seo-intelligence-api.service';
import { ToastService } from '../../services/toast.service';
import { SEO_LOCALE, SEARCH_CONSOLE_STATUS, seoError } from '../seo-labels';
import { AppIconComponent } from '../ui/app-icon.component';

/** The site's Search Console connection: connect, choose the property, synchronize and disconnect. */
@Component({
  selector: 'app-search-console-card',
  standalone: true,
  providers: SEO_LOCALE,
  imports: [TPipe, CommonModule, AppIconComponent],
  styles: [`
    .head, .actions { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 10px; }
    .actions { justify-content: flex-start; margin-top: 12px; }
    p, .steps { font-size: var(--au-fs-body-sm); overflow-wrap: anywhere; }
    .steps { margin: 12px 0; padding-left: 20px; display: grid; gap: 6px; }
    textarea { width: 100%; font-family: var(--au-font-mono, monospace); font-size: 12px; }
    .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .ident { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .ident h2 { margin: 0; }
    .ident p { margin: 2px 0 0; color: var(--au-muted); }
    .logo { flex: none; width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; background: color-mix(in srgb, var(--au-text) 12%, transparent); color: var(--au-muted); }
    .status { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 500; background: var(--au-surface-muted, var(--au-surface)); color: var(--au-muted); }
    .status::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    .status[data-s="active"] { background: var(--au-success-soft); color: var(--au-success); }
    .status[data-s="error"], .status[data-s="revoked"] { background: var(--au-danger-soft); color: var(--au-danger); }
    .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin: 16px 0 0; }
    .facts > div { padding: 12px 14px; border: 1px solid var(--au-border); border-radius: 12px; min-width: 0; }
    .facts dt { font-size: 12px; color: var(--au-muted); margin-bottom: 4px; }
    .facts dd { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
    .facts small { display: block; font-weight: 400; color: var(--au-muted); margin-top: 2px; }
    .danger { margin-top: 16px; padding: 14px 16px; border: 1px solid color-mix(in srgb, var(--au-danger) 30%, var(--au-border)); border-radius: 12px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .danger h3 { margin: 0 0 2px; font-size: 14px; }
    .danger p { margin: 0; color: var(--au-muted); }
    .danger .btns { display: flex; flex-wrap: wrap; gap: 8px; }
  `],
  template: `
    <section class="au-panel au-panel--padded" aria-labelledby="sc-title">
      @if (failed(); as reason) { <div class="au-banner au-banner--error" role="alert"><app-icon name="warning"></app-icon><span class="au-banner__text">{{ reason }}</span><button class="au-banner__action" type="button" (click)="load()">{{ 'Reintentar' | t }}</button></div> }
      @if (connection(); as c) {
        <div class="top">
          <div class="ident">
            <span class="logo" aria-hidden="true"><app-icon name="activity"></app-icon></span>
            <div><h2 class="au-panel__title" id="sc-title">{{ 'Conexión con Search Console' | t }}</h2><p>{{ 'Datos de Google para este sitio, de solo lectura.' | t }}</p></div>
          </div>
          <div class="head">
            <span class="status" [attr.data-s]="c.status">{{ label() | t }}</span>
            @if (editable()) {
              @if (c.status === 'active') {
                <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="!!busy() || c.syncing" (click)="sync()"><app-icon name="refresh"></app-icon>{{ busy() === 'sync' || c.syncing ? 'Sincronizando…' : 'Sincronizar ahora' }}</button>
              } @else if (!form()) {
                <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="!!busy()" (click)="form.set(true)">{{ c.status === 'not_connected' ? 'Conectar Search Console' : 'Volver a conectar' }}</button>
              }
            }
          </div>
        </div>
        @if (c.property || c.serviceAccount || c.syncedThrough) {
          <dl class="facts">
            @if (c.property) { <div><dt>{{ 'Propiedad' | t }}</dt><dd>{{ c.property }}</dd></div> }
            @if (c.serviceAccount) { <div><dt>{{ 'Cuenta de servicio' | t }}</dt><dd><code>{{ c.serviceAccount }}</code></dd></div> }
            @if (c.syncedThrough) { <div><dt>{{ 'Datos guardados' | t }}</dt><dd>{{ c.syncedFrom | date: 'd MMM y' }} – {{ c.syncedThrough | date: 'd MMM y' }}<small>{{ c.backfillComplete ? 'Historial completo' : 'Descargando el historial…' }}</small></dd></div> }
            @if (c.nextSyncAt) { <div><dt>{{ 'Próxima sincronización' | t }}</dt><dd>{{ c.nextSyncAt | date: 'd MMM, HH:mm' }}<small>Google publica con 2–3 días de retraso{{ (c.dataAgeDays ?? 0) > 5 ? '; estos tienen ' + c.dataAgeDays + ' días' : '' }}</small></dd></div> }
          </dl>
        }
        @if (form() && editable() && c.status !== 'active') {
          <ol class="steps">
            <li>{{ 'En' | t }} <a href="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com" target="_blank" rel="noopener">{{ 'Google Cloud' | t }}</a>{{ ', activa la' | t }} <b>{{ 'Google Search Console API' | t }}</b> {{ 'en tu proyecto.' | t }}</li>
            <li>{{ 'En' | t }} <a href="https://console.cloud.google.com/iam-admin/serviceaccounts" target="_blank" rel="noopener">{{ 'Cuentas de servicio' | t }}</a>{{ ', crea una cuenta y, en' | t }} <i>{{ 'Claves → Añadir clave → JSON' | t }}</i>{{ ', descarga su clave.' | t }}</li>
            <li>{{ 'En' | t }} <a href="https://search.google.com/search-console/users" target="_blank" rel="noopener">{{ 'Search Console → Configuración → Usuarios y permisos' | t }}</a> {{ 'de la propiedad de este dominio, añade el correo de la cuenta (' | t }}<code>…@….iam.gserviceaccount.com</code>) {{ 'con permiso' | t }} <i>{{ 'Restringido' | t }}</i>.</li>
            <li>{{ 'Pega aquí el contenido del archivo JSON o elígelo. Se cifra al guardarlo y nunca se vuelve a mostrar.' | t }}</li>
          </ol>
          <label class="au-label" for="sc-key">{{ 'Clave JSON de la cuenta de servicio' | t }}</label>
          <textarea id="sc-key" class="au-input" rows="5" spellcheck="false" autocomplete="off" placeholder='{ "type": "service_account", … }' [value]="key()" (input)="key.set($any($event.target).value)"></textarea>
          <div class="actions">
            <label class="au-btn au-btn--ghost au-btn--sm">{{ 'Elegir archivo' | t }}<input type="file" accept=".json,application/json" hidden (change)="readFile($event)"></label>
            <button class="au-btn au-btn--primary au-btn--sm" type="button" [disabled]="!!busy() || !key().trim()" (click)="connect()">{{ busy() === 'connect' ? 'Verificando con Google…' : 'Verificar y conectar' }}</button>
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="!!busy()" (click)="form.set(false); key.set('')">{{ 'Cancelar' | t }}</button>
          </div>
        }
        @if (!editable()) { <p>{{ 'Para conectarlo o desconectarlo hace falta el permiso de integraciones.' | t }}</p> }
        @if (c.lastError) { <p class="au-error" role="alert">Último error: {{ c.lastError }}. {{ c.nextSyncAt ? 'Próximo intento: ' + (c.nextSyncAt | date: 'd/MM/y, HH:mm') : 'No se reintentará hasta que vuelvas a conectar.' }}</p> }
        @if (c.status === 'pending_property' && editable()) {
          @if (properties().length) { <div class="actions" role="group" [attr.aria-label]="'Elegir propiedad' | t">@for (item of properties(); track item.property) { <button class="au-btn au-btn--secondary au-btn--sm" type="button" [disabled]="!!busy()" (click)="select(item.property)">{{ item.property }}</button> }</div> }
          @else { <p>{{ 'La cuenta de servicio no tiene acceso a ninguna propiedad de este dominio.' | t }}</p> }
        }
        @if (editable() && c.status !== 'not_connected') {
          <div class="danger" role="group" aria-labelledby="sc-danger">
            <div><h3 id="sc-danger">{{ 'Desconectar' | t }}</h3><p>{{ 'Deja de sincronizar. Puedes conservar las cifras guardadas o borrarlas para siempre.' | t }}</p></div>
            <div class="btns">
              <button class="au-btn au-btn--ghost au-btn--sm" type="button" [disabled]="!!busy()" (click)="disconnect(false)">{{ 'Desconectar y conservar datos' | t }}</button>
              <button class="au-btn au-btn--danger-ghost au-btn--sm" type="button" [disabled]="!!busy()" (click)="disconnect(true)">{{ 'Desconectar y borrar' | t }}</button>
            </div>
          </div>
        }
      } @else if (!failed()) { <div class="au-skeleton" style="height: 96px" [attr.aria-label]="'Cargando Search Console' | t"></div> }
    </section>
  `,
})
export class SearchConsoleCardComponent {
  private readonly api = inject(SeoIntelligenceApiService);
  private readonly app = inject(AppContextService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  readonly connection = signal<SearchConsoleStatus | null>(null);
  readonly properties = signal<Array<{ property: string }>>([]);
  readonly busy = signal('');
  readonly form = signal(false);
  readonly key = signal('');
  readonly failed = signal('');
  readonly editable = computed(() => this.app.can('integrations.manage'));
  readonly label = computed(() => SEARCH_CONSOLE_STATUS[this.connection()?.status ?? ''] ?? '');

  constructor() {
    effect(() => {
      if (this.app.activeSite()?.id) void this.load();
    });
  }

  async load(): Promise<void> {
    const siteId = this.app.activeSite()?.id;
    if (!siteId) return;
    try {
      const connection = await firstValueFrom(this.api.connection(siteId));
      if (siteId !== this.app.activeSite()?.id) return;
      this.failed.set('');
      this.connection.set(connection);
      this.properties.set(connection.status === 'pending_property' && this.editable() ? (await firstValueFrom(this.api.properties(siteId))).items : []);
    } catch (error) {
      this.failed.set(seoError(error, 'No se ha podido leer el estado de Search Console.'));
    }
  }

  private async work(name: string, run: (siteId: string) => Promise<void>): Promise<void> {
    const siteId = this.app.activeSite()?.id;
    if (this.busy() || !siteId) return;
    this.busy.set(name);
    try {
      await run(siteId);
    } catch (error) {
      this.toast.error(seoError(error));
    } finally {
      this.busy.set('');
      await this.load();
    }
  }

  async readFile(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) this.key.set(await file.text());
  }
  connect(): Promise<void> {
    return this.work('connect', async (siteId) => {
      await firstValueFrom(this.api.connect(siteId, this.key()));
      this.key.set('');
      this.form.set(false);
      this.toast.success('Search Console conectado y verificado con Google.');
    });
  }
  select(property: string): Promise<void> {
    return this.work('select', async (siteId) => void (await firstValueFrom(this.api.selectProperty(siteId, property))));
  }
  sync(): Promise<void> {
    return this.work('sync', async (siteId) => {
      const result = await firstValueFrom(this.api.sync(siteId));
      if (result.status === 'failed') this.toast.error(tr('Google no respondió bien: {error}', { error: result.error }));
      else this.toast.success(result.days ? `${result.days} día(s) nuevos.` : 'No hay días nuevos.');
    });
  }
  async disconnect(deleteData: boolean): Promise<void> {
    const ok = await this.confirm.confirm(deleteData
      ? { title: '¿Desconectar y borrar los datos?', message: 'Se borran para siempre las cifras de Search Console de este sitio y lo que se dedujo de ellas.', confirmLabel: 'Desconectar y borrar', cancelLabel: 'Cancelar', danger: true }
      : { title: '¿Desconectar Search Console?', message: 'Deja de sincronizarse. Los datos guardados se conservan.', confirmLabel: 'Desconectar', cancelLabel: 'Cancelar' });
    if (ok) await this.work('disconnect', async (siteId) => void (await firstValueFrom(this.api.disconnect(siteId, deleteData))));
  }
}
