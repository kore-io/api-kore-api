import { Inject, Injectable } from '@nestjs/common';
import { AFTER_COMMIT, type AfterCommit } from '@/shared/database/after-commit.port';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  LEAVING_OWNER_PIX_KEY_DROP,
  type LeavingOwnerPixKeyDrop,
} from '@/modules/gifts/application/ports/pix-key-drop.port';
import {
  PIX_KEY_NOTICE_SIGNAL,
  type PixKeyNoticeSignal,
} from '@/modules/gifts/application/ports/pix-key-notice-outbox.port';
import { PixKeyDropNotices } from '@/modules/gifts/application/pix-key/pix-key-drop-notices.service';

/**
 * A pessoa dona que sai leva o pedido que ela fez (RN11). Chamado na transação
 * da saída, antes de o vínculo ser encerrado; quem fica recebe o e-mail.
 */
@Injectable()
export class DropLeavingOwnerPixKey {
  constructor(
    @Inject(LEAVING_OWNER_PIX_KEY_DROP) private readonly store: LeavingOwnerPixKeyDrop,
    @Inject(PIX_KEY_NOTICE_SIGNAL) private readonly signal: PixKeyNoticeSignal,
    @Inject(AFTER_COMMIT) private readonly afterCommit: AfterCommit,
    private readonly notices: PixKeyDropNotices,
  ) {}

  async execute({
    weddingId,
    userId,
    now,
  }: {
    weddingId: string;
    userId: string;
    now: Date;
  }): Promise<void> {
    const dropped = await this.store.drop({
      weddingId,
      userId,
      now,
      alertId: uuidV7({ now: now.getTime() }),
    });
    if (!dropped) return;
    const rows = await this.notices.seal({
      weddingId,
      dropped,
      reason: 'requester_removed',
      now,
    });
    for (const notice of rows) await this.store.addNotice({ notice });
    this.afterCommit.schedule(() => this.signal.send({ weddingId }));
  }
}
