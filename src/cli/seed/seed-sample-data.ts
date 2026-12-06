import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { invitationExpiresAt } from '@/modules/access/domain/invitations/access-invitation';
import { timezoneForState } from '@/modules/access/domain/weddings/wedding-signup';
import { OpaqueSessionTokens } from '@/modules/access/infrastructure/providers/opaque-session-tokens';
import { recomputeWeddingStats } from '@/modules/guests/infrastructure/backoffice/wedding-stats-recompute';
import { uuidV7 } from '@/shared/kernel/ids/uuid-v7';
import { localDate } from '@/shared/kernel/time/local-date';
import { INVITATION_PATH } from '@/modules/access/infrastructure/mail/outbox-invitation-mailer';
import {
  ownAccountEmail,
  SAMPLE_ACCOUNTS,
  SAMPLE_EMAIL_DOMAIN,
  SAMPLE_INVITATIONS,
  SAMPLE_PLANNER,
  SAMPLE_PLANNER_TEMPLATES,
  SAMPLE_SELLER,
  SAMPLE_WEDDINGS,
  sampleLifecycle,
  type SampleWedding,
} from './sample-data';
import { SAMPLE_PAYMENTS } from './sample-commerce';
import { upsertCommerce } from './seed-commerce';
import type { SeedCrypto } from './seed-crypto';
import { SAMPLE_GUESTS_WEDDING, SAMPLE_PARTIES, SAMPLE_TAGS, SAMPLE_TRASH } from './sample-guests';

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
 * o mesmo estado. Uma transação só. Devolve os links dos convites; em
 * homologação os tokens são novos a cada execução (o anterior é substituído).
 */
export async function seedSampleData({
  db,
  appEnv,
  appUrl,
  termsVersion,
  crypto,
  now,
}: {
  db: PrismaClient;
  appEnv: string;
  appUrl: string;
  /** Os Termos vigentes (TERMS_VERSION): a cerimonialista do seed já os aceitou. */
  termsVersion: string;
  /**
   * O cifrador e os HMACs do CPF e da chave Pix de exemplo (Repasse RN02 e RN03).
   * Nulo onde não há KMS (fora de local e test, por enquanto): a cobrança e o
   * repasse de exemplo não são gravados.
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
      if (crypto) await upsertCommerce({ tx, users, weddings, crypto, now });
      else
        console.warn(
          'Sem KMS neste ambiente: a cobrança e o repasse de exemplo não foram gravados.',
        );
      return upsertInvitations({ tx, users, weddings, appEnv, appUrl, now });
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
  platformRole?: 'none' | 'admin';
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
  // O pagamento do exemplo é a publicação: o site nasce no dia em que foi pago. Com o
  // pagamento já gravado, o ciclo de vida segue o dia em que o seed o gravou, e as
  // datas do casamento e do pagamento não se afastam a cada execução.
  const samplePayment = SAMPLE_PAYMENTS.find(({ weddingSlug }) => weddingSlug === wedding.slug);
  const recorded = samplePayment
    ? await tx.payment.findFirst({
        where: {
          idempotencyKey: samplePayment.idempotencyKey,
          wedding: { slug: wedding.slug },
        },
        select: { paidAt: true },
      })
    : null;
  const lifecycleNow =
    samplePayment && recorded?.paidAt
      ? new Date(recorded.paidAt.getTime() + samplePayment.paidDaysAgo * 86_400_000)
      : now;
  const lifecycle = sampleLifecycle({
    status: wedding.status,
    eventDate: wedding.eventDate,
    today: localDate({ at: lifecycleNow, timezone }),
    now: lifecycleNow,
    publishedDaysAgo: samplePayment?.paidDaysAgo,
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
  if (existing && !existing.createdBy?.email.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`)) {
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
