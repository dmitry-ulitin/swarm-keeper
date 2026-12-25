import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthService, CanDirective } from '@swarm-keeper/web-core';
import { firstValueFrom } from 'rxjs';
import { AlbumsStore } from '../data-access';
import { AlbumCard, AlbumFormDialog, type AlbumFormData, type AlbumFormResult } from '../ui';

/** `/albums`: the albums the caller sees, newest first, and New album for those who may. */
@Component({
  selector: 'sk-albums-page',
  imports: [AlbumCard, CanDirective, MatButtonModule, MatIconModule, TranslocoPipe],
  templateUrl: './albums.page.html',
  styleUrl: './albums.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlbumsPage {
  protected readonly store = inject(AlbumsStore);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  /** Nobody else is in the family: no locks, and new albums are private. */
  protected readonly personal = inject(AuthService).personal;

  constructor() {
    void this.store.load();
  }

  protected async create(): Promise<void> {
    const answer = await firstValueFrom(
      this.dialog
        .open<AlbumFormDialog, AlbumFormData, AlbumFormResult | undefined>(AlbumFormDialog, {
          data: { mode: 'create', personal: this.personal() },
        })
        .afterClosed(),
    );
    if (!answer) return;
    const album = await this.store.create(answer);
    void this.router.navigate(['/albums', album.id]);
  }
}
