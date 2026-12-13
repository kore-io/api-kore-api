import { closingPayoutPaidEmail, payoutPaidEmail, payoutRejectedEmail } from './payout.email';

describe('Os e-mails do repasse (Repasse RN07 e RN08; textos da Pena, decisão 302(3)(4))', () => {
  it('RN08 e decisão 302(4) - "Repasse pago": só e-mail, sem valor, o comprovante em Repasses', () => {
    const message = payoutPaidEmail({
      to: 'j@kore.local',
      firstName: 'Juliana',
      url: 'http://app/cerimonialista/comissoes',
    });
    expect(message.subject).toBe('Repasse pago');
    expect(message.html).toContain('O Pix foi enviado para sua chave.');
    expect(message.text.split('\n\n').slice(0, 3)).toEqual([
      'Olá, Juliana.',
      'O Kore pagou seu repasse por Pix. O comprovante está em Repasses, no Kore.',
      'Ver repasses: http://app/cerimonialista/comissoes',
    ]);
    expect(message.text).not.toMatch(/R\$/);
  });

  it('RN07, RN08 e decisão 302(4) - "Repasse recusado": o motivo em Repasses, sem valor', () => {
    const message = payoutRejectedEmail({ to: 'j@kore.local', firstName: 'Juliana', url: 'u' });
    expect(message.subject).toBe('Repasse recusado');
    expect(message.html).toContain('Suas comissões voltaram ao saldo.');
    expect(message.text.split('\n\n').slice(0, 3)).toEqual([
      'Olá, Juliana.',
      'Seu pedido de repasse foi recusado. Veja o motivo em Repasses: as comissões voltaram ao saldo disponível, e você pode pedir de novo agora.',
      'Ver repasses: u',
    ]);
    expect(message.text).not.toMatch(/R\$/);
  });

  it('Conta RN15 e 499(1) - o e-mail 12, a quem já saiu: sem botão, com o fecho e o rodapé da Voz', () => {
    const message = closingPayoutPaidEmail({
      to: 'j@kore.local',
      firstName: 'Juliana',
      lastToCome: false,
    });
    expect(message.subject).toBe('Pagamos o saldo da sua conta do Kore');
    expect(message.html).toContain('>O Pix foi enviado para sua chave.<');
    expect(message.html).not.toContain('<a ');
    expect(message.text).toBe(
      [
        'Olá, Juliana.',
        'Enviamos por Pix o saldo de comissões da sua conta, que foi encerrada. Confira no extrato do banco.',
        'Não encontrou o Pix? Escreva para privacidade@kore.com.br.',
        'Você recebeu este e-mail porque tinha um saldo a receber quando sua conta no Kore foi excluída.',
      ].join('\n\n'),
    );
    for (const line of message.text.split('\n\n')) expect(message.html).toContain(line);
    expect(
      closingPayoutPaidEmail({ to: 'j@kore.local', firstName: null, lastToCome: false }).text,
    ).toMatch(/^Olá!\n/);
  });

  it('524(4) - o e-mail 12 do primeiro de dois repasses diz que falta um', () => {
    const message = closingPayoutPaidEmail({
      to: 'j@kore.local',
      firstName: 'Juliana',
      lastToCome: true,
    });
    expect(message.subject).toBe('Pagamos o primeiro repasse da sua conta do Kore');
    expect(message.text.split('\n\n').slice(1, 3)).toEqual([
      'Enviamos por Pix o saldo que já estava disponível na sua conta, que foi encerrada. Confira no extrato do banco.',
      'Falta um repasse. Ele sai depois que a última parte das suas comissões entrar.',
    ]);
  });

  it('decisão 302(3) - sem nome, "Olá!"', () => {
    const message = payoutRejectedEmail({ to: 'j@kore.local', firstName: null, url: 'u' });
    expect(message.text.split('\n\n')[0]).toBe('Olá!');
  });
});
