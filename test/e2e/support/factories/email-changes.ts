import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';

const DAY_MS = 86_400_000;

/**
 * Uma troca do próprio e-mail feita há 3 dias (ou `daysAgo`), com o Cancelar valendo (ou como o
 * teste pedir). Pela conexão dona: nenhum papel da aplicação grava a tabela.
 */
export async function seedEmailChange({
  owner,
  userId,
  expiresIn = 4 * DAY_MS,
  canceledAt = null,
  daysAgo = 3,
}: {
  owner: Client;
  userId: string;
  expiresIn?: number;
  canceledAt?: Date | null;
  daysAgo?: number;
}): Promise<{ oldEmail: string; changedAt: Date }> {
  const oldEmail = `antigo.${randomUUID()}@kore.local`;
  const changedAt = new Date(Date.now() - daysAgo * DAY_MS);
  await owner.query(
    `INSERT INTO email_changes (id, user_id, old_email, new_email, cancel_token_hash,
       changed_at, cancel_expires_at, canceled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      uuidV7(),
      userId,
      oldEmail,
      `novo.${randomUUID()}@kore.local`,
      randomUUID(),
      changedAt,
      new Date(Date.now() + expiresIn),
      canceledAt,
    ],
  );
  return { oldEmail, changedAt };
}
