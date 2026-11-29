import { Inject, Injectable } from '@nestjs/common';
import {
  ADMIN_PIX_KEY_READER,
  type AdminPixKeyReader,
} from '@/modules/gifts/application/ports/admin-pix-key.reader.port';
import type { PixKeyShown } from '@/modules/gifts/application/pix-key/get-pix-key.use-case';
import type { RequestedBy } from '@/modules/gifts/application/ports/pix-key-store.port';
import {
  keyInForce,
  pendingRequest,
  pixKeyHistory,
  type PixKeyRecord,
} from '@/modules/gifts/domain/pix-key-view';

export interface AdminPixKey {
  /** A chave mascarada e o Histórico: só para o Admin; nulo para o suporte. */
  key: {
    current: PixKeyShown | null;
    history: ReturnType<typeof pixKeyHistory<PixKeyRecord & RequestedBy>>;
  } | null;
  /** A troca confirmada que ainda não vale: o que o suporte também vê. */
  changeInProgressUntil: Date | null;
}

/**
 * A chave Pix no Detalhe do casamento › Geral (Chave Pix do casal RN12;
 * Backoffice - acesso RN06; decisões 255, 375, O2, e 379): o Admin vê a chave
 * mascarada e o histórico; o suporte, só a data da troca em andamento. Ninguém
 * do Backoffice escreve.
 */
@Injectable()
export class GetAdminPixKey {
  constructor(@Inject(ADMIN_PIX_KEY_READER) private readonly reader: AdminPixKeyReader) {}

  async execute({
    weddingId,
    role,
    now,
  }: {
    weddingId: string;
    role: 'admin' | 'support';
    now: Date;
  }): Promise<AdminPixKey> {
    const rows = await this.reader.rows({ weddingId });
    const pending = pendingRequest({ rows, now });
    const changeInProgressUntil =
      pending?.status === 'pending_activation' ? pending.activeFrom : null;
    if (role !== 'admin') return { key: null, changeInProgressUntil };
    const current = keyInForce({ rows, now });
    return {
      changeInProgressUntil,
      key: {
        current: current && {
          keyType: current.keyType,
          keyMasked: current.keyMasked,
          holderName: current.holderName,
          city: current.city,
          activeFrom: current.activeFrom,
        },
        history: pixKeyHistory({ rows, now }),
      },
    };
  }
}
