import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { invitationExpiresAt } from '@/modules/access/domain/invitations/access-invitation';
import { timezoneForState } from '@/modules/access/domain/weddings/wedding-signup';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import { recomputeWeddingStats } from '@/modules/guests/infrastructure/backoffice/wedding-stats-recompute';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { maskPixKey, normalizePixKey } from '@/shared/kernel/pix/pix-key';
import { localDate } from '@/shared/kernel/time/local-date';
import { INVITATION_PATH } from '@/modules/access/infrastructure/mail/outbox-invitation-mailer';
import {
  ownAccountEmail,
  SAMPLE_ACCOUNTS,
  SAMPLE_EMAIL_DOMAIN,
  SAMPLE_EVENT_STAFF,
  SAMPLE_INVITATIONS,
  SAMPLE_PLANNER,
  SAMPLE_PLANNER_TEMPLATES,
  SAMPLE_SELLER,
  SAMPLE_WEDDINGS,
  sampleLifecycle,
  type SampleWedding,
} from './sample-data';
import { upsertAccountCases } from './seed-account';
import { SAMPLE_PAYMENTS } from './sample-commerce';
import { SAMPLE_SITUATION_PAYMENTS } from './sample-situations';
import { upsertCommerce } from './seed-commerce';
import type { SeedCrypto } from './seed-crypto';
import {
  SAMPLE_GUESTS_WEDDING,
  SAMPLE_PARTIES,
  SAMPLE_TABLES,
  SAMPLE_TAGS,
  SAMPLE_TRASH,
} from './sample-guests';
import {
  SAMPLE_DECLARATION_CYCLE,
  SAMPLE_DECLARATIONS_BEFORE,
  SAMPLE_GIFTS,
  SAMPLE_GIFTS_WEDDING,
  SAMPLE_HIDDEN_DECLARATION,
  SAMPLE_LAST_DECLARATION,
  SAMPLE_NOTIFIED_DECLARATIONS,
  SAMPLE_WITHDRAWN_DECLARATION,
  SAMPLE_PIX_KEY,
  SAMPLE_TRASHED_GIFT,
} from './sample-gifts';
import { activeEmail } from '@/shared/kernel/account/active-email';

/** O seed roda em local, test e homologação; nunca em produção (decisão 181). */
export const SEED_ALLOWED_ENVS = ['local', 'test', 'homolog'] as const;
/** Tokens fixos (públicos no código) só onde nada é de verdade. */
const FIXED_TOKEN_ENVS = ['local', 'test'];

export function assertSeedAllowed({ appEnv }: { appEnv: string }): void {
  if (!(SEED_ALLOWED_ENVS as readonly string[]).includes(appEnv)) {
    throw new Error(`db:seed não roda com APP_ENV "${appEnv}" (só local, test e homolog).`);
  }
}

export interface SeededInvitation {
  key: string;
  url: string;
}

type Tx = Prisma.TransactionClient;
const tokens = new OpaqueSessionTokens();

/**
 * Grava os Dados de exemplo do Kore (decisão 181; a cobrança e o repasse, da F3), idempotente por
 * chaves naturais (e-mail, endereço, código de indicação): rodar de novo deixa
 * o mesmo estado. Uma transação só. Devolve os links dos convites e o do Cancelar a troca de e-mail; em
 * homologação os tokens são novos a cada execução (o anterior é substituído).
 */
export async function seedSampleData({
  db,
  appEnv,
  appUrl,
  termsVersion,
  confidentialityVersion,
  crypto,
  now,
}: {
  db: PrismaClient;
  appEnv: string;
  appUrl: string;
  /** Os Termos vigentes (TERMS_VERSION): a cerimonialista do seed já os aceitou. */
  termsVersion: string;
  /** O compromisso de confidencialidade vigente (EVENT_STAFF_TERMS_VERSION): a equipe já aceitou. */
  confidentialityVersion: string;
  /**
   * O cifrador e os HMACs do CPF e da chave Pix de exemplo (Repasse RN02 e RN03).
   * Nulo onde não há KMS local (fora de local e test): a cobrança, o
   * repasse e a chave Pix do casal de exemplo não são gravados.
   */
  crypto: SeedCrypto | null;
  now: Date;
}): Promise<SeededInvitation[]> {
  assertSeedAllowed({ appEnv });
  return db.$transaction(
    async (tx) => {
      const users = await upsertAccounts({ tx });
      const referrers = await upsertReferrers({ tx, users, appEnv, termsVersion, now });
      const weddings = new Map<string, string>();
      for (const wedding of SAMPLE_WEDDINGS) {
        weddings.set(
          wedding.slug,
          await upsertWedding({ tx, wedding, users, plannerReferrerId: referrers.planner, now }),
        );
      }
      const weddingId = weddings.get(SAMPLE_GUESTS_WEDDING);
      if (!weddingId)
        throw new Error(`Casamento de exemplo desconhecido: ${SAMPLE_GUESTS_WEDDING}`);
      await upsertGuests({ tx, weddingId, now });
      await upsertSeating({ tx, weddingId });
      await upsertEventStaff({ tx, users, weddings, termsVersion, confidentialityVersion, now });
      const giftsWeddingId = weddings.get(SAMPLE_GIFTS_WEDDING);
      if (!giftsWeddingId)
        throw new Error(`Casamento de exemplo desconhecido: ${SAMPLE_GIFTS_WEDDING}`);
      await upsertGifts({
        tx,
        weddingId: giftsWeddingId,
        ownerId: accountOf(users, 'ana'),
        crypto,
        now,
      });
      if (crypto) await upsertCommerce({ tx, users, weddings, crypto, now });
      else
        console.warn(
          'O seed só cifra com o KMS local: a cobrança, o repasse e a chave Pix de exemplo não foram gravados.',
        );
      const accountLinks = await upsertAccountCases({
        tx,
        adminUserId: accountOf(users, 'renata'),
        appUrl,
        fixedTokens: FIXED_TOKEN_ENVS.includes(appEnv),
        now,
      });
      const invitations = await upsertInvitations({ tx, users, weddings, appEnv, appUrl, now });
      return [...invitations, ...accountLinks];
    },
    { timeout: 60_000 },
  );
}

