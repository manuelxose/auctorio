import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AppIconComponent } from './ui/app-icon.component';
import { SocialSetupInfo } from '../models/studio.models';
import { StudioApiService } from '../services/studio-api.service';
import { TPipe, tr } from '../services/studio-i18n.service';

/** Suggested answer to X's "describe your use cases"; it must stay true to what Auctorio does with the API. */
const X_USE_CASE = 'Publicamos en X los artículos de nuestros sitios web, en cuentas cuyos titulares nos autorizan, y consultamos las estadísticas de esas publicaciones. No recopilamos datos de otros usuarios.';
/** Labels as the X console shows them in Spanish (checked 2026-12-15); the English texts use its English labels. */
const X_AUTH_STEPS = [
  'En tu app, pestaña «Keys & Tokens», busca «Configuración de autenticación de usuario» y pulsa «Configurar».',
  'En «Permisos de la app» elige «Leer y escribir».',
  'En «Tipo de App» elige «Aplicación Web, Aplicación Automatizada o Bot». X marca «Aplicación Nativa» por defecto y esa no sirve.',
  'En «URL del sitio web» pon la dirección de tu web.',
  'Pega esta URL en «URI de devolución de llamada / URL de redirección» y pulsa «Guardar Cambios»:',
];
const STEPS = ['Tu app', 'URL de retorno', 'Claves', 'Conectar'];

/**
 * Guided installer for Instagram and X: open the network's app, register the callback URL, paste the
 * two keys (checked with the network, stored encrypted on the server, never shown again) and sign in.
 */
