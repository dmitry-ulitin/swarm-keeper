import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ExifTool } from 'exiftool-vendored';

/**
 * One exiftool pool per process (exiftool-vendored runs the bundled exiftool on the system perl
 * and keeps its processes alive between files); ended on shutdown so the process can exit.
 */
@Injectable()
export class ExifToolHost implements OnModuleDestroy {
  readonly exiftool = new ExifTool({ maxProcs: 2, taskTimeoutMillis: 60_000 });

  async onModuleDestroy(): Promise<void> {
    await this.exiftool.end();
  }
}
