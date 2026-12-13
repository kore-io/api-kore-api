import type { AppConfigService } from '@/shared/config/app-config.service';
import { commissionAvailableEmail } from '@/modules/notifications/infrastructure/mail/templates/notification-email';
import { commissionEmailContent } from './commission-notice';
import { CommissionEmails } from './commission-emails.use-case';
import type {
  CommissionEmailContent,
  CommissionEmailStore,
  LockedCommissionEmail,
} from './ports/commission-email-store.port';
import { commissionPushBody } from './rsvp-push.use-case';

const pending = new Date('2026-09-09T06:30:00Z');

function setup(state: Partial<LockedCommissionEmail> = {}) {
  const cursors: (Date | null)[] = [];
  const store: CommissionEmailStore = {
    dailyCandidates: jest.fn().mockResolvedValue(['u-j']),
    withLockedState: async ({ work }) => {
      cursors.push(
        await work({
          email: 'juliana@kore.local',
          firstName: 'Juliana',
          frequency: 'daily',
          newestPendingAt: pending,
          content: { kind: 'single_parts' },
          ...state,
        }),
      );
    },
  };
  const send = jest.fn().mockResolvedValue(undefined);
  const useCase = new CommissionEmails(store, { send, ping: jest.fn() }, { record: jest.fn() }, {
    get: () => 'http://localhost:5173/',
  } as unknown as AppConfigService);
  return { useCase, send, cursors };
}

describe('O e-mail de comissão disponível (Comissões do indicador RN09; decisão 242)', () => {
  it('decisão 242 - manda só no modo da preferência e avança o cursor', async () => {
    const daily = setup();
    expect(await daily.useCase.send({ userId: 'u-j', mode: 'immediate' })).toBe(false);
    expect(await daily.useCase.send({ userId: 'u-j', mode: 'daily' })).toBe(true);
    expect(daily.cursors).toEqual([null, pending]);

    const off = setup({ frequency: 'off' });
    expect(await off.useCase.send({ userId: 'u-j', mode: 'daily' })).toBe(false);
    expect(off.send).not.toHaveBeenCalled();
  });

  it('decisão 242 - sem comissão nova, nada sai', async () => {
    const { useCase, send } = setup({ newestPendingAt: null });
    expect(await useCase.send({ userId: 'u-j', mode: 'daily' })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('decisão 242 - o Resumo diário só a partir das 20h de São Paulo', async () => {
    const before = setup();
    expect(await before.useCase.sweep({ now: new Date('2026-09-09T22:59:00Z') })).toEqual({
      sent: 0,
      failed: 0,
    });
    const after = setup();
    expect(await after.useCase.sweep({ now: new Date('2026-09-09T23:00:00Z') })).toEqual({
      sent: 1,
      failed: 0,
    });
  });

  const message = (content: CommissionEmailContent) =>
    commissionAvailableEmail({
      to: 'juliana@kore.local',
      firstName: 'Juliana',
      mode: 'daily',
      content,
      commissionsUrl: 'http://app/cerimonialista/comissoes',
      settingsUrl: 'http://app/cerimonialista/configuracoes/notificacoes',
    });

  it.each<[CommissionEmailContent, string, string, string]>([
    [
      { kind: 'single_parts' },
      'Você tem comissão disponível',
      'Ela já pode entrar no seu próximo repasse.',
      'Uma comissão ficou disponível. Veja o valor no Kore.',
    ],
    [
      { kind: 'part', total: 12, couple: 'Ana e Marcos' },
      'Você tem comissão disponível',
      'As próximas partes aparecem em Comissões.',
      'Uma das 12 partes da comissão de Ana e Marcos ficou disponível. As outras aparecem em Comissões conforme são liberadas.',
    ],
    [
      { kind: 'several_with_parts' },
      'Você tem comissão disponível',
      'Veja os valores em Comissões.',
      'Você tem comissões novas disponíveis. No cartão parcelado, cada comissão é liberada em partes. Veja os valores no Kore.',
    ],
    [
      { kind: 'payout_minimum' },
      'Seu saldo chegou ao mínimo do repasse',
      'Veja o saldo e o que falta para pedir.',
      'Antes de pedir, confira em Comissões se falta cadastrar o CPF ou CNPJ e a chave Pix, ou se já há um repasse em andamento.',
    ],
  ])('RN09 e 526 - os textos da Pena, sem valor: %j', (content, subject, preheader, body) => {
    const sent = message(content);
    expect(sent.subject).toBe(subject);
    expect(sent.text).toContain('Olá, Juliana.');
    expect(sent.text).toContain(body);
    expect(sent.text).toContain('Ver comissões: http://app/cerimonialista/comissoes');
    expect(sent.html).toContain(preheader);
    expect(sent.text).not.toMatch(/R\$/);
  });

  it('RN09 e 524(5) - o push, sem valor', () => {
    const body = (notice: Parameters<typeof commissionPushBody>[0]['notice']) =>
      commissionPushBody({ partnerNames: ['Ana', 'Marcos'], notice });
    expect(body({ kind: 'released', total: 1 })).toBe(
      'Comissão de Ana e Marcos disponível para repasse',
    );
    expect(body({ kind: 'released', total: 12 })).toBe(
      'Parte da comissão de Ana e Marcos disponível para repasse',
    );
    expect(body({ kind: 'payout_minimum' })).toBe(
      'Seu saldo de comissões chegou ao mínimo do repasse',
    );
  });

  describe('um e-mail só para os avisos que faltam (decisões 242 e 526(4))', () => {
    const released = (total?: number) => [{ partnerNames: ['Ana', 'Marcos'], total }];
    const minimum = [{ kind: 'payout_minimum', amountCents: 5240 }];
    it.each([
      ['a de antes da divisão, sem total', [released()], { kind: 'single_parts' }],
      ['duas de uma parte só', [released(1), released(1)], { kind: 'single_parts' }],
      ['uma em partes', [released(12)], { kind: 'part', total: 12, couple: 'Ana e Marcos' }],
      ['duas, uma em partes', [released(1), released(12)], { kind: 'several_with_parts' }],
      ['a parte e o saldo mínimo', [released(12), minimum], { kind: 'payout_minimum' }],
    ])('%s', (_, payloads, content) => {
      expect(commissionEmailContent({ payloads })).toEqual(content);
    });
  });
});
