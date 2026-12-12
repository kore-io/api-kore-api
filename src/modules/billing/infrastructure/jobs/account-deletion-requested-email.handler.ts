import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { EmailDeliveryFailures } from '@/shared/email/application/email-delivery-failures';
import type { EmailTag } from '@/shared/email/application/email-outbox.port';
import {
  ACCOUNT_DELETION_EXECUTION_STORE,
  type AccountDeletionExecutionStore,
} from '@/modules/billing/application/ports/account-deletion-execution.store.port';
import { ACCOUNT_DELETION_REQUESTED_EMAIL_TAG } from '@/modules/billing/infrastructure/mail/outbox-account-deletion-mailer';

/**
 * O e-mail "pedido recebido" é a resposta do prazo de 15 dias (Conta RN19): aceito pelo servidor
 * de envio, o pedido passa a respondido (`answeredAt`; 484(5) e L2); se a fila desiste depois das
 * tentativas, o pedido segue sem resposta e o Admin é avisado.
 */
@Injectable()
export class AccountDeletionRequestedEmailHandler implements OnModuleInit {
  readonly kind = ACCOUNT_DELETION_REQUESTED_EMAIL_TAG;

  constructor(
    private readonly failures: EmailDeliveryFailures,
    @Inject(ACCOUNT_DELETION_EXECUTION_STORE) private readonly store: AccountDeletionExecutionStore,
  ) {}

  onModuleInit(): void {
    this.failures.register({ handler: this });
  }

  async onDelivered({ tag }: { tag: EmailTag }): Promise<void> {
    const { requestId } = tag.data;
    if (requestId) await this.store.markAnswered({ requestId, now: new Date() });
  }

  async onGaveUp({ tag }: { tag: EmailTag }): Promise<void> {
    const { requestId } = tag.data;
    if (requestId) await this.store.openEmailFailedAlert({ requestId });
  }
}
