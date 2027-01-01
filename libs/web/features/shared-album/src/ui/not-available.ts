import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslocoPipe } from '@jsverse/transloco';

/** In place of an album whose link never was, is closed or was replaced: one text for them all. */
@Component({
  selector: 'sk-not-available',
  imports: [MatIconModule, TranslocoPipe],
  templateUrl: './not-available.html',
  styleUrl: './not-available.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotAvailable {}