async function upsertUser({
  tx,
  email,
  name,
  platformRole = 'none',
}: {
  tx: Tx;
  email: string;
  name: string;
  platformRole?: 'none' | 'admin' | 'support';
}): Promise<string> {
  const user = await tx.user.upsert({
    where: { email },
    create: { email, name, platformRole },
    update: { name, platformRole, status: 'active' },
    select: { id: true },
  });
  return user.id;
}

/** As contas da nota e as contas 'own' dos noivos que já aceitaram. */
async function upsertAccounts({ tx }: { tx: Tx }): Promise<Map<string, string>> {
  const users = new Map<string, string>();
  for (const account of SAMPLE_ACCOUNTS) {
    users.set(account.key, await upsertUser({ tx, ...account }));
  }
  for (const wedding of SAMPLE_WEDDINGS) {
    for (const partner of wedding.partners) {
      if (partner.account !== 'own') continue;
      const email = ownAccountEmail({ name: partner.name, slug: wedding.slug });
      users.set(email, await upsertUser({ tx, email, name: partner.name }));
    }
  }
  return users;
}

/**
 * Os códigos de indicação do seed (juliana-prado, lucas-andrade) nas mãos de
 * OUTRA conta (decisão 181(6)): em local e test, o seed toma o código e a outra
 * conta passa ao próximo sufixo livre, com aviso na saída (no banco de teste, o
 * aceite de um convite de cerimonialista de "Juliana Prado" gera juliana-prado);
 * em homologação, recusa, como a trava do endereço: o link que a pessoa
 * compartilhou não para de funcionar sem aviso.
 */
async function reserveReferralCode({
  tx,
  referralCode,
  userId,
  appEnv,
}: {
  tx: Tx;
  referralCode: string;
  userId: string;
  appEnv: string;
}): Promise<void> {
  const holder = await tx.referrer.findUnique({
    where: { referralCode },
    select: { id: true, userId: true },
  });
  if (!holder || holder.userId === userId) return;
  if (!FIXED_TOKEN_ENVS.includes(appEnv)) {
    throw new Error(
      `O código de indicação ${referralCode} é de uma conta que não é de exemplo; o seed não o toma em ${appEnv}.`,
    );
  }
  for (let n = 2; ; n++) {
    const candidate = `${referralCode}-${n}`;
    if (await tx.referrer.findUnique({ where: { referralCode: candidate }, select: { id: true } }))
      continue;
    await tx.referrer.update({ where: { id: holder.id }, data: { referralCode: candidate } });
    console.warn(`O código ${referralCode} era de outra conta; ela passou a ${candidate}.`);
    return;
  }
}

const accountOf = (users: Map<string, string>, key: string): string => {
  const id = users.get(key);
  if (!id) throw new Error(`Conta de exemplo desconhecida: ${key}`);
  return id;
};

