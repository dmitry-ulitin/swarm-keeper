import { inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { AuthService, UploadHub, filesFromDrop, isArchive } from '@swarm-keeper/web-core';

/**
 * Files dropped on a photos page, or picked there, go to the upload queue, and a message says so.
 * Create it in an injection context.
 *
 * Keys passed to the snack-bar, listed for transloco-keys-manager:
 * t(gallery.dropped, gallery.archives, gallery.show)
 */
export class PhotosDrop {
  private readonly auth = inject(AuthService);
  private readonly hub = inject(UploadHub);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly transloco = inject(TranslocoService);

  over(event: DragEvent): void {
    if (this.canUpload()) event.preventDefault();
  }

  async drop(event: DragEvent): Promise<void> {
    if (!this.canUpload() || !event.dataTransfer) return;
    event.preventDefault();
    await this.take(await filesFromDrop(event.dataTransfer));
  }

  async take(files: File[]): Promise<void> {
    if (files.length === 0) return;
    const taken = await this.hub.enqueue(files);
    // Such an archive is not unpacked: say so, or it looks as if it were uploading.
    const archives = files.filter((file) => isArchive(file));
    // Nothing else could go: the upload indicator says why, and nothing is uploading.
    if (archives.length === 0 && taken === 0) return;
    const message =
      archives.length > 0
        ? this.text('gallery.archives', { count: archives.length, name: archives[0]!.name })
        : this.text('gallery.dropped', { count: taken });
    this.snackBar
      .open(message, this.text('gallery.show'), { duration: 6000 })
      .onAction()
      .subscribe(() => void this.router.navigateByUrl('/upload'));
  }

  private canUpload(): boolean {
    return this.auth.permissions().includes('asset:create');
  }

  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
