import { eventStaffInvitationEmail } from './event-staff-invitation.email';

describe('Equipe do evento RN04 - o e-mail do convite (texto 44)', () => {
  const url = 'https://app.kore.com.br/convite-equipe/tkn';
  const base = {
    to: 'carla@exemplo.kore.local',
    token: 'tkn',
    partnerNames: ['Ana', 'Marcos'] as [string, string],
    inviterName: 'Juliana Prado',
    resent: false,
  };
  const RESENT = 'Este é um convite novo. O link do anterior deixou de funcionar.';

  it('o corpo diz quem convidou, o que a pessoa vai fazer, o link e a validade', () => {
    const email = eventStaffInvitationEmail({ email: base, url });

    expect(email.to).toBe(base.to);
    expect(email.subject).toBe(
      'Juliana Prado convidou você para ajudar no casamento de Ana e Marcos',
    );
    expect(email.text.split('\n\n')).toEqual([
      'Olá!',
      'Juliana Prado convidou você para ajudar no casamento de Ana e Marcos, no dia da festa.',
      'Você vai ler o QR dos convites, marcar quem chegou e, se precisar, mudar alguém de mesa. O acesso é só para este casamento e só para os dias da festa. Ao abrir o convite, você vê o dia e a cidade.',
      'Entre na véspera. Na porta da festa o sinal pode falhar, e o código de entrada chega por e-mail. Use este mesmo e-mail para entrar.',
      'Cuide dos dados dos convidados: não guarde listas, arquivos nem fotos de tela no seu aparelho.',
      `Ver o convite: ${url}`,
      'O convite vale até o fim do dia do evento ou por 30 dias, o que vier antes, e só pode ser usado uma vez.',
      expect.any(String),
      'Você recebeu este e-mail porque Juliana Prado convidou este endereço no Kore.',
    ]);
    expect(email.html).toContain(url);
  });

  it('o reenvio avisa que o link anterior deixou de funcionar, no texto e no HTML', () => {
    const email = eventStaffInvitationEmail({ email: { ...base, resent: true }, url });

    expect(email.text).toContain(RESENT);
    expect(email.html).toContain(RESENT);
  });
});
