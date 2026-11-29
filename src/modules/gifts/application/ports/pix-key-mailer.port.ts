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
);

export interface PixKeyMailer {
  send(input: { notice: PixKeyNotice }): Promise<void>;
}

export const PIX_KEY_MAILER = Symbol('PixKeyMailer');
