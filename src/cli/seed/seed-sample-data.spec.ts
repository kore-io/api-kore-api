import {
  ownAccountEmail,
  SAMPLE_ACCOUNTS,
  SAMPLE_EMAIL_DOMAIN,
  SAMPLE_INVITATIONS,
  SAMPLE_PLANNER_TEMPLATES,
  SAMPLE_WEDDINGS,
  sampleLifecycle,
  slugOfCouple,
} from './sample-data';
import {
  SAMPLE_DECLARATION_CYCLE,
  SAMPLE_DECLARATIONS_BEFORE,
  SAMPLE_GIFTS,
  SAMPLE_LAST_DECLARATION,
  SAMPLE_PIX_KEY,
} from './sample-gifts';
import { validateTemplateContent } from '@/modules/planner/application/template-content.validation';
import { assertSeedAllowed } from './seed-sample-data';
import { isValidCpf } from '@/shared/kernel/pix/cpf';
import { normalizePixKey } from '@/shared/kernel/pix/pix-key';
import { SAMPLE_PAYMENTS, SAMPLE_PAYOUT_TAX_IDS, SAMPLE_PIX_KEYS } from './sample-commerce';

describe('Dados de exemplo do Kore (decisão 181)', () => {
  it.each(['local', 'test', 'homolog'])('roda com APP_ENV %s', (appEnv) => {
    expect(() => assertSeedAllowed({ appEnv })).not.toThrow();
  });

  it.each(['production', ''])('recusa APP_ENV "%s"', (appEnv) => {
    expect(() => assertSeedAllowed({ appEnv })).toThrow(/db:seed não roda/);
  });

  it('endereço e e-mail sem acento, a partir dos nomes', () => {
    expect(slugOfCouple({ a: 'Natália', b: 'Vinícius' })).toBe('natalia-e-vinicius');
    expect(ownAccountEmail({ name: 'João', slug: 'fernanda-e-joao' })).toBe(
      'joao.fernanda-e-joao@exemplo.kore.local',
    );
  });

  it('todo e-mail do seed é do domínio de exemplo, e os 12 casamentos da Juliana estão lá', () => {
    const emails = [
      ...SAMPLE_ACCOUNTS.map(({ email }) => email),
      ...SAMPLE_INVITATIONS.flatMap(({ email }) => (email ? [email] : [])),
    ];
    expect(emails.every((email) => email.endsWith('@exemplo.kore.local'))).toBe(true);
    expect(SAMPLE_WEDDINGS.filter(({ plannerCollaborates }) => plannerCollaborates)).toHaveLength(
      12,
    );
  });

  it('seed da F7 - a chave é de um endereço de exemplo, e os informados somam os 23 da nota, com os valores permitidos', () => {
    expect(SAMPLE_PIX_KEY.value.endsWith(`@${SAMPLE_EMAIL_DOMAIN}`)).toBe(true);
    expect(SAMPLE_DECLARATIONS_BEFORE + 1).toBe(23);
    const keys = new Set(SAMPLE_GIFTS.map(({ key }) => key));
    expect(SAMPLE_DECLARATION_CYCLE.every(({ gift }) => keys.has(gift))).toBe(true);
    for (const { amountCents } of [...SAMPLE_DECLARATION_CYCLE, SAMPLE_LAST_DECLARATION])
      expect(amountCents).toBeGreaterThanOrEqual(100);
    expect(SAMPLE_GIFTS.filter((gift) => 'closed' in gift).map(({ title }) => title)).toEqual([
      'Cafeteira',
    ]);
  });

  it.each(SAMPLE_PLANNER_TEMPLATES.map((template) => [template.name, template] as const))(
    'Modelos RN04 - o modelo de exemplo "%s" passa na validação do tipo, sem mudar',
    async (_, { kind, sectionType, content }) => {
      const result = await validateTemplateContent({ kind, sectionType, content });

      expect(result).toEqual({ ok: true, content });
    },
  );

  describe('as datas de vida dos casamentos de exemplo (sugestão do Crivo no DoD da F3)', () => {
    const now = new Date('2026-11-18T15:00:00Z');
    const today = '2026-11-18';

    it('publicado e pós-evento: no ar até 3 meses depois do casamento, nunca menos de 20 dias', () => {
      expect(
        sampleLifecycle({ status: 'published', eventDate: '2026-12-05', today, now }),
      ).toMatchObject({
        publishedAt: expect.any(Date),
        endDate: '2027-03-05',
        paidThrough: '2027-03-05',
        graceUntil: null,
        expiredAt: null,
      });
      expect(
        sampleLifecycle({ status: 'post_event', eventDate: '2026-07-12', today, now }),
      ).toMatchObject({
        endDate: '2026-12-08',
        paidThrough: '2026-12-08',
      });
    });

    it('carência há 3 dias e expirado há 20, como a rotina grava (graceUntil + 7; expiredAt + 1; purgeAt + 6 meses)', () => {
      expect(
        sampleLifecycle({ status: 'grace', eventDate: '2026-08-29', today, now }),
      ).toMatchObject({
        endDate: '2026-11-15',
        graceUntil: '2026-11-22',
        expiredAt: null,
      });
      expect(sampleLifecycle({ status: 'expired', eventDate: '2026-03-15', today, now })).toEqual({
        publishedAt: expect.any(Date),
        endDate: '2026-10-29',
        paidThrough: '2026-10-29',
        graceUntil: '2026-11-05',
        expiredAt: '2026-11-06',
        purgeAt: '2027-05-06',
      });
    });

    it('rascunho e aguardando o casal ficam sem datas', () => {
      for (const status of ['draft', 'awaiting_couple'] as const)
        expect(sampleLifecycle({ status, eventDate: '2027-03-20', today, now })).toEqual({
          publishedAt: null,
          endDate: null,
          paidThrough: null,
          graceUntil: null,
          expiredAt: null,
          purgeAt: null,
        });
    });
  });

  describe('cobrança e repasse de exemplo (DoD da F3, decisão 440(2))', () => {
    it('Repasse RN02 - todo CPF de exemplo tem os dígitos verificadores certos, e os dos dois indicadores são diferentes', () => {
      const taxIds = [
        ...Object.values(SAMPLE_PAYOUT_TAX_IDS).map(({ taxId }) => taxId),
        ...SAMPLE_PAYMENTS.map(({ payerTaxId }) => payerTaxId),
      ];
      expect(taxIds.every((value) => isValidCpf({ value }))).toBe(true);
      expect(SAMPLE_PAYOUT_TAX_IDS.juliana.taxId).not.toBe(SAMPLE_PAYOUT_TAX_IDS.lucas.taxId);
    });

    it('Repasse RN03 - toda chave Pix de exemplo é válida no formato do DICT, e as de e-mail são do domínio de exemplo', () => {
      for (const { keyType, key } of SAMPLE_PIX_KEYS) {
        expect(normalizePixKey({ type: keyType, value: key })).not.toBeNull();
        if (keyType === 'email') expect(key.endsWith('@exemplo.kore.local')).toBe(true);
      }
    });

    it('um pagamento por casamento e uma Idempotency-Key por pagamento', () => {
      const slugs = SAMPLE_PAYMENTS.map(({ weddingSlug }) => weddingSlug);
      const keys = SAMPLE_PAYMENTS.map(({ idempotencyKey }) => idempotencyKey);
      expect(new Set(slugs).size).toBe(slugs.length);
      expect(new Set(keys).size).toBe(keys.length);
      expect(slugs.every((slug) => SAMPLE_WEDDINGS.some((wedding) => wedding.slug === slug))).toBe(
        true,
      );
    });
  });
});
