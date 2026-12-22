import { Inject, Injectable } from '@nestjs/common';
import { FamilyDb } from '../../database/index.js';
import { publicUrl } from '../identity/index.js';
import { MAIL_TRANSPORT, type MailTransport } from '../mail/index.js';
import { archiveReadyEmail } from './export-email.js';
import type { BuildExportJob } from './export-limits.js';
import { ARCHIVE_KINDS } from './export-view.js';

/** Tells the requester by email that their archive is ready, unless it is gone by now. */
@Injectable()
export class AnnounceExport {
  /** Read at start-up: a worker without it must not start, rather than fail days later. */
  private readonly base = publicUrl();

  constructor(
    private readonly familyDb: FamilyDb,
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
  ) {}

  async run({ exportId, ...ctx }: BuildExportJob): Promise<void> {
    const found = await this.familyDb.run(ctx, async (trx) => {
      const row = await trx
        .selectFrom('export')
        .innerJoin('user', 'user.id', 'export.userId')
        .innerJoin('organization', 'organization.id', 'export.familyId')
        .select([
          'export.kind',
          'export.expiresAt',
          'user.email',
          'user.locale',
          'organization.name as familyName',
        ])
        .where('export.id', '=', exportId)
        .where('export.userId', '=', ctx.userId)
        .where('export.status', '=', 'ready')
        .where('export.kind', 'in', ARCHIVE_KINDS)
        .where('export.expiresAt', '>', new Date())
        .executeTakeFirst();
      if (!row) return null;
      const { n } = await trx
        .selectFrom('exportPart')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('exportId', '=', exportId)
        .executeTakeFirstOrThrow();
      return { ...row, parts: Number(n) };
    });
    if (!found) return;
    const path =
      found.kind === 'departed' ? `/private-files/${ctx.familyId}` : '/settings/downloads';
    await this.mail.send(
      archiveReadyEmail({
        to: found.email,
        locale: found.locale,
        familyName: found.familyName,
        parts: found.parts,
        expiresAt: new Date(found.expiresAt!),
        url: this.base + path,
      }),
    );
  }
}
