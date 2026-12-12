import type { Prisma } from '@/generated/prisma/client';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import { EMAIL_CHANGE_CANCEL_PATH } from '@/modules/access/domain/account/email-change';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { DEFAULT_TIMEZONE, localDate } from '@/shared/kernel/time/local-date';
import { SAMPLE_ACCOUNT_CASES } from './sample-account';
import { SAMPLE_EMAIL_DOMAIN } from './sample-data';

type Tx = Prisma.TransactionClient;
const DAY_MS = 86_400_000;
const tokens = new OpaqueSessionTokens();

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
/** O fim do acesso: o dia do pedido em Brasília mais 7 (Conta RN09). */
const accessEndsOn = (requestedAt: Date) =>
  localDate({ at: new Date(requestedAt.getTime() + 7 * DAY_MS), timezone: DEFAULT_TIMEZONE });

/**
 * A exclusão e a troca de e-mail de exemplo, pelas mesmas funções do banco que o app usa
 * (nenhum papel grava essas tabelas direto). O pedido não se apaga: o que já existe fica.
 * Devolve o link do Cancelar a troca, quando dá para saber o token.
 */
export async function upsertAccountCases({
  tx,
  adminUserId,
  appUrl,
  fixedTokens,
  now,
}: {
  tx: Tx;
  adminUserId: string;
  appUrl: string;
  /** Em local e test. */
  fixedTokens: boolean;
  now: Date;
}): Promise<{ key: string; url: string }[]> {
  const { scheduled, waitingHold, completed, emailChange } = SAMPLE_ACCOUNT_CASES;

  // Nos 7 dias: passado o prazo, o job conclui, e rodar o seed de novo abre outro pedido.
  const open = await tx.accountDeletionRequest.count({
    where: { userId: scheduled.id, status: 'scheduled' },
  });
  if (!open) await requestDeletion({ tx, person: scheduled, now });

  if (!(await hasRequest({ tx, userId: waitingHold.id }))) {
    await upsertPerson({ tx, ...waitingHold });
    await upsertBlockedWedding({ tx, adminUserId, now });
    const requestId = await requestDeletion({ tx, person: waitingHold, now });
    if (requestId) {
      await removeAccess({ tx, requestId, requestedDaysAgo: 10, now });
      await tx.$queryRaw`
        SELECT set_account_deletion_hold(${requestId}::uuid, 'wedding_blocked', NULL)::text`;
    }
  }

  if (!(await hasRequest({ tx, userId: completed.id }))) {
    const requestId = await requestDeletion({ tx, person: completed, now });
    if (requestId) {
      await removeAccess({ tx, requestId, requestedDaysAgo: completed.requestedDaysAgo, now });
      const at = daysAgo(now, completed.requestedDaysAgo - 7);
      await tx.$queryRaw`SELECT tombstone_account(${requestId}::uuid, ${at}::timestamptz)::text`;
    }
  }

  const token = await changeEmail({ tx, person: emailChange, fixedTokens, now });
  return token
    ? [
        {
          key: 'email-change-cancel',
          url: `${new URL(EMAIL_CHANGE_CANCEL_PATH, appUrl).toString()}#t=${token}`,
        },
      ]
    : [];
}

async function upsertPerson({
  tx,
  id,
  name,
  email,
}: {
  tx: Tx;
  id: string;
  name: string;
  email: string;
}): Promise<void> {
  await tx.user.upsert({
    where: { id },
    create: { id, name, email },
    update: { name, email, status: 'active', deletedAt: null },
  });
}

async function hasRequest({ tx, userId }: { tx: Tx; userId: string }): Promise<boolean> {
  return (await tx.accountDeletionRequest.count({ where: { userId } })) > 0;
}

/** O pedido da própria pessoa; nulo quando o banco recusa (já há um aberto). */
async function requestDeletion({
  tx,
  person,
  now,
}: {
  tx: Tx;
  person: { id: string; name: string; email: string; requestedDaysAgo: number };
  now: Date;
}): Promise<string | null> {
  await upsertPerson({ tx, ...person });
  const at = daysAgo(now, person.requestedDaysAgo);
  const id = uuidV7({ now: at.getTime() });
  const [row] = await tx.$queryRaw<{ result: string }[]>`
    SELECT result FROM request_account_deletion(${id}::uuid, ${person.id}::uuid, 'self', NULL,
      NULL, NULL, ${accessEndsOn(at)}::date, ${at}::timestamptz)`;
  if (row?.result !== 'ok') return null;
  // No app, o e-mail "pedido recebido" grava a resposta (Conta RN19); o seed não envia.
  await tx.$queryRaw`SELECT data_subject_request_answered(${id}::uuid, ${at}::timestamptz)`;
  return id;
}

