import { ChangeDetectionStrategy, Component, Injectable, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_SNACK_BAR_DATA,
  MatSnackBar,
  MatSnackBarAction,
  MatSnackBarActions,
  MatSnackBarLabel,
  MatSnackBarRef,
} from '@angular/material/snack-bar';
import { type Observable, filter, map } from 'rxjs';

interface ActionSnackData {
  message: string;
  actions: readonly string[];
}

/** A snack-bar with several actions; Material's own takes one. */
@Component({
  selector: 'sk-action-snack',
  imports: [MatButtonModule, MatSnackBarAction, MatSnackBarActions, MatSnackBarLabel],
  template: `
    <div matSnackBarLabel data-test="snack-message">{{ data.message }}</div>
    <div matSnackBarActions>
      @for (action of data.actions; track $index) {
        <button
          matButton
          matSnackBarAction
          type="button"
          data-test="snack-action"
          (click)="pick($index)"
        >
          {{ action }}
        </button>
      }
    </div>
  `,
  // As Material's own snack-bar: the message, then the actions on the same line.
  styles: `
    :host {
      display: flex;
      align-items: center;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActionSnack {
  protected readonly data = inject<ActionSnackData>(MAT_SNACK_BAR_DATA);
  private readonly ref = inject<MatSnackBarRef<ActionSnack>>(MatSnackBarRef);
  /** The index of the action taken, or -1. */
  chosen = -1;

  protected pick(index: number): void {
    this.chosen = index;
    this.ref.dismissWithAction();
  }
}

@Injectable({ providedIn: 'root' })
export class ActionSnackBar {
  private readonly snackBar = inject(MatSnackBar);

  /**
   * Shows `message` with a button per action (already translated); emits the index of the one
   * taken, once, or nothing when the snack-bar goes away on its own.
   */
  open(
    message: string,
    actions: readonly string[],
    config: { duration: number },
  ): Observable<number> {
    const ref = this.snackBar.openFromComponent(ActionSnack, {
      ...config,
      data: { message, actions } satisfies ActionSnackData,
    });
    return ref.afterDismissed().pipe(
      filter((dismissed) => dismissed.dismissedByAction),
      map(() => ref.instance.chosen),
      filter((index) => index >= 0),
    );
  }
}
