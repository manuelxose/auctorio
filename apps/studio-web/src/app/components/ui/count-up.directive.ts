import { isPlatformBrowser } from '@angular/common';
import { Directive, ElementRef, OnDestroy, PLATFORM_ID, effect, inject, input } from '@angular/core';

/**
 * `<span [auCountUp]="count">` writes the number and tweens it from the previous
 * value (480ms, ease-out). Non-numbers are written as they are; reduced motion
 * and the server render write the final value at once.
 */
@Directive({ selector: '[auCountUp]', standalone: true })
export class CountUpDirective implements OnDestroy {
  readonly auCountUp = input<number | string | null | undefined>();
  private readonly el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private from = 0;
  private frame = 0;

  constructor() {
    effect(() => this.render(this.auCountUp()));
  }

  private render(value: number | string | null | undefined): void {
    if (this.browser) cancelAnimationFrame(this.frame);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.el.textContent = value == null ? '—' : String(value);
      return;
    }
    const start = this.from;
    this.from = value;
    if (!this.browser || start === value || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.el.textContent = String(value);
      return;
    }
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / 480);
      const eased = 1 - (1 - t) ** 3;
      this.el.textContent = String(Math.round(start + (value - start) * eased));
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  ngOnDestroy(): void {
    if (this.browser) cancelAnimationFrame(this.frame);
  }
}