/** O fim dos 7 dias, no dia em que ele caiu. */
async function removeAccess({
  tx,
  requestId,
  requestedDaysAgo,
  now,
}: {
  tx: Tx;
  requestId: string;
  requestedDaysAgo: number;
  now: Date;
}): Promise<void> {
  const at = daysAgo(now, requestedDaysAgo - 7);
  const today = localDate({ at, timezone: DEFAULT_TIMEZONE });
  await tx.$queryRaw`
    SELECT result FROM remove_account_access(${requestId}::uuid, ${at}::timestamptz,
      ${today}::date)`;
}

/** O casamento do único dono, bloqueado pelo Admin: a trava da lápide (Retenção RN06). */
async function upsertBlockedWedding({
  tx,
  adminUserId,
  now,
}: {
  tx: Tx;
  adminUserId: string;
  now: Date;
}): Promise<void> {
  const { id: ownerId, wedding } = SAMPLE_ACCOUNT_CASES.waitingHold;
  const existing = await tx.wedding.findUnique({
    where: { slug: wedding.slug },
    select: { createdBy: { select: { email: true } } },
  });
  if (existing && !existing.createdBy?.email?.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`)) {
    throw new Error(
      `O endereço ${wedding.slug} é de um casamento que não é de exemplo; o seed não o sobrescreve.`,
    );
  }
  const day = localDate({
    at: new Date(now.getTime() + wedding.eventDaysAhead * DAY_MS),
    timezone: DEFAULT_TIMEZONE,
  });
  const fields = {
    status: 'draft' as const,
    eventDate: new Date(`${day}T00:00:00Z`),
    city: wedding.city,
    state: wedding.state,
    timezone: DEFAULT_TIMEZONE,
    createdByUserId: ownerId,
    signupSource: 'direct' as const,
    blockedAt: daysAgo(now, wedding.blockedDaysAgo),
    blockedByUserId: adminUserId,
    lastActivityAt: now,
  };
  const { id: weddingId } = await tx.wedding.upsert({
    where: { slug: wedding.slug },
    create: { slug: wedding.slug, ...fields },
    update: fields,
    select: { id: true },
  });
  for (const [index, displayName] of wedding.partners.entries()) {
    const data = { displayName, userId: index === 0 ? ownerId : null };
    await tx.partner.upsert({
      where: { weddingId_slot: { weddingId, slot: index + 1 } },
      create: { weddingId, slot: index + 1, ...data },
      update: data,
    });
  }
  const member = await tx.membership.findFirst({
    where: { weddingId, userId: ownerId, removedAt: null },
  });
  if (!member) await tx.membership.create({ data: { weddingId, userId: ownerId, role: 'owner' } });
}

/** A troca do próprio e-mail; vencido o Cancelar, rodar o seed de novo troca de volta. */
async function changeEmail({
  tx,
  person,
  fixedTokens,
  now,
}: {
  tx: Tx;
  person: (typeof SAMPLE_ACCOUNT_CASES)['emailChange'];
  fixedTokens: boolean;
  now: Date;
}): Promise<string | null> {
  const changes = await tx.emailChange.findMany({
    where: { userId: person.id },
    orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
    select: { canceledAt: true, cancelExpiresAt: true, cancelTokenHash: true },
  });
  const fixedToken = (index: number) => `${person.fixedToken}-${index + 1}`;
  const standing = changes.findIndex(
    (change) => !change.canceledAt && change.cancelExpiresAt > now,
  );
  if (standing >= 0) {
    const token = fixedToken(standing);
    return fixedTokens && tokens.hash({ token }) === changes[standing]?.cancelTokenHash
      ? token
      : null;
  }

  const current = await tx.user.findUnique({ where: { id: person.id }, select: { email: true } });
  const from = current?.email ?? person.emails[0];
  const to = from === person.emails[0] ? person.emails[1] : person.emails[0];
  await upsertPerson({ tx, id: person.id, name: person.name, email: from });
  // Só depois de o Cancelar anterior vencer: até lá o endereço antigo fica reservado.
  const lastExpiry = Math.max(0, ...changes.map((change) => change.cancelExpiresAt.getTime()));
  const at = new Date(Math.max(daysAgo(now, person.changedDaysAgo).getTime(), lastExpiry + 60_000));
  if (at > now) return null;
  const requestId = uuidV7({ now: at.getTime() });
  await tx.$queryRaw`
    SELECT create_email_change_request(${requestId}::uuid, ${person.id}::uuid, ${to}::citext,
      'seed', ${new Date(at.getTime() + 600_000)}::timestamptz, ${at}::timestamptz)::text`;
  const token = fixedTokens ? fixedToken(changes.length) : tokens.generate().token;
  const [row] = await tx.$queryRaw<{ result: string }[]>`
    SELECT result FROM apply_own_email_change(${uuidV7({ now: at.getTime() })}::uuid,
      ${requestId}::uuid, ${person.id}::uuid, ${uuidV7()}::uuid, ${tokens.hash({ token })},
      ${at}::timestamptz)`;
  if (row?.result !== 'ok')
    throw new Error(`A troca de e-mail de exemplo foi recusada: ${row?.result ?? 'sem resposta'}.`);
  return token;
}
