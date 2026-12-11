import { Inject, Injectable } from '@nestjs/common';
import { BackofficeTransaction } from '@/shared/database/backoffice-transaction';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  SYSTEM_PIX_KEY_DROP,
  type SystemPixKeyDrop,
} from '@/modules/gifts/application/ports/pix-key-drop.port';
import {
  PIX_KEY_NOTICE_SIGNAL,
  type PixKeyNoticeSignal,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PixKeyDropNotices } from '@/modules/gifts/application/pix-key/pix-key-drop-notices.service';

/**
 * O pedido da chave que cai com o bloqueio, a exclusão agendada ou a troca do
 * e-mail de acesso (RN11). Chamado dentro da transação do backoffice que faz a
 * mudança: os dois valem juntos ou nenhum. O e-mail sai também no bloqueio
 * (Casamento bloqueado RN06).
 */
@Injectable()
export class DropPixKeyBySystem {
  constructor(
    private readonly transaction: BackofficeTransaction,
    @Inject(SYSTEM_PIX_KEY_DROP) private readonly store: SystemPixKeyDrop,
    @Inject(PIX_KEY_NOTICE_SIGNAL) private readonly signal: PixKeyNoticeSignal,
    private readonly notices: PixKeyDropNotices,
  ) {}

  async execute({
    weddingId,
    reason,
    now,
  }: {
    weddingId: string;
    reason: Parameters<SystemPixKeyDrop['drop']>[0]['reason'];
    now: Date;
  }): Promise<void> {
    const dropped = await this.store.drop({
      weddingId,
      reason,
      now,
      alertId: uuidV7({ now: now.getTime() }),
    });
    if (!dropped) return;
    for (const notice of await this.notices.seal({ weddingId, dropped, reason, now }))
      await this.store.addNotice({ notice });
    this.transaction.schedule(() => this.signal.send({ weddingId }));
  }

  /**
   * O Cancelar da troca do e-mail derruba o pedido no próprio banco; aqui saem o
   * log e os avisos, na mesma transação (Conta RN03).
   */
  async announceCanceled({
    now,
    ...key
  }: Parameters<SystemPixKeyDrop['recordCanceledByEmailChange']>[0]): Promise<void> {
    const { weddingId, kind } = key;
    const recipients = await this.store.recordCanceledByEmailChange({ ...key, now });
    for (const notice of await this.notices.sealCanceled({ weddingId, kind, ...recipients, now }))
      await this.store.addNotice({ notice });
    this.transaction.schedule(() => this.signal.send({ weddingId }));
  }
}
