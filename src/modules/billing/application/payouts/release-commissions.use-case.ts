import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  COMMISSION_NOTICES,
  type CommissionNotices,
} from '@/modules/billing/application/ports/commission-notices.port';
import {
  COMMISSION_RELEASE,
  type CommissionNotice,
  type CommissionRelease,
} from '@/modules/billing/application/ports/commission-release.port';

const logger = new Logger('ReleaseCommissions');

/**
 * Quase toda trava dura milissegundos (um webhook, um pedido de repasse): vale insistir um pouco
 * antes de deixar a comissão para o dia seguinte.
 */
const ATTEMPTS = 3;
const PAUSE_MS = 500;

/**
 * A rotina diária da liberação das comissões (Comissões do indicador RN02 e
 * RN09), com o relógio injetado: o que foi pago às 15h20 de 10/08 libera na
 * rodada das 4h de 09/09 (a data, não a hora; B6-5). Depois do commit, o push
 * e o e-mail "Na hora" (decisão 242); uma falha aqui não desfaz a liberação, e
 * o Resumo diário ainda avisa por e-mail.
 */
@Injectable()
export class ReleaseCommissions {
  constructor(
    @Inject(COMMISSION_RELEASE) private readonly store: CommissionRelease,
    @Inject(COMMISSION_NOTICES) private readonly notices: CommissionNotices,
  ) {}

  async execute({
    now,
    referrerId,
  }: {
    now: Date;
    referrerId?: string;
  }): Promise<{ released: number }> {
    let released = 0;
    let skipped: string[] = [];
    const notices: CommissionNotice[] = [];
    try {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const round = await this.store.release({
          now,
          referrerId,
          partial: attempt === ATTEMPTS,
        });
        released += round.released.length;
        notices.push(...round.notices);
        skipped = round.skipped;
        if (skipped.length === 0) break;
        if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    } finally {
      // O que já liberou é avisado numa vez só, mesmo que uma tentativa seguinte falhe.
      await this.notify({ notices });
    }
    if (skipped.length > 0)
      logger.warn(
        `Casamento ou indicador ocupado: ${skipped.length} comissões ficam para a próxima rodada ` +
          `(${skipped.slice(0, 20).join(', ')}).`,
      );
    return { released };
  }

  private async notify({ notices }: { notices: CommissionNotice[] }): Promise<void> {
    if (notices.length === 0) return;
    try {
      await this.notices.released({ items: notices });
    } catch (error) {
      logger.warn(`Avisos da comissão não enfileirados: ${(error as Error).name}`);
    }
  }
}
