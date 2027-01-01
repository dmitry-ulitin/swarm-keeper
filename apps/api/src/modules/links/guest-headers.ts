import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { HeaderResponse } from '../assets/index.js';

/**
 * Of every guest answer: nothing is kept, and the address, which holds the secret, goes to no
 * other site. Set before the handler, so that errors carry them too; a picture's redirect sets
 * its own cache.
 */
@Injectable()
export class GuestHeaders implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<HeaderResponse>();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return next.handle();
  }
}
