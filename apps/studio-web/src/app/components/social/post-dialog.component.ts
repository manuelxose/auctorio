import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, input, output, signal, viewChild } from '@angular/core';
import { TPipe } from '../../services/studio-i18n.service';

let nextId = 0;

/**
 * A modal that opens when created. Closing it (Escape, or a button calling requestClose) asks first, inside the dialog,
 * when `dirty` holds unsaved edits: the app-wide confirm sits under a native modal, so it cannot be used here.
 */
@Component({
  selector: 'app-post-dialog',
  standalone: true,
  imports: [TPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #el class="au-dialog pd" [class.pd--wide]="wide()" [attr.aria-labelledby]="titleId" (cancel)="onCancel($event)" (close)="closed.emit()">
      <h3 [id]="titleId" class="au-dialog__title">{{ heading() | t }}</h3>
      <ng-content />
      @if (asking()) {
        <div class="au-banner au-banner--warning pd__ask" role="alert">
          <p>{{ 'Hay cambios sin guardar. Si cierras ahora se pierden.' | t }}</p>
          <div class="pd__buttons">
            <button class="au-btn au-btn--ghost au-btn--sm" type="button" (click)="asking.set(false)">{{ 'Seguir editando' | t }}</button>
            <button class="au-btn au-btn--danger au-btn--sm" type="button" (click)="requestClose(true)">{{ 'Descartar cambios' | t }}</button>
          </div>
        </div>
      }
    </dialog>
  `,
  styles: [`
    .pd { width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow-y: auto; }
    .pd--wide { width: min(720px, calc(100vw - 32px)); }
    .pd::backdrop { background: var(--au-overlay); }
    .pd__ask { margin-top: 12px; display: grid; gap: 8px; }
    .pd__ask p { margin: 0; }
    .pd__buttons { display: flex; justify-content: flex-end; gap: 8px; }
  `],
})
export class PostDialogComponent implements AfterViewInit {
  private readonly el = viewChild.required<ElementRef<HTMLDialogElement>>('el');
  readonly heading = input.required<string>();
  readonly wide = input(false);
  readonly dirty = input(false);
  readonly closed = output<void>();
  readonly asking = signal(false);
  readonly titleId = `pd-title-${nextId++}`;

  ngAfterViewInit(): void {
    this.el().nativeElement.showModal();
  }

  onCancel(event: Event): void {
    event.preventDefault();
    this.requestClose();
  }

  /** Closes, or first asks when there are unsaved edits; `force` closes anyway. */
  requestClose(force = false): void {
    if (!force && this.dirty()) {
      this.asking.set(true);
      return;
    }
    this.el().nativeElement.close();
  }
}