/** Juliana (cerimonialista, Prado Assessoria) e Lucas (vendedor). */
async function upsertReferrers({
  tx,
  users,
  appEnv,
  termsVersion,
  now,
}: {
  tx: Tx;
  users: Map<string, string>;
  appEnv: string;
  termsVersion: string;
  now: Date;
}): Promise<{ planner: string }> {
  const { defaultRatePercent } = await tx.referralSettings.findFirstOrThrow({
    select: { defaultRatePercent: true },
  });
  const julianaId = accountOf(users, SAMPLE_PLANNER.account);
  await reserveReferralCode({
    tx,
    referralCode: SAMPLE_PLANNER.referralCode,
    userId: julianaId,
    appEnv,
  });
  const planner = await tx.referrer.upsert({
    where: { userId: julianaId },
    create: {
      userId: julianaId,
      kind: 'planner',
      referralCode: SAMPLE_PLANNER.referralCode,
      ratePercent: defaultRatePercent,
    },
    update: { kind: 'planner', referralCode: SAMPLE_PLANNER.referralCode, status: 'active' },
    select: { id: true },
  });
  const plannerProfile = {
    creditName: SAMPLE_PLANNER.creditName,
    phone: SAMPLE_PLANNER.phone,
    whatsapp: SAMPLE_PLANNER.whatsapp,
    cities: [...SAMPLE_PLANNER.cities],
  };
  await tx.planner.upsert({
    where: { referrerId: planner.id },
    create: { referrerId: planner.id, ...plannerProfile },
    update: plannerProfile,
  });
  // Idempotente: o aceite só muda quando a versão vigente muda.
  await tx.user.updateMany({
    where: { id: julianaId, NOT: { termsVersion } },
    data: { termsVersion, termsAcceptedAt: now },
  });
  await tx.user.updateMany({
    where: { id: julianaId, termsVersion: null },
    data: { termsVersion, termsAcceptedAt: now },
  });
  const organization =
    (await tx.organization.findFirst({
      where: { createdByUserId: julianaId, name: SAMPLE_PLANNER.creditName },
      select: { id: true },
    })) ??
    (await tx.organization.create({
      data: { name: SAMPLE_PLANNER.creditName, createdByUserId: julianaId },
      select: { id: true },
    }));
  const member = await tx.organizationMember.findFirst({
    where: { organizationId: organization.id, userId: julianaId, removedAt: null },
  });
  if (!member) {
    await tx.organizationMember.create({
      data: { organizationId: organization.id, userId: julianaId, role: 'owner' },
    });
  }

  const lucasId = accountOf(users, SAMPLE_SELLER.account);
  await reserveReferralCode({
    tx,
    referralCode: SAMPLE_SELLER.referralCode,
    userId: lucasId,
    appEnv,
  });
  await tx.referrer.upsert({
    where: { userId: lucasId },
    create: {
      userId: lucasId,
      kind: 'seller',
      referralCode: SAMPLE_SELLER.referralCode,
      ratePercent: defaultRatePercent,
      createdByAdminUserId: accountOf(users, SAMPLE_SELLER.createdByAdmin),
    },
    update: { kind: 'seller', referralCode: SAMPLE_SELLER.referralCode, status: 'active' },
  });
  await upsertPlannerTemplates({ tx, referrerId: planner.id });
  return { planner: planner.id };
}

/** Os Modelos de Juliana Prado (Dados de exemplo), pela chave tipo e nome. */
async function upsertPlannerTemplates({ tx, referrerId }: { tx: Tx; referrerId: string }) {
  const { id: plannerId } = await tx.planner.findUniqueOrThrow({
    where: { referrerId },
    select: { id: true },
  });
  for (const { kind, sectionType, name, content, createdAt } of SAMPLE_PLANNER_TEMPLATES) {
    const data = { sectionType, content: content as unknown as Prisma.InputJsonValue };
    const existing = await tx.plannerTemplate.findFirst({
      where: { plannerId, kind, name },
      select: { id: true },
    });
    if (existing) await tx.plannerTemplate.update({ where: { id: existing.id }, data });
    else
      await tx.plannerTemplate.create({
        data: { plannerId, kind, name, ...data, createdAt: new Date(createdAt) },
      });
  }
}

/** A aparência do modelo de que o casamento partiu, como o Começar de um modelo grava (decisão 312(2)). */
function sampleAppearance({ wedding, now }: { wedding: SampleWedding; now: Date }) {
  if (!wedding.appearanceTemplate) return {};
  const template = SAMPLE_PLANNER_TEMPLATES.find(
    ({ kind, name }) => kind === 'appearance' && name === wedding.appearanceTemplate,
  );
  if (template?.kind !== 'appearance')
    throw new Error(`Modelo de aparência de exemplo não encontrado: ${wedding.appearanceTemplate}`);
  return { ...template.content, appearanceSetAt: now };
}

