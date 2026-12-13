import { readSesFeedback, SesFeedbackFormatError } from './ses-feedback';

const at = '2026-12-12T20:00:00.000Z';
const mail = { messageId: 'm1', destination: ['ana@kore.local'] };
const bounce = (bounceType: string, emailAddress = 'ana@kore.local') =>
  JSON.stringify({
    eventType: 'Bounce',
    mail,
    bounce: {
      bounceType,
      bounceSubType: 'General',
      bouncedRecipients: [{ emailAddress, diagnosticCode: '550' }],
      timestamp: at,
    },
  });
const complaint = (complaintFeedbackType?: string) =>
  JSON.stringify({
    eventType: 'Complaint',
    mail,
    complaint: {
      complainedRecipients: [{ emailAddress: 'ana@kore.local' }],
      timestamp: at,
      ...(complaintFeedbackType && { complaintFeedbackType }),
    },
  });

describe('readSesFeedback (ADR-35; decisão 509(3))', () => {
  const marked = (issue: string) => ({
    issue,
    emails: ['ana@kore.local'],
    occurredAt: new Date(at),
  });

  it('a devolução permanente e a reclamação marcam', () => {
    expect(readSesFeedback({ body: bounce('Permanent') })).toEqual(marked('bounce'));
    expect(readSesFeedback({ body: complaint('abuse') })).toEqual(marked('complaint'));
    expect(readSesFeedback({ body: complaint() })).toEqual(marked('complaint'));
  });

  it.each([
    ['devolução temporária', bounce('Transient')],
    ['devolução indeterminada', bounce('Undetermined')],
    ['"não é spam"', complaint('not-spam')],
    ['outro evento', JSON.stringify({ eventType: 'Delivery', mail, delivery: {} })],
  ])('%s não marca', (_label, body) => {
    expect(readSesFeedback({ body })).toBeNull();
  });

  it('lê também dentro do envelope do SNS e com o nome junto do endereço', () => {
    const Message = bounce('Permanent', 'Ana <ana@kore.local>');
    const body = JSON.stringify({ Type: 'Notification', MessageId: 's1', Message });
    expect(readSesFeedback({ body })).toEqual(marked('bounce'));
  });

  it.each([
    'ana@kore.local',
    '{}',
    JSON.stringify({ eventType: 'Bounce', email: 'ana@kore.local' }),
    JSON.stringify({ Type: 'Notification', Message: 'ana@kore.local' }),
  ])('recusa o formato desconhecido, sem o conteúdo no erro', (body) => {
    let error: Error | undefined;
    try {
      readSesFeedback({ body });
    } catch (caught) {
      error = caught as Error;
    }
    expect(error).toBeInstanceOf(SesFeedbackFormatError);
    expect(`${error?.message} ${String(error?.cause)}`).not.toContain('ana@');
  });
});
