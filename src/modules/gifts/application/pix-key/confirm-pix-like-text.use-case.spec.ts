import { SECTION_NAMES, ConfirmPixLikeText } from './confirm-pix-like-text.use-case';
import { RecentAccessChangeError } from '@/modules/access/domain/members/recent-access-change';

describe('ConfirmPixLikeText', () => {
  it('RN11 - o e-mail usa os nomes das seções como estão no Editor, os 9', () => {
    expect(SECTION_NAMES).toEqual({
      thank_you: 'Agradecimento',
      story: 'Nossa história',
      countdown: 'Contagem regressiva',
      ceremony: 'Cerimônia & Recepção',
      lodging: 'Hospedagem e transporte',
      dress_code: 'Dress code',
      faq: 'FAQ',
      gifts: 'Presentes',
      song_question: 'Pergunta de música',
    });
  });

  const build = (accessEmailChangedAt: Date | null, openOldEmail: string | null = null) => {
    const log = { record: jest.fn() };
    const send = jest.fn();
    const notices = {
      recipients: jest.fn().mockResolvedValue({
        others: [{ userId: 'o1', email: 'm@x', firstName: 'Marcos', displayName: 'Marcos' }],
        timezone: 'America/Sao_Paulo',
      }),
      send,
    };
    const store = {
      context: jest.fn().mockResolvedValue({
        accessEmailChangedAt,
        actorFirstName: 'Ana',
        slug: 'Ana-E-Marcos',
        openOldEmail,
      }),
    };
    const config = { get: () => 'http://site/' };
    const useCase = new ConfirmPixLikeText(store, log, notices as never, config as never);
    return { useCase, log, send };
  };
  const now = new Date('2027-03-10T12:00:00Z');

  it('RN11 - sem campo de texto no Salvar, só confere a trava: nada de log nem aviso', async () => {
    const { useCase, log, send } = build(null);
    await useCase.execute({ userId: 'u', weddingId: 'w', fields: [], now });
    expect(log.record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('RN11 - sem campo de texto nas 48 h, ainda é 409', async () => {
    const { useCase } = build(new Date(now.getTime() - 3_600_000));
    await expect(
      useCase.execute({ userId: 'u', weddingId: 'w', fields: [], now }),
    ).rejects.toBeInstanceOf(RecentAccessChangeError);
  });

  it('RN11 - com campos: um aviso por outro dono, com os nomes e o endereço do site em minúsculas', async () => {
    const { useCase, send, log } = build(null);
    await useCase.execute({ userId: 'u', weddingId: 'w', fields: ['dress_code', 'faq'], now });
    expect(log.record.mock.calls[0][0].entry.data).toEqual({ fields: ['dress_code', 'faq'] });
    expect(send.mock.calls[0][0].notice).toEqual({
      email: 'pix_like_text',
      actorName: 'Ana',
      sections: ['Dress code', 'FAQ'],
      siteUrl: 'http://site/ana-e-marcos',
    });
  });

  it('RN11 - com o Cancelar de uma troca valendo, uma cópia vai também ao endereço antigo', async () => {
    const { useCase, send } = build(null, 'ana.antiga@x');
    await useCase.execute({ userId: 'u', weddingId: 'w', fields: ['faq'], now });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({
      owner: { userId: 'u', email: 'ana.antiga@x', firstName: null },
      notice: { email: 'pix_like_text', toOldEmail: true },
    });
  });
});
