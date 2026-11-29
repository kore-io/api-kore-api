import { Injectable } from '@nestjs/common';
import type { EmailMessage } from '@/shared/email/application/email-sender.port';
import type {
  PixKeyEmails,
  PixKeyNotice,
} from '@/modules/gifts/application/ports/pix-key-emails.port';
import { pixKeyEmail } from './templates/pix-key.email';

@Injectable()
export class TemplatePixKeyEmails implements PixKeyEmails {
  compose({ notice }: { notice: PixKeyNotice }): EmailMessage {
    return pixKeyEmail({ notice });
  }
}
