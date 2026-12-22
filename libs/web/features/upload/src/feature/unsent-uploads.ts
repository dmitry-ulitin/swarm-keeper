import { InjectionToken, type Signal, inject } from '@angular/core';
import { UploadQueue } from '../data-access';

/** How many files a sign-out or a family switch would lose: not wholly on the server yet. */
export const UNSENT_UPLOADS = new InjectionToken<Signal<number>>('UNSENT_UPLOADS', {
  providedIn: 'root',
  factory: () => inject(UploadQueue).unsent,
});
