import { DeadlineExceededError, withDeadline } from './with-deadline';

describe('withDeadline', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('devolve o resultado dentro do prazo e não deixa o relógio armado', async () => {
    await expect(withDeadline({ work: Promise.resolve('ok'), ms: 5000 })).resolves.toBe('ok');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('passado o prazo, DeadlineExceededError', async () => {
    const waited = withDeadline({ work: new Promise<never>(() => {}), ms: 5000 });
    const refused = expect(waited).rejects.toBeInstanceOf(DeadlineExceededError);
    await jest.advanceTimersByTimeAsync(5000);
    await refused;
  });
});
