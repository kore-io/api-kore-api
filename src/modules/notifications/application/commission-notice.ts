import type { CommissionEmailContent } from './ports/commission-email-store.port';
import type { CommissionNoticeKind } from './ports/push-store.port';

interface CommissionPayload {
  kind?: string;
  total?: number;
  partnerNames?: [string, string];
}

const entryOf = (payload: unknown): CommissionPayload =>
  Array.isArray(payload) ? ((payload as CommissionPayload[])[0] ?? {}) : {};

/** O aviso gravado na notificação; a de antes da divisão não tem `total`, e é de uma parte só. */
export function commissionNoticeOf({ payload }: { payload: unknown }): CommissionNoticeKind {
  const entry = entryOf(payload);
  return entry.kind === 'payout_minimum'
    ? { kind: 'payout_minimum' }
    : { kind: 'released', total: entry.total ?? 1 };
}

/** "Ana e Marcos", como no push. */
export function commissionCoupleOf({ payload }: { payload: unknown }): string {
  return (entryOf(payload).partnerNames ?? []).filter((name) => name.length > 0).join(' e ');
}

/** Um e-mail só para tudo o que falta avisar (decisões 242 e 526(4)). */
export function commissionEmailContent({
  payloads,
}: {
  payloads: readonly unknown[];
}): CommissionEmailContent {
  const notices = payloads.map((payload) => ({
    payload,
    notice: commissionNoticeOf({ payload }),
  }));
  if (notices.some(({ notice }) => notice.kind === 'payout_minimum'))
    return { kind: 'payout_minimum' };
  const inParts = notices.flatMap(({ payload, notice }) =>
    notice.kind === 'released' && notice.total > 1 ? [{ payload, total: notice.total }] : [],
  );
  if (inParts.length === 0) return { kind: 'single_parts' };
  return notices.length === 1
    ? {
        kind: 'part',
        total: inParts[0].total,
        couple: commissionCoupleOf({ payload: inParts[0].payload }),
      }
    : { kind: 'several_with_parts' };
}
