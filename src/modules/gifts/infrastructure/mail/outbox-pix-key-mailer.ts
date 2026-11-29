import { Inject, Injectable } from '@nestjs/common';
import { EMAIL_OUTBOX, type EmailOutbox } from '@/shared/email/application/email-outbox.port';
import type {
  PixKeyMailer,
  PixKeyNotice,
} from '@/modules/gifts/application/ports/pix-key-mailer.port';
import { pixKeyEmail } from './templates/pix-key.email';

@Injectable()
export class OutboxPixKeyMailer implements PixKeyMailer {
  constructor(@Inject(EMAIL_OUTBOX) private readonly outbox: EmailOutbox) {}

  send({ notice }: { notice: PixKeyNotice }): Promise<void> {
    return this.outbox.enqueue({ message: pixKeyEmail({ notice }), priority: 'default' });
  }
}