async function upsertWedding({
  tx,
  wedding,
  users,
  plannerReferrerId,
  now,
}: {
  tx: Tx;
  wedding: SampleWedding;
  users: Map<string, string>;
  plannerReferrerId: string;
  now: Date;
}): Promise<string> {
  const partnerUser = (index: 0 | 1): string | null => {
    const account = wedding.partners[index].account;
    if (!account) return null;
    return account === 'own'
      ? accountOf(
          users,
          ownAccountEmail({ name: wedding.partners[index].name, slug: wedding.slug }),
        )
      : accountOf(users, account);
  };
  const julianaId = accountOf(users, SAMPLE_PLANNER.account);
  const createdByUserId =
    wedding.createdBy === 'planner' ? julianaId : (partnerUser(0) ?? julianaId);
  const timezone = timezoneForState({ state: wedding.state });
  // O pagamento do exemplo é a publicação: o site nasce no dia em que foi pago. O seed
  // regrava o pagamento junto com o ciclo de vida a cada execução (decisão 442).
  const lifecycle = sampleLifecycle({
    status: wedding.status,
    eventDate: wedding.eventDate,
    today: localDate({ at: now, timezone }),
    now,
    // A publicação mais antiga paga do casamento, nos pagamentos de exemplo e nas situações.
    publishedDaysAgo: [...SAMPLE_PAYMENTS, ...SAMPLE_SITUATION_PAYMENTS]
      .filter(
        (payment) =>
          payment.weddingSlug === wedding.slug &&
          ('kind' in payment ? payment.kind === 'publication' : true),
      )
      .reduce<number | undefined>(
        (oldest, { paidDaysAgo }) => Math.max(oldest ?? 0, paidDaysAgo),
        undefined,
      ),
  });
  const asDay = (value: string | null) => (value ? new Date(`${value}T00:00:00Z`) : null);
  const fields = {
    status: wedding.status,
    eventDate: new Date(`${wedding.eventDate}T00:00:00Z`),
    city: wedding.city,
    state: wedding.state,
    timezone,
    // A data de saída do ar, a carência e o expirado (sugestão do Crivo no DoD da F3).
    publishedAt: lifecycle.publishedAt,
    endDate: asDay(lifecycle.endDate),
    paidThrough: asDay(lifecycle.paidThrough),
    graceUntil: asDay(lifecycle.graceUntil),
    expiredAt: asDay(lifecycle.expiredAt),
    purgeAt: asDay(lifecycle.purgeAt),
    createdByUserId,
    referrerId: wedding.referral ? plannerReferrerId : null,
    referralSource: wedding.referral,
    signupSource:
      wedding.createdBy === 'planner'
        ? ('planner' as const)
        : wedding.referral === 'referral_link'
          ? ('referral_link' as const)
          : ('direct' as const),
    ...sampleAppearance({ wedding, now }),
    // Atividade agora: nenhum casamento de exemplo entra no expurgo (decisão 181).
    lastActivityAt: now,
    purgeNoticeSentAt: null,
    purgedAt: null,
  };
  // Um endereço de exemplo nas mãos de um casamento de verdade (ex.: alguém que
  // se cadastrou como "ana-e-marcos" em homologação) não é sobrescrito.
  const existing = await tx.wedding.findUnique({
    where: { slug: wedding.slug },
    select: { createdBy: { select: { email: true } } },
  });
  if (existing && !existing.createdBy?.email?.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`)) {
    throw new Error(
      `O endereço ${wedding.slug} é de um casamento que não é de exemplo; o seed não o sobrescreve.`,
    );
  }
  const { id: weddingId } = await tx.wedding.upsert({
    where: { slug: wedding.slug },
    create: { slug: wedding.slug, ...fields },
    update: fields,
    select: { id: true },
  });

  for (const index of [0, 1] as const) {
    const partner = wedding.partners[index];
    const data = { displayName: partner.name, title: partner.title, userId: partnerUser(index) };
    await tx.partner.upsert({
      where: { weddingId_slot: { weddingId, slot: index + 1 } },
      create: { weddingId, slot: index + 1, ...data },
      update: data,
    });
  }

  const members: { userId: string; role: 'owner' | 'collaborator' }[] = [
    ...[partnerUser(0), partnerUser(1)]
      .filter((userId): userId is string => userId !== null)
      .map((userId) => ({ userId, role: 'owner' as const })),
    ...(wedding.plannerCollaborates ? [{ userId: julianaId, role: 'collaborator' as const }] : []),
  ];
  for (const member of members) {
    const active = await tx.membership.findFirst({
      where: { weddingId, userId: member.userId, removedAt: null },
    });
    if (!active) await tx.membership.create({ data: { weddingId, ...member } });
  }
  return weddingId;
}

/**
 * Convites de acesso pendentes para o E2E do app (decisão 181). Em local e
 * test, token fixo: se o pendente já tem esse token, fica; em homologação, um
 * token novo a cada execução, que substitui o pendente anterior.
 */
async function upsertInvitations({
  tx,
  users,
  weddings,
  appEnv,
  appUrl,
  now,
}: {
  tx: Tx;
  users: Map<string, string>;
  weddings: Map<string, string>;
  appEnv: string;
  appUrl: string;
  now: Date;
}): Promise<SeededInvitation[]> {
  const fixed = FIXED_TOKEN_ENVS.includes(appEnv);
  const seeded: SeededInvitation[] = [];
  for (const invitation of SAMPLE_INVITATIONS) {
    const weddingId = weddings.get(invitation.weddingSlug);
    if (!weddingId) throw new Error(`Casamento de exemplo desconhecido: ${invitation.weddingSlug}`);
    const token = fixed ? invitation.fixedToken : tokens.generate().token;
    const tokenHash = tokens.hash({ token });
    const pending = await tx.accessInvitation.findFirst({
      where: {
        weddingId,
        email: invitation.email,
        ...(invitation.email === null && { kind: 'couple' }),
        acceptedAt: null,
        declinedAt: null,
        revokedAt: null,
        supersededAt: null,
      },
      select: { id: true, tokenHash: true },
    });
    if (pending?.tokenHash !== tokenHash) {
      if (pending) {
        await tx.accessInvitation.update({
          where: { id: pending.id },
          data: { supersededAt: now },
        });
      }
      // Um convite antigo com o mesmo token fixo (aceito ou recusado) sai do caminho.
      await tx.accessInvitation.deleteMany({ where: { tokenHash } });
      await tx.accessInvitation.create({
        data: {
          weddingId,
          kind: invitation.kind,
          email: invitation.email,
          role: invitation.kind === 'planner' ? 'collaborator' : 'owner',
          tokenHash,
          invitedByUserId:
            invitation.kind === 'planner'
              ? accountOf(users, 'bianca')
              : accountOf(users, SAMPLE_PLANNER.account),
          expiresAt: invitationExpiresAt({ now }),
        },
      });
    } else {
      // O mesmo convite: renova a validade, para o E2E não pegar um vencido.
      await tx.accessInvitation.update({
        where: { id: pending.id },
        data: { expiresAt: invitationExpiresAt({ now }) },
      });
    }
    seeded.push({
      key: invitation.key,
      url: new URL(`${INVITATION_PATH}/${token}`, appUrl).toString(),
    });
  }
  return seeded;
}

/**
 * Tags, grupos e convidados de Ana e Marcos (Fase 1), idempotente pelo nome:
 * um grupo ou uma tag que já existe fica como está. Os números do casamento
 * são recalculados do Guest no fim (Grupos RN16).
 */
async function upsertGuests({
  tx,
  weddingId,
  now,
}: {
  tx: Tx;
  weddingId: string;
  now: Date;
}): Promise<void> {
  const tagIds = new Map<string, string>();
  for (const name of SAMPLE_TAGS) {
    const existing = await tx.tag.findFirst({
      where: { weddingId, name: { equals: name, mode: 'insensitive' }, deletedAt: null },
      select: { id: true },
    });
    tagIds.set(
      name,
      existing?.id ?? (await tx.tag.create({ data: { weddingId, name }, select: { id: true } })).id,
    );
  }

  for (const [partyIndex, party] of SAMPLE_PARTIES.entries()) {
    const exists = await tx.party.findFirst({
      where: { weddingId, name: party.name, deletedAt: null },
      select: { id: true },
    });
    if (exists) continue;
    // Um instante por grupo e um milissegundo por pessoa: a ordem do grupo é
    // joinedPartyAt e id (RN17).
    const base = now.getTime() + partyIndex * 1000;
    const partyId = uuidV7({ now: base });
    const guests = [
      ...party.guests.map((guest, index) => ({
        id: uuidV7({ now: base + index }),
        name: guest.name,
        ageGroup: guest.ageGroup ?? null,
        phone: guest.phone ?? null,
        rsvpStatus: guest.rsvpStatus ?? 'pending',
        isPlusOne: false,
        contact: guest.contact ?? false,
      })),
      ...Array.from({ length: party.plusOneSlots ?? 0 }, (_, index) => ({
        id: uuidV7({ now: base + party.guests.length + index }),
        name: null,
        ageGroup: null,
        phone: null,
        rsvpStatus: 'pending' as const,
        isPlusOne: true,
        contact: false,
      })),
    ];
    await tx.party.create({
      data: {
        id: partyId,
        weddingId,
        name: party.name,
        linkToken: randomBytes(16).toString('base64url'),
        contactGuestId: guests.find((guest) => guest.contact)?.id ?? null,
        plusOneSlots: party.plusOneSlots ?? 0,
        deliveryStatus: party.deliveryStatus,
        respondedAt: party.respondedAt ? new Date(party.respondedAt) : null,
      },
    });
    await tx.guest.createMany({
      data: guests.map((guest) => ({
        id: guest.id,
        name: guest.name,
        ageGroup: guest.ageGroup,
        phone: guest.phone,
        rsvpStatus: guest.rsvpStatus,
        isPlusOne: guest.isPlusOne,
        weddingId,
        partyId,
        joinedPartyAt: new Date(base),
        respondedAt:
          guest.rsvpStatus !== 'pending' && party.respondedAt ? new Date(party.respondedAt) : null,
      })),
    });
    if (party.tag)
      await tx.partyTag.create({
        data: { weddingId, partyId, tagId: tagIds.get(party.tag) as string },
      });
  }
  await upsertTrash({ tx, weddingId, now });
  await recomputeWeddingStats({ db: tx, weddingId });
}

/** O mapa de mesas de exemplo, idempotente pelo nome da mesa. */
async function upsertSeating({ tx, weddingId }: { tx: Tx; weddingId: string }): Promise<void> {
  for (const { name, seats, guests } of SAMPLE_TABLES) {
    const existing = await tx.seatingTable.findFirst({
      where: { weddingId, name: { equals: name, mode: 'insensitive' }, deletedAt: null },
      select: { id: true },
    });
    const { id } =
      existing ??
      (await tx.seatingTable.create({ data: { weddingId, name, seats }, select: { id: true } }));
    await tx.guest.updateMany({
      where: { weddingId, name: { in: [...guests] }, deletedAt: null },
      data: { seatingTableId: id },
    });
  }
}

/**
 * A equipe do evento de exemplo, idempotente pela pessoa: o acesso já aceito,
 * com os dois textos. Quem foi removida no ambiente volta a ter acesso.
 */
async function upsertEventStaff({
  tx,
  users,
  weddings,
  termsVersion,
  confidentialityVersion,
  now,
}: {
  tx: Tx;
  users: Map<string, string>;
  weddings: Map<string, string>;
  termsVersion: string;
  confidentialityVersion: string;
  now: Date;
}): Promise<void> {
  const weddingId = weddings.get(SAMPLE_EVENT_STAFF.weddingSlug);
  if (!weddingId)
    throw new Error(`Casamento de exemplo desconhecido: ${SAMPLE_EVENT_STAFF.weddingSlug}`);
  const userId = accountOf(users, SAMPLE_EVENT_STAFF.account);
  const account = await tx.user.update({
    where: { id: userId },
    data: {
      termsVersion,
      termsAcceptedAt: now,
      eventStaffTermsVersion: confidentialityVersion,
      eventStaffTermsAcceptedAt: now,
    },
    select: { email: true },
  });
  const email = activeEmail(account);
  const accepted = { userId, status: 'accepted' as const, acceptedAt: now };
  const active = await tx.eventStaffAccess.findFirst({
    where: { weddingId, revokedAt: null, OR: [{ userId }, { email }] },
    select: { id: true, status: true },
  });
  if (active?.status === 'accepted') return;
  if (active) {
    await tx.eventStaffAccess.update({ where: { id: active.id }, data: accepted });
    return;
  }
  await tx.eventStaffAccess.create({
    data: {
      weddingId,
      email,
      grantedByUserId: accountOf(users, SAMPLE_EVENT_STAFF.invitedBy),
      // Já aceito: o link do convite não existe mais para ninguém.
      tokenHash: tokens.hash({ token: randomBytes(32).toString('base64url') }),
      expiresAt: invitationExpiresAt({ now }),
      ...accepted,
    },
  });
}

/**
 * A lixeira de exemplo (Lixeira RN08), idempotente pelo nome: o grupo com os
 * convidados do lote, o convidado que foi sozinho e a tag (com o vínculo
 * guardado com a Família Rocha). Fica fora dos números do casamento.
 */
async function upsertTrash({
  tx,
  weddingId,
  now,
}: {
  tx: Tx;
  weddingId: string;
  now: Date;
}): Promise<void> {
  const ago = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const { party, guest, tag } = SAMPLE_TRASH;

  if (
    !(await tx.party.findFirst({ where: { weddingId, name: party.name }, select: { id: true } }))
  ) {
    const deletedAt = ago(party.daysAgo);
    const partyId = uuidV7({ now: deletedAt.getTime() });
    const trashBatchId = uuidV7({ now: deletedAt.getTime() });
    await tx.party.create({
      data: {
        id: partyId,
        weddingId,
        name: party.name,
        linkToken: randomBytes(16).toString('base64url'),
        deletedAt,
      },
    });
    await tx.guest.createMany({
      data: party.guests.map((name, index) => ({
        id: uuidV7({ now: deletedAt.getTime() + index + 1 }),
        weddingId,
        partyId,
        name,
        ageGroup: 'adult' as const,
        joinedPartyAt: deletedAt,
        deletedAt,
        trashBatchId,
      })),
    });
  }

  const rocha = await tx.party.findFirst({
    where: { weddingId, name: guest.party, deletedAt: null },
    select: { id: true },
  });
  if (rocha && !(await tx.guest.findFirst({ where: { partyId: rocha.id, name: guest.name } })))
    await tx.guest.create({
      data: {
        weddingId,
        partyId: rocha.id,
        name: guest.name,
        ageGroup: 'adult',
        deletedAt: ago(guest.daysAgo),
      },
    });

  if (!(await tx.tag.findFirst({ where: { weddingId, name: tag.name }, select: { id: true } }))) {
    const vizinhos = await tx.tag.create({
      data: { weddingId, name: tag.name, deletedAt: ago(tag.daysAgo) },
      select: { id: true },
    });
    if (rocha)
      await tx.partyTag.create({ data: { weddingId, partyId: rocha.id, tagId: vizinhos.id } });
  }
}

/** Um UUID que só depende do texto: a chave de idempotência do informado de exemplo. */
function sampleKey(text: string): string {
  const hex = createHash('sha256').update(`kore-seed:${text}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Os presentes de Ana e Marcos (seed da F7; Dados de exemplo, Presentes),
 * idempotente: a seção Presentes ligada, a chave Pix ativa (só se o casamento
 * ainda não tem chave nenhuma), a lista e o item na lixeira (pelo título) e os
 * 23 informados (pela chave de idempotência). O informado de exemplo grava a
 * marca do primeiro presente informado, como a API.
 */
async function upsertGifts({
  tx,
  weddingId,
  ownerId,
  crypto,
  now,
}: {
  tx: Tx;
  weddingId: string;
  ownerId: string;
  crypto: SeedCrypto | null;
  now: Date;
}): Promise<void> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const DAY = 24 * 60 * 60 * 1000;

  // A seção, ligada. O casamento de exemplo não nasce com as seções da F2.
  const section = await tx.section.upsert({
    where: { weddingId_type: { weddingId, type: 'gifts' } },
    create: { weddingId, type: 'gifts', position: 8, enabled: true, title: 'Presentes' },
    update: { enabled: true },
    select: { id: true },
  });
  if (!(await tx.sectionContent.findFirst({ where: { weddingId, sectionId: section.id } })))
    await tx.sectionContent.create({
      data: { weddingId, sectionId: section.id, locale: 'pt-BR', content: {} },
    });

  if (crypto && !(await tx.pixKey.findFirst({ where: { weddingId }, select: { id: true } }))) {
    const key = normalizePixKey({ type: SAMPLE_PIX_KEY.type, value: SAMPLE_PIX_KEY.value });
    if (!key) throw new Error('A chave Pix de exemplo não é válida.');
    const since = ago(SAMPLE_PIX_KEY.activeDaysAgo * DAY);
    await tx.pixKey.create({
      data: {
        weddingId,
        keyType: SAMPLE_PIX_KEY.type,
        kind: 'first',
        keyEncrypted: await crypto.cipher.encrypt({
          plaintext: key,
          context: { table: 'pix_keys', column: 'key_encrypted', weddingId },
        }),
        keyHash: crypto.pixKeyHasher.digest({ type: SAMPLE_PIX_KEY.type, key }),
        keyMasked: maskPixKey({ type: SAMPLE_PIX_KEY.type, value: key }),
        holderName: SAMPLE_PIX_KEY.holderName,
        city: SAMPLE_PIX_KEY.city,
        status: 'active',
        requestedByUserId: ownerId,
        confirmedAt: since,
        activeFrom: since,
        createdAt: since,
      },
    });
  }

  const gifts = new Map<string, { id: string; title: string }>();
  for (const sample of SAMPLE_GIFTS) {
    const existing = await tx.gift.findFirst({
      where: { weddingId, title: sample.title },
      select: { id: true },
    });
    const data = {
      kind: sample.kind,
      title: sample.title,
      amountCents: 'amountCents' in sample ? sample.amountCents : null,
      suggestedAmountsCents:
        'suggestedAmountsCents' in sample ? [...sample.suggestedAmountsCents] : undefined,
      position: sample.position,
      closedAt: 'closed' in sample ? ago(2 * DAY) : null,
    };
    const id =
      existing?.id ??
      (await tx.gift.create({ data: { weddingId, ...data }, select: { id: true } })).id;
    gifts.set(sample.key, { id, title: sample.title });
  }

  const trashed = SAMPLE_TRASHED_GIFT;
  if (!(await tx.gift.findFirst({ where: { weddingId, title: trashed.title } })))
    await tx.gift.create({
      data: {
        weddingId,
        kind: trashed.kind,
        title: trashed.title,
        amountCents: trashed.amountCents,
        position: trashed.position,
        deletedAt: ago(trashed.daysAgo * DAY),
      },
    });

  // Quem assina: o primeiro convidado com nome do grupo, fora da lixeira.
  const parties = await tx.party.findMany({
    where: { weddingId, deletedAt: null },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });
  const signers = new Map<string, string>();
  for (const party of parties) {
    const guest = await tx.guest.findFirst({
      where: { partyId: party.id, deletedAt: null, isPlusOne: false, name: { not: null } },
      orderBy: [{ joinedPartyAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (guest) signers.set(party.id, guest.id);
  }
  const withSigner = parties.filter((party) => signers.has(party.id));
  if (withSigner.length === 0) return;

  const declarations = [
    ...Array.from({ length: SAMPLE_DECLARATIONS_BEFORE }, (_, index) => {
      const cycle = SAMPLE_DECLARATION_CYCLE[index % SAMPLE_DECLARATION_CYCLE.length];
      return {
        key: `declared-${index + 1}`,
        party: withSigner[index % withSigner.length],
        gift: gifts.get(cycle.gift),
        amountCents: cycle.amountCents,
        message: null as string | null,
        // Dias diferentes, o mais antigo há 22 dias.
        createdAt: ago((SAMPLE_DECLARATIONS_BEFORE - index) * DAY),
      };
    }),
    {
      key: 'declared-last',
      party: withSigner.find((party) => party.name === SAMPLE_LAST_DECLARATION.party),
      gift: gifts.get(SAMPLE_LAST_DECLARATION.gift),
      amountCents: SAMPLE_LAST_DECLARATION.amountCents,
      message: SAMPLE_LAST_DECLARATION.message as string | null,
      createdAt: ago(SAMPLE_LAST_DECLARATION.hoursAgo * 60 * 60 * 1000),
    },
    {
      key: 'declared-hidden',
      party: withSigner[0],
      gift: gifts.get(SAMPLE_HIDDEN_DECLARATION.gift),
      amountCents: SAMPLE_HIDDEN_DECLARATION.amountCents,
      message: null,
      createdAt: ago(SAMPLE_HIDDEN_DECLARATION.daysAgo * DAY),
      hiddenAt: ago((SAMPLE_HIDDEN_DECLARATION.daysAgo - 1) * DAY),
    },
    {
      key: 'declared-withdrawn',
      party: withSigner[1 % withSigner.length],
      gift: gifts.get(SAMPLE_WITHDRAWN_DECLARATION.gift),
      amountCents: SAMPLE_WITHDRAWN_DECLARATION.amountCents,
      message: null,
      createdAt: ago(SAMPLE_WITHDRAWN_DECLARATION.daysAgo * DAY),
      withdrawnAt: ago((SAMPLE_WITHDRAWN_DECLARATION.daysAgo - 1) * DAY),
    },
  ];
  for (const item of declarations) {
    if (!item.party || !item.gift) continue;
    const idempotencyKey = sampleKey(`${weddingId}:${item.key}`);
    if (await tx.declaredGift.findFirst({ where: { weddingId, idempotencyKey } })) continue;
    await tx.declaredGift.create({
      data: {
        id: uuidV7({ now: item.createdAt.getTime() }),
        createdAt: item.createdAt,
        weddingId,
        giftId: item.gift.id,
        giftTitle: item.gift.title,
        partyId: item.party.id,
        signedByGuestId: signers.get(item.party.id) ?? null,
        amountCents: item.amountCents,
        message: item.message,
        hiddenAt: 'hiddenAt' in item ? item.hiddenAt : null,
        withdrawnAt: 'withdrawnAt' in item ? item.withdrawnAt : null,
        idempotencyKey,
        requestHash: 'seed',
      },
    });
  }
  const first = declarations
    .map((item) => item.createdAt)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (first)
    await tx.weddingStats.updateMany({
      where: { weddingId, firstGiftDeclaredAt: null },
      data: { firstGiftDeclaredAt: first },
    });
  await upsertGiftNotification({ tx, weddingId });
}

/**
 * O aviso dos presentes na central de cada pessoa dona, como o `notify_gift` o
 * grava (Presentes informados RN10). O cursor do e-mail já passa por eles, para
 * o worker não mandar e-mail de dado de exemplo.
 */
async function upsertGiftNotification({
  tx,
  weddingId,
}: {
  tx: Prisma.TransactionClient;
  weddingId: string;
}): Promise<void> {
  const newest = await tx.declaredGift.findMany({
    where: { weddingId, requestHash: 'seed', withdrawnAt: null, hiddenAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: SAMPLE_NOTIFIED_DECLARATIONS,
    select: {
      id: true,
      partyId: true,
      amountCents: true,
      giftTitle: true,
      createdAt: true,
    },
  });
  if (newest.length === 0) return;
  const names = new Map(
    (await tx.party.findMany({ where: { weddingId }, select: { id: true, name: true } })).map(
      (party) => [party.id, party.name],
    ),
  );
  const oldestFirst = [...newest].reverse();
  const since = oldestFirst[0].createdAt;
  const until = newest[0].createdAt;
  const owners = await tx.membership.findMany({
    where: { weddingId, role: 'owner', removedAt: null },
    select: { userId: true },
  });
  for (const { userId } of owners) {
    const where = { userId, weddingId, type: 'gift' as const };
    if (await tx.notification.findFirst({ where, select: { id: true } })) continue;
    await tx.notification.create({
      data: {
        ...where,
        groupKey: `gift:${weddingId}`,
        count: oldestFirst.length,
        payload: oldestFirst.map((item) => ({
          declaredGiftId: item.id,
          partyId: item.partyId,
          name: (item.partyId && names.get(item.partyId)) || null,
          amountCents: item.amountCents,
          giftTitle: item.giftTitle,
          at: item.createdAt.toISOString(),
        })),
        createdAt: since,
        updatedAt: until,
      },
    });
    await tx.notificationEmailState.upsert({
      where: { userId_weddingId: { userId, weddingId } },
      create: { userId, weddingId, giftEmailedThrough: until },
      update: { giftEmailedThrough: until },
    });
  }
}
