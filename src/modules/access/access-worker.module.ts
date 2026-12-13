import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { LogsWorkerModule } from '@/modules/logs/logs-worker.module';
import { MarkEmailIssue } from './application/account/mark-email-issue.use-case';
import { EMAIL_ISSUES } from './application/ports/email-issues.port';
import { PrismaEmailIssues } from './infrastructure/backoffice/prisma-email-issues';
import { sesFeedbackConsumerProvider } from './infrastructure/jobs/ses-feedback.provider';
import { ACCESS_CLEANUP } from './application/ports/access-cleanup.port';
import { PurgeEndedAccess } from './application/members/purge-ended-access.use-case';
import {
  ACCESS_CLEANUP_QUEUE,
  AccessCleanupProcessor,
  AccessCleanupScheduler,
} from './infrastructure/jobs/access-cleanup.job';
import { PrismaAccessCleanup } from './infrastructure/backoffice/prisma-access-cleanup';
import { EMAIL_OUTBOX } from '@/shared/email/application/email-outbox.port';
import { EmailQueuesModule } from '@/shared/email/email-queues.module';
import { BullmqEmailOutbox } from '@/shared/email/infrastructure/bullmq-email-outbox';
import { emailSenderProvider } from '@/shared/email/infrastructure/email-sender.provider';
import { OWNERLESS_WEDDINGS } from './application/ports/ownerless-weddings.port';
import { PURGE_NOTICE_MAILER } from './application/ports/purge-notice-mailer.port';
import { PurgeOwnerlessWeddings } from './application/weddings/purge-ownerless-weddings.use-case';
import { PrismaOwnerlessWeddings } from './infrastructure/backoffice/prisma-ownerless-weddings';
import {
  OWNERLESS_PURGE_QUEUE,
  OwnerlessPurgeProcessor,
  OwnerlessPurgeScheduler,
} from './infrastructure/jobs/ownerless-purge.job';
import { OutboxPurgeNoticeMailer } from './infrastructure/mail/outbox-purge-notice-mailer';
import { PurgeNoticeGiveUpHandler } from './infrastructure/jobs/purge-notice-give-up.handler';
import { AWAITING_COUPLE_WEDDINGS } from './application/ports/awaiting-couple-weddings.port';
import { RevertExpiredCoupleInvitations } from './application/weddings/revert-expired-couple-invitations.use-case';
import { PrismaAwaitingCoupleWeddings } from './infrastructure/backoffice/prisma-awaiting-couple-weddings';
import {
  COUPLE_INVITATION_EXPIRY_QUEUE,
  CoupleInvitationExpiryProcessor,
  CoupleInvitationExpiryScheduler,
} from './infrastructure/jobs/couple-invitation-expiry.job';

/** Rotinas do contexto Acesso, do lado do worker. */
@Module({
  imports: [
    BullModule.registerQueue(
      { name: ACCESS_CLEANUP_QUEUE },
      { name: OWNERLESS_PURGE_QUEUE },
      { name: COUPLE_INVITATION_EXPIRY_QUEUE },
    ),
    // O aviso de exclusão (e-mail 6) entra na fila de e-mail, como na API.
    EmailQueuesModule,
    // O log da aplicação pela conexão do backoffice (registro da execução).
    LogsWorkerModule,
  ],
  providers: [
    { provide: ACCESS_CLEANUP, useClass: PrismaAccessCleanup },
    PurgeEndedAccess,
    AccessCleanupProcessor,
    AccessCleanupScheduler,
    { provide: OWNERLESS_WEDDINGS, useClass: PrismaOwnerlessWeddings },
    emailSenderProvider,
    { provide: EMAIL_OUTBOX, useClass: BullmqEmailOutbox },
    { provide: PURGE_NOTICE_MAILER, useClass: OutboxPurgeNoticeMailer },
    PurgeOwnerlessWeddings,
    OwnerlessPurgeProcessor,
    OwnerlessPurgeScheduler,
    PurgeNoticeGiveUpHandler,
    { provide: AWAITING_COUPLE_WEDDINGS, useClass: PrismaAwaitingCoupleWeddings },
    RevertExpiredCoupleInvitations,
    CoupleInvitationExpiryProcessor,
    CoupleInvitationExpiryScheduler,
    { provide: EMAIL_ISSUES, useClass: PrismaEmailIssues },
    MarkEmailIssue,
    sesFeedbackConsumerProvider,
  ],
})
export class AccessWorkerModule {}
