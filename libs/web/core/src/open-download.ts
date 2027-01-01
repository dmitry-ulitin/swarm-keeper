import { DOCUMENT, InjectionToken, inject } from '@angular/core';

/** Starts a file download; the page stays (the answer is an attachment). */
export const OPEN_DOWNLOAD = new InjectionToken<(url: string) => void>('OPEN_DOWNLOAD', {
  providedIn: 'root',
  factory: () => {
    const location = inject(DOCUMENT).defaultView?.location;
    return (url: string) => location?.assign(url);
  },
});
