import { z } from 'zod';
import type { EmailIssue } from '@/modules/access/application/ports/email-issues.port';

/** O que uma mensagem do SES pede: marcar, ou nada. */
export interface SesFeedback {
  issue: EmailIssue;
  emails: string[];
  occurredAt: Date;
}

const recipients = z.array(z.object({ emailAddress: z.string().min(1) }));
const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

// Só os campos lidos; o resto (cabeçalhos, assunto, diagnóstico) é descartado.
const sesEvent = z.union([
  z.object({
    eventType: z.literal('Bounce'),
    bounce: z.object({ bounceType: z.string(), bouncedRecipients: recipients, timestamp }),
  }),
  z.object({
    eventType: z.literal('Complaint'),
    complaint: z.object({
      complaintFeedbackType: z.string().nullish(),
      complainedRecipients: recipients,
      timestamp,
    }),
  }),
  z.object({ eventType: z.enum(['Send', 'Delivery', 'Reject', 'DeliveryDelay', 'Open', 'Click']) }),
]);
const snsEnvelope = z.object({ Type: z.literal('Notification'), Message: z.string() });

/**
 * Lê o evento do SES, com a entrega crua do SNS ou dentro do envelope dele. Só a
 * devolução permanente e a reclamação marcam (decisão 509(3)); a temporária e o
 * "não é spam" não. Mensagem fora do formato lança, sem o conteúdo no erro.
 */
export function readSesFeedback({ body }: { body: string }): SesFeedback | null {
  const outer = parseJson({ text: body });
  const envelope = snsEnvelope.safeParse(outer);
  const parsed = sesEvent.safeParse(
    envelope.success ? parseJson({ text: envelope.data.Message }) : outer,
  );
  if (!parsed.success) throw new SesFeedbackFormatError();
  const event = parsed.data;
  if (event.eventType === 'Bounce') {
    const { bounceType, bouncedRecipients, timestamp: occurredAt } = event.bounce;
    if (bounceType !== 'Permanent') return null;
    return { issue: 'bounce', emails: addressesOf(bouncedRecipients), occurredAt };
  }
  if (event.eventType === 'Complaint') {
    const { complaintFeedbackType, complainedRecipients, timestamp: occurredAt } = event.complaint;
    if (complaintFeedbackType === 'not-spam') return null;
    return { issue: 'complaint', emails: addressesOf(complainedRecipients), occurredAt };
  }
  return null;
}

export class SesFeedbackFormatError extends Error {
  override readonly name = 'SesFeedbackFormatError';

  constructor() {
    super('Mensagem do SES em formato desconhecido.');
  }
}

/** O endereço pode vir como "Nome <a@b>". */
function addressesOf(list: { emailAddress: string }[]): string[] {
  return list.map(({ emailAddress }) =>
    (/<([^<>]+)>\s*$/.exec(emailAddress)?.[1] ?? emailAddress).trim(),
  );
}

function parseJson({ text }: { text: string }): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Sem o cause: a mensagem do JSON.parse cita um trecho do texto.
    throw new SesFeedbackFormatError();
  }
}
