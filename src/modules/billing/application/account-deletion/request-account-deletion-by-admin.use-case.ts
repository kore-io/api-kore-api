import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { normalizeTaxId } from '@/shared/kernel/pix/tax-id';
import { AccountDeletionUserNotFoundError } from '@/modules/access/domain/account/account-deletion';
import { normalizeLast4 } from '@/modules/backoffice/domain/access-email-change';
import {
  ChecksFailedError,
  ChecksRequiredError,
} from '@/modules/backoffice/domain/backoffice.errors';
import {
  ACCOUNT_DELETION_STORE,
  type AccountDeletionStore,
} from '@/modules/billing/application/ports/account-deletion.store.port';
import { RequestAccountDeletion } from './request-account-deletion.use-case';

/**
 * O Admin abre o pedido de exclusão de quem escreveu por outro canal, ou de quem não consegue
 * entrar (Conta RN18): o mesmo caso de uso do pedido da própria pessoa, com motivo, o Alert, o
 * aviso ao e-mail da conta e os mesmos 7 dias. As conferências que existirem valem no servidor
 * (D10), como na troca do e-mail de acesso:
 *  - dona de casamento: o casamento, as duas caixas (data e cidade, nome do par) e, se houve
 *    pagamento, os 4 últimos dígitos de quem pagou;
 *  - indicadora com documento cadastrado: o CPF ou CNPJ, comparado pelo hash;
 *  - nenhuma das duas: só o motivo.
 * O usuário bloqueado também entra (RN18). A conferência errada fica no log e a recusa sai depois
 * do commit, para não desfazê-lo.
 */
@Injectable()
export class RequestAccountDeletionByAdmin {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(ACCOUNT_DELETION_STORE) private readonly store: AccountDeletionStore,
    @Inject(TAX_ID_HASHER) private readonly taxIds: TaxIdHasher,
    private readonly requestDeletion: RequestAccountDeletion,
  ) {}

  async execute({
    adminUserId,
    userId,
    reason,
    weddingId,
    checks,
    payerLast4,
    taxId,
    receivedOn,
    now,
  }: {
    adminUserId: string;
    userId: string;
    reason: string;
    weddingId: string | null;
    checks: { eventDateAndCity: boolean; partnerName: boolean } | null;
    payerLast4: string | null;
    taxId: string | null;
    /** AAAA-MM-DD em que o pedido chegou; o prazo de 15 dias sai dele (484(5)). */
    receivedOn: string | null;
    now: Date;
  }): Promise<{ requestId: string; accessEndsAt: Date }> {
    const outcome = await this.transaction.run(async () => {
      const subject = await this.store.subject({ userId });
      if (!subject || subject.status === 'deleted' || !subject.email)
        throw new AccountDeletionUserNotFoundError();

      // Staff não tem conferência: a função recusa (último Admin, ou fora do fluxo, RN17).
      if (subject.platformRole === 'none') {
        const failed = await this.check({
          subject,
          weddingId,
          checks,
          payerLast4,
          taxId,
        });
        if (failed === 'required') throw new ChecksRequiredError();
        if (failed === 'failed') {
          await this.store.logChecksFailed({ userId, adminUserId, now });
          return { failed: true as const };
        }
      }
      const opened = await this.requestDeletion.open({
        userId,
        email: subject.email,
        origin: 'admin',
        adminUserId,
        reason,
        receivedOn,
        successorUserId: null,
        now,
      });
      await this.store.openAdminRequestAlert({
        userId,
        requestId: opened.requestId,
        adminUserId,
      });
      return { failed: false as const, ...opened };
    });
    if (outcome.failed) throw new ChecksFailedError();
    return { requestId: outcome.requestId, accessEndsAt: outcome.accessEndsAt };
  }

  /** `null`: passou (ou não há o que conferir); `required`: falta; `failed`: não bate. */
  private async check({
    subject,
    weddingId,
    checks,
    payerLast4,
    taxId,
  }: {
    subject: NonNullable<Awaited<ReturnType<AccountDeletionStore['subject']>>>;
    weddingId: string | null;
    checks: { eventDateAndCity: boolean; partnerName: boolean } | null;
    payerLast4: string | null;
    taxId: string | null;
  }): Promise<'required' | 'failed' | null> {
    if (subject.ownedWeddingIds.length > 0) {
      if (!weddingId || !checks?.eventDateAndCity || !checks.partnerName) return 'required';
      // Um casamento que não é dela não prova nada.
      if (!subject.ownedWeddingIds.includes(weddingId)) return 'failed';
      const paid = await this.store.payerLast4s({ weddingId });
      if (paid.length > 0) {
        if (!payerLast4) return 'required';
        if (!paid.includes(normalizeLast4(payerLast4))) return 'failed';
      }
    }
    const referrer = subject.referrer;
    if (referrer?.taxIdType && referrer.taxIdHash) {
      if (!taxId) return 'required';
      const number = normalizeTaxId({ type: referrer.taxIdType, value: taxId });
      if (!number || this.taxIds.digest({ taxId: number }).hash !== referrer.taxIdHash)
        return 'failed';
    }
    return null;
  }
}
