import { Module } from '@nestjs/common';
import { AuthModule } from '@thallesp/nestjs-better-auth';
import { DATABASE, type Database } from '../../database/index.js';
import { authEnv } from './auth-env.js';
import { createAuth } from './create-auth.js';
import { MailModule } from '../mail/index.js';
import { MAILER, type Mailer } from './mailer.js';
import { FILES_ARE_BACK, type FilesAreBack } from './member-files.js';
import { InvitationsController } from './invitations.controller.js';
import { MeController } from './me.controller.js';
import { MembersController } from './members.controller.js';
import { MembersService } from './members.service.js';
import { SessionsController } from './sessions.controller.js';
import { SmtpMailer } from './smtp-mailer.js';

/** Auth emails over SMTP (Mailpit in development). */
@Module({
  imports: [MailModule],
  providers: [{ provide: MAILER, useClass: SmtpMailer }],
  exports: [MAILER],
})
class MailerModule {}

/**
 * Better Auth inside the API: /api/auth/* and a global guard.
 * Every route needs a session unless it is marked @AllowAnonymous().
 */
@Module({
  imports: [
    MailerModule,
    AuthModule.forRootAsync({
      imports: [MailerModule],
      inject: [DATABASE, MAILER, { token: FILES_ARE_BACK, optional: true }],
      useFactory: (db: Database, mailer: Mailer, filesAreBack?: FilesAreBack) => ({
        auth: createAuth(db, authEnv(), mailer, filesAreBack),
        // A download of 5000 selected photos sends ~195 kB of ids; the default is 100 kB.
        bodyParser: { json: { limit: '1mb' } },
      }),
    }),
  ],
  controllers: [MeController, InvitationsController, SessionsController, MembersController],
  providers: [MembersService],
  exports: [MembersService],
})
export class IdentityModule {}
