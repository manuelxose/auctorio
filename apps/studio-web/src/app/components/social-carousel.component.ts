import { TPipe } from '../services/studio-i18n.service';
import { Component, input, linkedSignal, signal } from '@angular/core';
import { AppIconComponent } from './ui/app-icon.component';

export type SocialSlide = { headline?: string; body?: string; imageUrl?: string };

@Component({
  selector: 'app-social-carousel',
  standalone: true,
  imports: [TPipe, AppIconComponent],
  template: `
    @if (slides()[position()]; as slide) {
      <section class="viewer" [class.viewer--backward]="direction() < 0" aria-roledescription="carrusel" [attr.aria-label]="'Vistas de la publicación' | t"
        (keydown.arrowleft)="move(-1, $event)" (keydown.arrowright)="move(1, $event)">
        <figure class="stage">
          @for (frame of [position()]; track frame) {
            <div class="stage-frame" animate.enter="stage-enter" animate.leave="stage-leave">
              @if (slide.imageUrl; as src) {
                <img class="stage-image" [src]="src" [alt]="slide.headline || 'Diapositiva ' + (frame + 1)" />
              } @else {
                <div class="stage-text">
                  <strong>{{ slide.headline || 'Diapositiva ' + (frame + 1) }}</strong>
                  <p>{{ slide.body }}</p>
                </div>
              }
            </div>
          }
        </figure>
        <div class="controls">
          <div class="controls-position" role="status" aria-atomic="true">
            <span>{{ position() + 1 }} / {{ slides().length }}</span>
            @for (frame of [position()]; track frame) {
              @if (slide.headline) { <strong animate.enter="caption-enter">{{ slide.headline }}</strong> }
            }
          </div>
          @if (slides().length > 1) {
            <div class="arrows">
              <button class="au-btn au-btn--ghost" type="button" [attr.aria-label]="'Diapositiva anterior' | t" (click)="move(-1)">
                <app-icon name="chevron-left"></app-icon>
              </button>
              <button class="au-btn au-btn--ghost" type="button" [attr.aria-label]="'Diapositiva siguiente' | t" (click)="move(1)">
                <app-icon name="chevron-right"></app-icon>
              </button>
            </div>
          }
        </div>
        @if (slides().length > 1) {
          <div class="previews" role="group" [attr.aria-label]="'Elegir diapositiva' | t">
            @for (preview of slides(); track $index) {
              <button type="button" class="preview" [attr.aria-current]="position() === $index ? 'true' : null"
                [attr.aria-label]="'Diapositiva ' + ($index + 1) + (preview.headline ? ' · ' + preview.headline : '')" (click)="select($index)">
                @if (preview.imageUrl; as src) { <img [src]="src" alt="" loading="lazy" /> }
                @else { <span>{{ $index + 1 }}</span> }
              </button>
            }
          </div>
        }
      </section>
    }
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .viewer { display: grid; gap: 12px; min-width: 0; }
    .viewer { --slide-travel: 11%; }
    .viewer--backward { --slide-travel: -11%; }
    .stage { position: relative; isolation: isolate; display: grid; place-items: center; aspect-ratio: 1; width: 100%; max-height: 560px; margin: 0; overflow: hidden; border-radius: var(--au-r-md); background: var(--au-surface-2); }
    .stage-frame { position: absolute; inset: 0; isolation: isolate; display: grid; place-items: center; }
    .stage-image { display: block; width: 100%; height: 100%; position: absolute; inset: 0; object-fit: contain; }
    .stage-text { max-height: 100%; max-width: 44ch; padding: 24px; overflow: auto; overflow-wrap: anywhere; }
    .stage-text strong { display: block; font-size: clamp(1.25rem, 3vw, 2rem); line-height: 1.2; font-weight: 500; }
    .stage-text p { margin: 8px 0 0; white-space: pre-wrap; }
    .controls, .arrows { display: flex; align-items: center; gap: 8px; }
    .controls { justify-content: space-between; }
    .controls-position { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
    .controls-position span { color: var(--au-muted); font-variant-numeric: tabular-nums; font-size: var(--au-fs-body-sm); }
    .controls-position strong { font-weight: 500; }
    .arrows { flex: none; }
    .arrows button { width: 44px; min-height: 44px; padding: 0; justify-content: center; }
    .previews { display: flex; gap: 8px; overflow-x: auto; padding: 2px; }
    .preview { flex: 0 0 56px; height: 56px; padding: 0; overflow: hidden; cursor: pointer; color: var(--au-text); background: var(--au-surface-2); border: 2px solid transparent; border-radius: 8px; }
    .preview[aria-current="true"] { border-color: var(--au-text); }
    .preview img { width: 100%; height: 100%; object-fit: cover; border-radius: 6px; }
    .preview:focus-visible { outline: 2px solid var(--au-text); outline-offset: 1px; }
    @media (prefers-reduced-motion: no-preference) {
      .stage-enter { z-index: 1; animation: slide-promote 420ms cubic-bezier(.2,.75,.25,1) both; }
      .stage-leave { pointer-events: none; animation: slide-retire 300ms ease-in both; }
      .caption-enter { animation: reveal-copy 360ms ease-out 60ms both; }
      @keyframes slide-promote {
        from { opacity: 0; transform: translateX(var(--slide-travel)) scale(.96); }
        to { opacity: 1; transform: translateX(0) scale(1); }
      }
      @keyframes slide-retire {
        to { opacity: 0; transform: translateX(calc(var(--slide-travel) * -.5)) scale(.98); }
      }
      @keyframes reveal-copy {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: translateY(0); }
      }
    }
  `],
})
export class SocialCarouselComponent {
  readonly slides = input.required<readonly SocialSlide[]>();
  readonly position = linkedSignal({ source: () => this.slides().length, computation: () => 0 });
  readonly direction = signal<-1 | 1>(1);

  select(index: number): void {
    if (index === this.position()) return;
    this.direction.set(index > this.position() ? 1 : -1);
    this.position.set(index);
  }

  move(offset: -1 | 1, event?: Event): void {
    const count = this.slides().length;
    if (count < 2) return;
    event?.preventDefault();
    this.direction.set(offset);
    this.position.set((this.position() + offset + count) % count);
  }
}
