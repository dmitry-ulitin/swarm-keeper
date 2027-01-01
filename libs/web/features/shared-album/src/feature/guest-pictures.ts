import { Injectable, signal } from '@angular/core';
import type { PictureSource } from '@swarm-keeper/web-ui';
import { linkUrl } from '../data-access';

/** Pictures by the link alone: a friend has no session for the archive's own addresses. */
@Injectable()
export class GuestPictures implements PictureSource {
  /** Of the link that is open; the page sets it before it shows anything. */
  readonly secret = signal('');

  picture(
    id: string,
    what: 'thumb' | 'preview' | 'file',
    version: number,
    size?: 256 | 512,
  ): string {
    const query = [...(size ? [`size=${size}`] : []), ...(version ? [`v=${version}`] : [])];
    return `${this.item(id)}/${what}${query.length > 0 ? `?${query.join('&')}` : ''}`;
  }

  video(id: string): string {
    return `${this.item(id)}/video`;
  }

  private item(id: string): string {
    return `${linkUrl(this.secret())}/items/${id}`;
  }
}
