import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type {
  BillingMailer,
  PaymentConfirmedNotice,
  PixExpiredNotice,
  PixReturnedNotice,
  RefundCompletedNotice,
  EndDateSoonNotice,
  GraceNotice,
  SiteExpiredNotice,
  PurgeSoonNotice,
  DeletionScheduledNotice,
} from '@/modules/billing/application/ports/billing-mailer.port';
import {
  endDateSoonEmail,
  graceEmail,
  paymentConfirmedEmail,
  pixExpiredEmail,
  pixReturnedEmail,
  refundCompletedEmail,
  siteExpiredEmail,
  purgeSoonEmail,
  deletionScheduledEmail,
} from './templates/billing.email';

/** Cobrança e publicação, na Área do Casal (página 21). */
const BILLING_PATH = '/app/cobranca';
/** Exportar os convidados, na Área do Casal. */
const EXPORT_PATH = '/app/convidados/exportar';
/** Configurações › Casamento, onde fica o Cancelar a exclusão (Retenção RN05, A11). */
const WEDDING_SETTINGS_PATH = '/app/configuracoes/casamento';
/** Etiqueta do aviso de expurgo, para a desistência do worker desfazer a marca (decisão 180(8)). */
export const PURGE_SOON_EMAIL_TAG = 'retention_purge_notice';

@Injectable()
export class OutboxBillingMailer implements BillingMailer {
  private readonly appUrl: string;

  constructor(
    @Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox,
    config: AppConfigService,
  ) {
    this.appUrl = config.get({ key: 'APP_URL' });
  }

  async paymentConfirmed({ notice }: { notice: PaymentConfirmedNotice }): Promise<void> {
    const url = new URL(BILLING_PATH, this.appUrl).toString();
    await this.outbox.enqueue({
      message: paymentConfirmedEmail({ notice, url }),
      priority: 'default',
    });
  }

  async pixExpired({ notice }: { notice: PixExpiredNotice }): Promise<void> {
    const url = new URL(BILLING_PATH, this.appUrl).toString();
    await this.outbox.enqueue({ message: pixExpiredEmail({ notice, url }), priority: 'default' });
  }

  async pixReturned({ notice }: { notice: PixReturnedNotice }): Promise<void> {
    const url = new URL(BILLING_PATH, this.appUrl).toString();
    await this.outbox.enqueue({ message: pixReturnedEmail({ notice, url }), priority: 'default' });
  }

  async refundCompleted({ notice }: { notice: RefundCompletedNotice }): Promise<void> {
    const url = new URL(BILLING_PATH, this.appUrl).toString();
    await this.outbox.enqueue({
      message: refundCompletedEmail({ notice, url }),
      priority: 'default',
    });
  }

  async endDateSoon({ notice }: { notice: EndDateSoonNotice }): Promise<void> {
    await this.outbox.enqueue({
      message: endDateSoonEmail({ notice, url: this.billingUrl() }),
      priority: 'default',
    });
  }

  async graceStarted({ notice }: { notice: GraceNotice }): Promise<void> {
    await this.outbox.enqueue({
      message: graceEmail({ notice, url: this.billingUrl() }),
      priority: 'default',
    });
  }

  async siteExpired({ notice }: { notice: SiteExpiredNotice }): Promise<void> {
    await this.outbox.enqueue({
      message: siteExpiredEmail({
        notice,
        url: this.billingUrl(),
        exportUrl: new URL(EXPORT_PATH, this.appUrl).toString(),
      }),
      priority: 'default',
    });
  }

  async purgeSoon({ notice }: { notice: PurgeSoonNotice }): Promise<void> {
    await this.outbox.enqueue({
      message: purgeSoonEmail({
        notice,
        renewUrl: this.billingUrl(),
        exportUrl: new URL(EXPORT_PATH, this.appUrl).toString(),
      }),
      priority: 'default',
      tag: {
        kind: PURGE_SOON_EMAIL_TAG,
        data: { weddingId: notice.weddingId, noticeSentAt: notice.noticeSentAt.toISOString() },
      },
    });
  }

  async deletionScheduled({ notice }: { notice: DeletionScheduledNotice }): Promise<void> {
    await this.outbox.enqueue({
      message: deletionScheduledEmail({
        notice,
        url: new URL(WEDDING_SETTINGS_PATH, this.appUrl).toString(),
      }),
      priority: 'default',
    });
  }

  private billingUrl(): string {
    return new URL(BILLING_PATH, this.appUrl).toString();
  }
}
