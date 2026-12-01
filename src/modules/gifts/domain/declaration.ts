import { createHash } from 'node:crypto';

/** "Já fiz o Pix": 10 por grupo por hora, contando os desfeitos (Presentes informados RN04). */
export const DECLARATIONS_PER_PARTY_PER_HOUR = 10;

export const DECLARATION_MESSAGE_MAX = 500;

/** O que o grupo manda; o presente e o grupo entram na assinatura do envio (RN04). */
export interface DeclarationContent {
  signedByGuestId: string;
  amountCents: number;
  message: string | null;
}

/**
 * A mensagem como é gravada (RN03): texto puro, sem os espaços das pontas e com
 * a quebra de linha numa forma só; vazia, nenhuma.
 */
export function declarationMessage({ value }: { value: string | null | undefined }): string | null {
  const message = value?.replace(/\r\n?/g, '\n').trim();
  return message ? message : null;
}

/**
 * A assinatura do envio (RN04): a mesma chave de idempotência com outro grupo,
 * presente ou corpo é outro pedido.
 */
export function declarationHash({
  partyId,
  giftId,
  content,
}: {
  partyId: string;
  giftId: string;
  content: DeclarationContent;
}): string {
  const { signedByGuestId, amountCents, message } = content;
  return createHash('sha256')
    .update(JSON.stringify([partyId, giftId, signedByGuestId, amountCents, message]))
    .digest('hex');
}
