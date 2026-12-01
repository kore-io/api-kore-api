import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  DECLARED_GIFT_READER,
  type DeclaredGiftReader,
} from '@/modules/gifts/application/ports/declared-gift-reader.port';
import { DeclarationNotFoundError } from '@/modules/gifts/domain/gifts.errors';

/**
 * Ocultar e reexibir (Presentes informados RN07), só das pessoas donas: nada se
 * apaga, e o grupo continua vendo o aviso e podendo desfazer. Repetir não muda
 * nada nem vai ao log.
 */
@Injectable()
export class HideDeclaredGift {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(DECLARED_GIFT_READER) private readonly reader: DeclaredGiftReader,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    userId,
    weddingId,
    declarationId,
    hidden,
    ip,
    now,
  }: {
    userId: string;
    weddingId: string;
    declarationId: string;
    hidden: boolean;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    await this.authorization.require({ userId, weddingId, action: 'hide_declared_gifts' });
    const current = await this.reader.hidden({ weddingId, declarationId });
    if (current === null) throw new DeclarationNotFoundError();
    if (current === hidden) return;
    const changed = await this.reader.setHidden({
      weddingId,
      declarationId,
      hiddenAt: hidden ? now : null,
      hiddenByUserId: hidden ? userId : null,
      now,
    });
    if (!changed) {
      // Outro pedido chegou antes: igual a este, nada a fazer; desfeito, 404.
      if ((await this.reader.hidden({ weddingId, declarationId })) === hidden) return;
      throw new DeclarationNotFoundError();
    }
    await this.log.record({
      entry: {
        action: hidden ? 'gift_declaration.hidden' : 'gift_declaration.unhidden',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'gift_declaration',
        entityId: declarationId,
        ...(ip ? { ip } : {}),
      },
    });
  }
}
