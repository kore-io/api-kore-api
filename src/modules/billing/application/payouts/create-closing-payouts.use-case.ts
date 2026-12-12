import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  CLOSING_PAYOUT_STORE,
  type ClosingPayoutStore,
} from '@/modules/billing/application/ports/closing-payout.store.port';

const logger = new Logger('ClosingPayouts');

export interface ClosingPayoutsTally {
  created: number;
  writtenOff: number;
  checking: number;
  noPixKey: number;
  failed: number;
}

/**
 * O repasse de encerramento (Conta RN15; 484(4), 484(10) L1 e L3), na rodada diária, com o
 * relógio injetado e depois da liberação das comissões: para cada indicador que saiu, a
 * função do banco decide com o Referrer travado. Cria o repasse `requested`, com o saldo
 * inteiro, só se o acesso encerrou, não há comissão aguardando, o saldo é positivo, há chave
 * ativa, não há outro repasse aberto e a chave não foi pedida nos 7 dias de uma troca de
 * e-mail (nem trocada nas 48 h antes do pedido). Senão, espera o Admin, com Alert e o estado
 * "encerramento em conferência". Saldo negativo é baixado, com Alert, antes. Sem
 * `PAYOUTS_ENABLED`, nada é criado: o saldo segue guardado. O Pix é do Admin, como nos outros.
 */
@Injectable()
export class CreateClosingPayouts {
  private readonly enabled: boolean;

  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(CLOSING_PAYOUT_STORE) private readonly store: ClosingPayoutStore,
    config: AppConfigService,
  ) {
    this.enabled = config.get({ key: 'PAYOUTS_ENABLED' });
  }

  async execute({
    now,
    referrerId,
  }: {
    now: Date;
    referrerId?: string;
  }): Promise<ClosingPayoutsTally> {
    const tally: ClosingPayoutsTally = {
      created: 0,
      writtenOff: 0,
      checking: 0,
      noPixKey: 0,
      failed: 0,
    };
    if (!this.enabled) return tally;
    const ids = referrerId
      ? [referrerId]
      : await this.transaction.run(() => this.store.candidateIds());
    for (const id of ids) {
      try {
        await this.transaction.run(async () => {
          const payoutId = uuidV7({ now: now.getTime() });
          const outcome = await this.store.close({
            referrerId: id,
            payoutId,
            idempotencyKey: uuidV7({ now: now.getTime() }),
            externalRef: payoutId,
            now,
          });
          switch (outcome.result) {
            case 'created':
              tally.created++;
              await this.store.log({
                action: 'payout.closing_created',
                entityType: 'payout',
                entityId: outcome.payoutId,
                data: { referrerId: id, amountCents: outcome.amountCents },
                now,
              });
              break;
            case 'written_off':
              tally.writtenOff++;
              await this.store.log({
                action: 'referrer.closing_adjustment_written_off',
                entityType: 'referrer',
                entityId: id,
                data: { amountCents: outcome.amountCents },
                now,
              });
              break;
            case 'checking':
              tally.checking++;
              break;
            case 'no_pix_key':
              tally.noPixKey++;
              break;
          }
        });
      } catch (error) {
        tally.failed++;
        logger.warn(`Encerramento de ${id} pulado: ${(error as Error).name}`);
      }
    }
    return tally;
  }
}
