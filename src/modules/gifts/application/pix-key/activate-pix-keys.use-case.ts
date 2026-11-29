import { Inject, Injectable, Logger } from '@nestjs/common';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import {
  PIX_KEY_ACTIVATION_STORE,
  type PixKeyActivationStore,
} from '@/modules/gifts/application/ports/pix-key-activation.port';

const logger = new Logger('WeddingPixKeyActivation');

/**
 * A troca confirmada vale 48 h depois (Chave Pix do casal RN07): a rotina de 15
 * minutos grava a ativação das que venceram, um casamento por transação. A
 * falha de um não para os outros. As escritas das rotas também ativam, antes.
 */
@Injectable()
export class ActivateWeddingPixKeys {
  constructor(@Inject(PIX_KEY_ACTIVATION_STORE) private readonly store: PixKeyActivationStore) {}

  async execute({ now, weddingId }: { now: Date; weddingId?: string }): Promise<{
    activated: number;
  }> {
    let activated = 0;
    for (const due of await this.store.dueWeddings({ now, weddingId })) {
      try {
        const done = await this.store.activate({
          weddingId: due,
          now,
          alertId: uuidV7({ now: now.getTime() }),
        });
        if (done) activated += 1;
      } catch (error) {
        logger.warn(`Ativação de ${due} falhou (${(error as Error).name}).`);
      }
    }
    return { activated };
  }
}
