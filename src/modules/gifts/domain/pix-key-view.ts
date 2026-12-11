import type { PixKeyType } from '@/shared/kernel/pix/pix-key';

export type PixKeyKind = 'first' | 'change' | 'holder';
export type PixKeyStatus =
  'pending_confirmation' | 'pending_activation' | 'active' | 'replaced' | 'canceled';
export type PixKeyCancelReason =
  | 'user'
  | 'link'
  | 'expired'
  | 'blocked'
  | 'deletion_scheduled'
  | 'requester_removed'
  | 'access_email_changed';

/** Uma linha da chave do casamento, como o app a lê: sem a chave inteira (RN16). */
export interface PixKeyRecord {
  id: string;
  createdAt: Date;
  keyType: PixKeyType;
  kind: PixKeyKind;
  keyMasked: string;
  holderName: string;
  city: string;
  status: PixKeyStatus;
  requestedByUserId: string | null;
  confirmExpiresAt: Date | null;
  activeFrom: Date | null;
  canceledAt: Date | null;
  cancelReason: PixKeyCancelReason | null;
  /** `email_change`: só vale quando o Cancelar da troca de um e-mail vencer (Conta RN04). */
  activationCause: string | null;
}

/** A troca confirmada cuja hora já chegou: vale, mesmo antes de a rotina gravar (RN07). */
const isDue = ({ row, now }: { row: PixKeyRecord; now: Date }): boolean =>
  row.status === 'pending_activation' && row.activeFrom !== null && row.activeFrom <= now;

/** A chave em vigor é um predicado, não um status (RN07). */
export function keyInForce<T extends PixKeyRecord>({
  rows,
  now,
}: {
  rows: readonly T[];
  now: Date;
}): T | null {
  return (
    rows.find((row) => isDue({ row, now })) ?? rows.find((row) => row.status === 'active') ?? null
  );
}

/** O pedido em andamento: o que espera o link (dentro do prazo) ou a troca em carência. */
export function pendingRequest<T extends PixKeyRecord>({
  rows,
  now,
}: {
  rows: readonly T[];
  now: Date;
}): T | null {
  return (
    rows.find((row) =>
      row.status === 'pending_confirmation'
        ? row.confirmExpiresAt !== null && row.confirmExpiresAt > now
        : row.status === 'pending_activation' && !isDue({ row, now }),
    ) ?? null
  );
}

/**
 * O Histórico de trocas (RN15), do mais novo ao mais antigo: sem os pedidos que
 * venceram sem confirmação; a situação de agora (a troca na hora já vale) e a
 * chave que estava em vigor quando cada pedido foi feito.
 */
export function pixKeyHistory<T extends PixKeyRecord>({
  rows,
  now,
}: {
  rows: readonly T[];
  now: Date;
}): (T & { effectiveStatus: PixKeyStatus; previousKeyMasked: string | null })[] {
  const due = rows.find((row) => isDue({ row, now }));
  const effective = (row: T): PixKeyStatus => {
    if (row === due) return 'active';
    return due && row.status === 'active' ? 'replaced' : row.status;
  };
  // Só as que chegaram a valer: a cancelada depois de confirmada nunca valeu.
  const tookEffect = rows.filter(
    (row) => row.status === 'active' || row.status === 'replaced' || row === due,
  );
  const previousOf = (row: T): string | null =>
    tookEffect
      .filter((other) => other.id !== row.id && other.activeFrom! <= row.createdAt)
      .sort((a, b) => b.activeFrom!.getTime() - a.activeFrom!.getTime())[0]?.keyMasked ?? null;
  return rows
    .filter(
      (row) =>
        row.cancelReason !== 'expired' &&
        !(row.status === 'pending_confirmation' && row.confirmExpiresAt! <= now),
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
    .map((row) => ({
      ...row,
      effectiveStatus: effective(row),
      previousKeyMasked: previousOf(row),
    }));
}
