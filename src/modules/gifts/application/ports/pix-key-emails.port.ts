import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import type { PixKeyDropReason } from '@/modules/gifts/application/ports/pix-key-drop.port';
import type { PixKeyKind } from '@/modules/gifts/domain/pix-key-view';

/** Os e-mails da chave Pix do casal (Chave Pix do casal RN14; decisões 380 e 383). */
export type PixKeyNotice = { to: string; firstName: string | null; weddingTimezone: string } & (
  | { email: 'first_confirm'; keyMasked: string; holderName: string; confirmUrl: string }
  | {
      email: 'first_requested';
      requesterName: string;
      keyMasked: string;
      holderName: string;
      cancelUrl: string;
    }
  | {
      email: 'first_confirmed';
      requesterName: string;
      keyMasked: string;
      holderName: string;
      screenUrl: string;
      /** Só a chave que espera o Cancelar da troca de um e-mail (Conta RN04). */
      activeFrom?: Date;
    }
  | {
      email: 'change_confirm';
      keyMasked: string;
      holderName: string;
      confirmUrl: string;
      cancelUrl: string;
    }
  | {
      email: 'change_requested';
      requesterName: string;
      keyMasked: string;
      holderName: string;
      cancelUrl: string;
    }
  | {
      email: 'change_confirmed';
      keyMasked: string;
      holderName: string;
      activeFrom: Date;
      cancelUrl: string;
      /** A data saiu do Cancelar da troca de um e-mail, não das 48 h. */
      afterEmailChange?: boolean;
    }
  | { email: 'holder_confirm'; holderName: string; city: string; confirmUrl: string }
  | {
      email: 'holder_requested';
      requesterName: string;
      holderName: string;
      city: string;
      screenUrl: string;
    }
  | { email: 'holder_changed'; holderName: string; city: string; screenUrl: string }
  | {
      /** Texto do site que parece ter chave Pix, salvo com o aviso confirmado (Agradecimento RN11). */
      email: 'pix_like_text';
      toOldEmail?: false;
      actorName: string | null;
      /** Os nomes das seções, em português. */
      sections: string[];
      /** Nulo antes de o casamento ter endereço. */
      siteUrl: string | null;
    }
  /** A cópia ao e-mail antigo na janela do Cancelar: sem nome, seção nem botão (484(6)). */
  | { email: 'pix_like_text'; toOldEmail: true }
  | { email: 'change_canceled'; screenUrl: string }
  | { email: 'registration_canceled'; screenUrl: string }
  | { email: 'holder_canceled'; screenUrl: string }
  | {
      email: 'system_canceled';
      kind: PixKeyKind;
      reason: PixKeyDropReason;
      screenUrl: string;
    }
);

/** O e-mail pronto de um aviso (assunto, texto e HTML). */
export interface PixKeyEmails {
  compose(input: { notice: PixKeyNotice }): EmailMessage;
}

export const PIX_KEY_EMAILS = Symbol('PixKeyEmails');
