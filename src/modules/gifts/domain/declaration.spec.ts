import { declarationHash, declarationMessage } from './declaration';

const content = { signedByGuestId: 'g', amountCents: 500, message: 'Aproveitem!' };
const hash = (change: object = {}, ids: object = {}) =>
  declarationHash({
    partyId: 'p',
    giftId: 'x',
    ...ids,
    content: { ...content, ...change },
  });

describe('Presentes informados: o envio', () => {
  it('RN03 - a mensagem sem as pontas, com a quebra numa forma só; vazia é nenhuma', () => {
    expect(declarationMessage({ value: '  Vivam!\r\nBeijos\r ' })).toBe('Vivam!\nBeijos');
    for (const value of ['', '   \n ', null, undefined])
      expect(declarationMessage({ value })).toBeNull();
  });

  it('RN04 - a assinatura muda com o grupo, o presente e cada campo do corpo', () => {
    expect(hash()).toBe(hash());
    const others = [
      hash({}, { partyId: 'q' }),
      hash({}, { giftId: 'y' }),
      hash({ signedByGuestId: 'h' }),
      hash({ amountCents: 501 }),
      hash({ message: null }),
    ];
    expect(new Set([hash(), ...others]).size).toBe(others.length + 1);
  });
});