@Component({
  selector: 'app-social-setup-guide',
  standalone: true,
  imports: [TPipe, FormsModule, AppIconComponent],
  template: `
    @if (setup(); as info) {
      <section class="au-setup-guide au-glass-card" [attr.aria-label]="'Conectar {platform}' | t: { platform: platformLabel() }">
        <h3 class="au-setup-guide__title">{{ 'Conectar {platform}' | t: { platform: platformLabel() } }}</h3>
        @if (platform() === 'x') {
          <p class="au-muted">{{ 'No hace falta para publicar en X: desde Social puedes hacerlo gratis, con el texto ya escrito. Conecta la cuenta solo si quieres que se publique sin ti; X cobra cada envío automático.' | t }}</p>
        }
        @if (!ready() && !info.canConfigure) {
          <p class="au-muted">{{ 'Un administrador de la plataforma tiene que activar {platform} una sola vez. Después podrás conectar tu cuenta iniciando sesión.' | t: { platform: platformLabel() } }}</p>
        } @else {
          @if (info.canConfigure) {
            <ol class="au-stepper">
              @for (label of steps; track label; let i = $index) {
                <li class="au-step" [class.is-current]="current() === i + 1" [class.is-done]="current() > i + 1" [attr.aria-current]="current() === i + 1 ? 'step' : null">
                  <span class="au-step__dot">@if (current() > i + 1) { <app-icon name="check"></app-icon> } @else { {{ i + 1 }} }</span>
                  <span class="au-step__label">{{ label | t }}</span>
                </li>
              }
            </ol>
          }

          @switch (current()) {
            @case (1) {
              @if (platform() === 'x') {
                <ol class="au-setup-guide__list">
                  <li>{{ 'Entra en la consola de X con tu cuenta.' | t }}</li>
                  <li>
                    {{ 'La primera vez, X te pide el alta de desarrollador: un nombre, para qué usarás la API y aceptar sus condiciones. Puedes pegar esta descripción si encaja con tu caso:' | t }}
                    <div class="au-setup-guide__callback">
                      <code>{{ xUseCase | t }}</code>
                      <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="copy(useCaseText())">
                        <app-icon [name]="copied() === useCaseText() ? 'check' : 'copy'"></app-icon>{{ (copied() === useCaseText() ? 'Copiado' : 'Copiar') | t }}
                      </button>
                    </div>
                  </li>
                  <li>{{ 'X crea una app con el alta: ábrela en el menú «Apps». Con el lápiz puedes cambiarle el nombre, que es el que verás al autorizar.' | t }}</li>
                  <li>{{ 'Pulsa «Comprar Créditos» en el tablero. X cobra por uso: sin saldo no deja conectar la cuenta ni publicar.' | t }} <a href="https://docs.x.com/x-api/getting-started/pricing" target="_blank" rel="noopener">{{ 'Ver precios de X' | t }}</a></li>
                </ol>
              } @else {
                <p>{{ 'Abre tu app en Meta for Developers. Debe tener el caso de uso de Instagram y el inicio de sesión con Facebook.' | t }}</p>
                <p class="au-muted">{{ 'La cuenta de Instagram debe ser profesional (empresa o creador) y estar vinculada a una página de Facebook que administres.' | t }}</p>
              }
              <div class="au-setup-guide__actions">
                <button class="au-btn au-btn--primary" type="button" (click)="step.set(2)">{{ 'Ya tengo la app' | t }}</button>
                <a class="au-btn au-btn--secondary" [href]="consoleUrl()" target="_blank" rel="noopener">{{ 'Abrir mis apps' | t }}</a>
              </div>
            }
            @case (2) {
              @if (platform() === 'x') {
                <ol class="au-setup-guide__list">
                  @for (line of xAuthSteps; track line) { <li>{{ line | t }}</li> }
                </ol>
              } @else {
                <p>{{ 'Copia esta URL y pégala en Inicio de sesión con Facebook → Configuración → «URI de redireccionamiento de OAuth válidos». Guarda los cambios en Meta.' | t }}</p>
              }
              <div class="au-setup-guide__callback">
                <code>{{ callbackUrl() }}</code>
                <button class="au-btn au-btn--secondary au-btn--sm" type="button" (click)="copy(callbackUrl())">
                  <app-icon [name]="copied() === callbackUrl() ? 'check' : 'copy'"></app-icon>{{ (copied() === callbackUrl() ? 'Copiado' : 'Copiar') | t }}
                </button>
              </div>
              @if (platform() !== 'x' && callbackUrl().startsWith('http://localhost')) {
                <p class="au-muted">{{ 'Si Meta no te deja añadir una dirección local, deja la app en modo desarrollo y continúa: ahí acepta localhost.' | t }}</p>
              }
              <div class="au-setup-guide__actions">
                <button class="au-btn au-btn--primary" type="button" (click)="step.set(3)">{{ 'Ya está guardada' | t }}</button>
                <button class="au-btn au-btn--ghost" type="button" (click)="step.set(1)">{{ 'Atrás' | t }}</button>
              </div>
            }
            @case (3) {
              <form (ngSubmit)="save()">
                <p>{{ (platform() === 'x' ? 'Copia el Client ID y el Client Secret de «Claves de OAuth 2.0», en la pestaña «Keys & Tokens». X solo enseña el Client Secret una vez: si ya no lo ves, genera otro. No sirven el Bearer Token ni la Consumer Key.' : 'En Meta, abre Configuración de la app → Básica y copia estas dos claves.') | t }}</p>
                <label class="au-field">
                  <span class="au-field__label">{{ (platform() === 'x' ? 'Client ID' : 'Identificador de la app') | t }}</span>
                  <input class="au-input" name="clientId" autocomplete="off" spellcheck="false" required [(ngModel)]="clientId" />
                </label>
                <label class="au-field">
                  <span class="au-field__label">{{ (platform() === 'x' ? 'Client Secret' : 'Clave secreta de la app') | t }}</span>
                  <input class="au-input" name="clientSecret" type="password" autocomplete="off" required [(ngModel)]="clientSecret" />
                  <span class="au-field__hint">{{ 'Se guarda cifrada y no se vuelve a mostrar.' | t }}</span>
                </label>
                @if (error()) { <p class="au-error" role="alert">{{ error() | t }}</p> }
                <div class="au-setup-guide__actions">
                  <button class="au-btn au-btn--primary" type="submit" [disabled]="busy() || !clientId().trim() || !clientSecret().trim()">{{ (busy() ? 'Comprobando…' : 'Comprobar y guardar') | t }}</button>
                  <button class="au-btn au-btn--ghost" type="button" [disabled]="busy()" (click)="step.set(2)">{{ 'Atrás' | t }}</button>
                </div>
              </form>
            }
            @default {
              <p>{{ 'Todo listo. Inicia sesión en {platform} y acepta los permisos; volverás a Studio con la cuenta conectada.' | t: { platform: platformLabel() } }}</p>
              @if (error()) { <p class="au-error" role="alert">{{ error() | t }}</p> }
              <div class="au-setup-guide__actions">
                <button class="au-btn au-btn--primary" type="button" [disabled]="busy()" (click)="connect()"><app-icon name="plug"></app-icon>{{ 'Conectar {platform}' | t: { platform: platformLabel() } }}</button>
                @if (info.canConfigure) { <button class="au-btn au-btn--ghost" type="button" [disabled]="busy()" (click)="step.set(3); editing.set(true)">{{ 'Cambiar las claves' | t }}</button> }
              </div>
            }
          }
        }
      </section>
    } @else if (loadFailed()) {
      <p class="au-error" role="alert">{{ 'No se pudo cargar el estado de la conexión. Recarga la página.' | t }}</p>
    }
  `,
  styles: [
    `
      .au-setup-guide { display: flex; flex-direction: column; gap: var(--au-s4); padding: var(--au-s5); margin: var(--au-s3) 0; }
      .au-setup-guide p { margin: 0; max-width: 68ch; }
      .au-setup-guide form { display: flex; flex-direction: column; gap: var(--au-s4); max-width: 520px; }
      .au-setup-guide .au-stepper, .au-setup-guide .au-field { margin-bottom: 0; }
      .au-setup-guide .au-stepper { padding: 4px; }
      .au-setup-guide .au-step { min-width: 0; }
      .au-setup-guide .au-step__label { white-space: normal; }
      .au-setup-guide .au-input { background: var(--au-surface-solid); }
      .au-setup-guide__list { display: grid; gap: var(--au-s3); margin: 0; padding-left: 20px; max-width: 68ch; }
      .au-setup-guide__list .au-setup-guide__callback { margin-top: var(--au-s2); }
      .au-setup-guide__title { font-size: var(--au-fs-section); font-weight: 500; margin: 0; }
      .au-setup-guide__actions, .au-setup-guide__callback { display: flex; flex-wrap: wrap; align-items: center; gap: var(--au-s2); }
      .au-setup-guide__callback code { padding: 8px 10px; border-radius: 8px; background: var(--au-surface-2); font: 13px var(--au-mono); overflow-wrap: anywhere; }
    `,
  ],
})
export class SocialSetupGuideComponent {
  private readonly api = inject(StudioApiService);
  readonly platform = input<'instagram' | 'facebook' | 'x'>('instagram');
  /** The network can be authorized from now on. */
  readonly configured = output<void>();

