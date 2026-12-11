import { UpdateSiteBasics } from './update-site-basics.use-case';

/** O "hoje" da reabertura é o do fuso do casamento (Agradecimento RN12; 473(7)). */
describe('UpdateSiteBasics - reabertura (RN12)', () => {
  const build = ({ timezone, now }: { timezone: string | null; now: Date }) => {
    const store = {
      updateBasics: jest.fn().mockResolvedValue('updated'),
      renamePartners: jest.fn(),
      reopenAfterDateChange: jest.fn().mockResolvedValue({ clearedRsvpDeadline: null }),
    };
    const site = {
      status: 'post_event',
      publishedAt: new Date(),
      endDate: null,
      eventDate: new Date('2027-03-01T00:00:00Z'),
      state: 'SP',
      timezone,
      slug: 'a',
      showPlannerCredit: false,
      partners: [],
    };
    const useCase = new UpdateSiteBasics(
      {
        require: jest.fn().mockResolvedValue('owner'),
        canManageSiteIdentity: jest.fn().mockResolvedValue(true),
      } as never,
      {} as never,
      { build: jest.fn().mockResolvedValue({}) } as never,
      { read: jest.fn().mockResolvedValue(site), awaitingPayment: jest.fn() } as never,
      store as never,
      { lockWedding: jest.fn() } as never,
      { record: jest.fn() },
      { execute: jest.fn() } as never,
      { execute: jest.fn() } as never,
    );
    return { useCase, store, now };
  };

  it('RN12 - 22h30 de Brasília do dia 09 (já dia 10 em UTC): a data 09 reabre', async () => {
    const { useCase, store, now } = build({
      timezone: 'America/Sao_Paulo',
      now: new Date('2027-03-10T01:30:00Z'),
    });
    await useCase.execute({
      userId: 'u',
      weddingId: 'w',
      input: { eventDate: '2027-03-09' },
      now,
    });
    expect(store.reopenAfterDateChange).toHaveBeenCalledWith({
      weddingId: 'w',
      today: '2027-03-09',
      now,
    });
  });

  it('RN12 - casamento sem fuso usa o de Brasília; em Manaus (UTC-4) o hoje é o de lá', async () => {
    const semFuso = build({ timezone: null, now: new Date('2027-03-10T01:30:00Z') });
    await semFuso.useCase.execute({
      userId: 'u',
      weddingId: 'w',
      input: { eventDate: '2027-03-09' },
      now: semFuso.now,
    });
    expect(semFuso.store.reopenAfterDateChange.mock.calls[0][0].today).toBe('2027-03-09');

    const manaus = build({ timezone: 'America/Manaus', now: new Date('2027-03-10T03:30:00Z') });
    await manaus.useCase.execute({
      userId: 'u',
      weddingId: 'w',
      input: { eventDate: '2027-03-09' },
      now: manaus.now,
    });
    expect(manaus.store.reopenAfterDateChange.mock.calls[0][0].today).toBe('2027-03-09');
  });
});
