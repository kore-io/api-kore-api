import { Inject, Injectable } from '@nestjs/common';
import { SupportContext } from '@/shared/database/support-context';
import { maskEmail } from '@/shared/kernel/text/mask-email';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import {
  keyInForce,
  pendingRequest,
  pixKeyHistory,
  type PixKeyRecord,
} from '@/modules/gifts/domain/pix-key-view';
import {
  PIX_KEY_STORE,
  type PixKeyLockCause,
  type PixKeyStore,
  type RequestedBy,
} from '@/modules/gifts/application/ports/pix-key-store.port';

export type PixKeyShown = Pick<
  PixKeyRecord,
  'keyType' | 'keyMasked' | 'holderName' | 'city' | 'activeFrom'
>;

export interface PixKeyScreen {
  /** No Ver como o casal do suporte: "Só o admin vê a chave Pix." (RN12). */
  restricted: boolean;
  current: PixKeyShown | null;
  pending:
    | (Pick<
        PixKeyRecord,
        'id' | 'kind' | 'status' | 'keyType' | 'keyMasked' | 'holderName' | 'city'
      > & {
        requestedAt: Date;
        confirmExpiresAt: Date | null;
        activeFrom: Date | null;
        /** A data espera o Cancelar da troca de um e-mail (Conta RN04). */
        cause: 'email_change' | null;
        requestedBy: {
          firstName: string | null;
          emailMasked: string | null;
          isMe: boolean;
          accountDeleted: boolean;
        };
      })
    | null;
  /** A troca confirmada que ainda não vale (decisão 381(10)). */
  changeInProgressUntil: Date | null;
  history: ReturnType<typeof pixKeyHistory<PixKeyRecord & RequestedBy>> | null;
  recentAccessChange: { availableAt: Date; cause: PixKeyLockCause } | null;
}

const EMPTY: PixKeyScreen = {
  restricted: false,
  current: null,
  pending: null,
  changeInProgressUntil: null,
  history: null,
  recentAccessChange: null,
};

const shown = (row: PixKeyShown): PixKeyShown => ({
  keyType: row.keyType,
  keyMasked: row.keyMasked,
  holderName: row.holderName,
  city: row.city,
  activeFrom: row.activeFrom,
});

/**
 * A tela Chave Pix (RN01, RN07, RN12 e RN15), sem gravar nada: as pessoas donas
 * veem a chave em vigor, a pendência, o histórico e a trava; os outros vínculos,
 * só a chave em vigor e a data da troca; no Ver como o casal, o Admin vê como o
 * casal e o suporte não vê.
 */
@Injectable()
export class GetPixKey {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly support: SupportContext,
    @Inject(PIX_KEY_STORE) private readonly store: PixKeyStore,
  ) {}

  async execute({
    userId,
    weddingId,
    now,
  }: {
    userId: string;
    weddingId: string;
    now: Date;
  }): Promise<PixKeyScreen> {
    const role = await this.authorization.require({ userId, weddingId, action: 'view' });
    if (this.support.forWedding(weddingId)) {
      if (!(await this.store.supportSessionIsAdmin())) return { ...EMPTY, restricted: true };
      return this.ownerScreen({ userId, weddingId, now });
    }
    if (role !== 'owner') {
      const view = await this.store.memberView({ weddingId, now });
      return {
        ...EMPTY,
        current: view.current && shown(view.current),
        changeInProgressUntil: view.changeActiveFrom,
      };
    }
    const screen = await this.ownerScreen({ userId, weddingId, now });
    return {
      ...screen,
      // A primeira chave só olha o e-mail de acesso (decisão 383(2)).
      recentAccessChange: await this.store.accessLock({
        weddingId,
        now,
        ownerChanges: screen.current !== null,
      }),
    };
  }

  private async ownerScreen({
    userId,
    weddingId,
    now,
  }: {
    userId: string;
    weddingId: string;
    now: Date;
  }): Promise<PixKeyScreen> {
    const rows = await this.store.rows({ weddingId });
    const current = keyInForce({ rows, now });
    const pending = pendingRequest({ rows, now });
    return {
      restricted: false,
      current: current && shown(current),
      pending: pending && {
        id: pending.id,
        kind: pending.kind,
        status: pending.status,
        keyType: pending.keyType,
        keyMasked: pending.keyMasked,
        holderName: pending.holderName,
        city: pending.city,
        requestedAt: pending.createdAt,
        confirmExpiresAt: pending.confirmExpiresAt,
        activeFrom: pending.activeFrom,
        cause: pending.activationCause === 'email_change' ? 'email_change' : null,
        requestedBy: {
          firstName: pending.requestedByName?.trim().split(/\s+/)[0] || null,
          emailMasked: pending.requestedByEmail && maskEmail(pending.requestedByEmail),
          isMe: pending.requestedByUserId === userId,
          accountDeleted: pending.requestedByAccountDeleted,
        },
      },
      changeInProgressUntil: pending?.status === 'pending_activation' ? pending.activeFrom : null,
      history: pixKeyHistory({ rows, now }),
      recentAccessChange: null,
    };
  }
}