  readonly steps = STEPS;
  readonly setup = signal<SocialSetupInfo | null>(null);
  readonly loadFailed = signal(false);
  readonly busy = signal(false);
  readonly copied = signal('');
  readonly xUseCase = X_USE_CASE;
  readonly xAuthSteps = X_AUTH_STEPS;
  // Everything typed or reached belongs to one network: switching it starts over.
  readonly step = linkedSignal({ source: this.platform, computation: () => 1 });
  readonly editing = linkedSignal({ source: this.platform, computation: () => false });
  readonly clientId = linkedSignal({ source: this.platform, computation: () => '' });
  readonly clientSecret = linkedSignal({ source: this.platform, computation: () => '' });
  readonly error = linkedSignal({ source: this.platform, computation: () => '' });

  private readonly app = computed(() => (this.platform() === 'x' ? 'x' : 'instagram'));
  readonly callbackUrl = computed(() => this.setup()?.callbackUrls[this.platform()] ?? '');
  readonly ready = computed(() => Boolean(this.setup()?.platforms[this.app()].ready));
  readonly current = computed(() => (this.ready() && !this.editing() ? 4 : this.step()));
  readonly consoleUrl = computed(() => (this.platform() === 'x' ? 'https://console.x.com' : 'https://developers.facebook.com/apps'));

  constructor() {
    this.load();
  }

  platformLabel(): string {
    return { x: 'X', facebook: 'Facebook', instagram: 'Instagram' }[this.platform()];
  }

  useCaseText(): string {
    return tr(X_USE_CASE);
  }

  copy(text: string): void {
    void navigator.clipboard?.writeText(text).then(() => {
      this.copied.set(text);
      setTimeout(() => this.copied.set(''), 1500);
    });
  }

  save(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.api.saveSocialApp(this.app(), this.clientId().trim(), this.clientSecret().trim()).subscribe({
      next: () => {
        this.busy.set(false);
        this.clientSecret.set('');
        this.editing.set(false);
        this.load();
        this.configured.emit();
      },
      error: (err: HttpErrorResponse) => {
        this.busy.set(false);
        this.error.set(this.saveErrorText(String(err.error?.error?.message ?? '')));
      },
    });
  }

  connect(): void {
    this.busy.set(true);
    this.error.set('');
    this.api.startSocialConnectionSession(this.platform()).subscribe({
      next: (session) => window.location.assign(session.url),
      error: () => {
        this.busy.set(false);
        this.error.set('No se pudo abrir el inicio de sesión. Inténtalo de nuevo.');
      },
    });
  }

  private load(): void {
    this.api.getSocialSetup().subscribe({ next: (setup) => this.setup.set(setup), error: () => this.loadFailed.set(true) });
  }

  private saveErrorText(code: string): string {
    if (code === 'social_app_keys_rejected') return 'La red social no reconoce esas claves. Cópialas otra vez, enteras y sin cambiarlas de orden.';
    if (code === 'social_app_keys_incomplete') return 'Faltan datos: pega las dos claves completas.';
    if (code === 'social_app_unreachable') return 'La red social no responde y no se han podido comprobar las claves. Inténtalo en un momento.';
    return 'No se pudieron guardar las claves. Inténtalo de nuevo.';
  }
}
