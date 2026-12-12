import { Inject, Injectable } from '@nestjs/common';
import { SendAccessEmailChanged } from '@/modules/access/application/invitations/send-access-email-changed.use-case';
import { DropPixKeyBySystem } from '@/modules/gifts/application/pix-key/drop-pix-key-by-system.use-case';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';
import {
  NotLockedError,
  ReferrerAccessChangeNotAllowedError,
  UnlockTooSoonError,
} from '@/modules/backoffice/domain/backoffice.errors';
import { ReferrerNotFoundError } from '@/modules/backoffice/domain/referrer-admin';
import type { StaffMember } from '@/modules/backoffice/domain/staff';
import { TAX_ID_HASHER, type TaxIdHasher } from '@/shared/crypto/application/tax-id-hasher.port';
import { normalizeTaxId } from '@/shared/kernel/pix/tax-id';
import { accessChangeRefusal, sendAccessChangedNotices } from './change-access-email.use-cases';
import { ACCESS_EMAIL_CHANGES, type AccessEmailChanges } from './ports/access-email-changes.port';

/**
 * A troca do e-mail pelo suporte para quem não consegue entrar, pela pessoa
 * indicadora (Conta RN07): o atendente digita o CPF ou CNPJ informado e o
 * servidor compara o hash, sem mostrar o número guardado. O número digitado não
 * vai a log nem a alerta.
 */
@Injectable()
export class ChangeReferrerAccessEmail {
  constructor(
    @Inject(ACCESS_EMAIL_CHANGES) private readonly changes: AccessEmailChanges,
    @Inject(TAX_ID_HASHER) private readonly taxIds: TaxIdHasher,
    private readonly notices: SendAccessEmailChanged,
    private readonly ipHasher: IpHasher,
    private readonly pixKeys: DropPixKeyBySystem,
  ) {}

  async execute({
    staff,
    referrerId,
    newEmail,
    taxId,
    reason,
    ip,
    now,
  }: {
    staff: StaffMember;
    referrerId: string;
    newEmail: string;
    taxId: string;
    reason: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    const outcome = await this.changes.changeByReferrer({
      staff,
      referrerId,
      newEmail: newEmail.trim().toLowerCase(),
      taxIdHashOf: (type) => {
        const number = normalizeTaxId({ type, value: taxId });
        return number ? this.taxIds.digest({ taxId: number }).hash : null;
      },
      reason,
      ipHash: ip ? this.ipHasher.hash({ ip }) : null,
      now,
      onChanged: async ({ weddingIds }) => {
        for (const weddingId of weddingIds)
          await this.pixKeys.execute({ weddingId, reason: 'access_email_changed', now });
      },
    });
    if (outcome.result === 'not_found') throw new ReferrerNotFoundError();
    if (outcome.result === 'not_allowed') throw new ReferrerAccessChangeNotAllowedError();
    if (outcome.result !== 'changed') throw accessChangeRefusal(outcome);
    await sendAccessChangedNotices({ notices: this.notices, ...outcome, now });
  }

  /** O Admin libera a trava, uma vez a cada 24 h. */
  async unlock({
    staff,
    referrerId,
    reason,
    ip,
    now,
  }: {
    staff: StaffMember;
    referrerId: string;
    reason: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    const outcome = await this.changes.unlockReferrer({
      staff,
      referrerId,
      reason,
      ipHash: ip ? this.ipHasher.hash({ ip }) : null,
      now,
    });
    if (outcome.result === 'not_found') throw new ReferrerNotFoundError();
    if (outcome.result === 'not_locked') throw new NotLockedError();
    if (outcome.result === 'too_soon') throw new UnlockTooSoonError(outcome.availableAt);
  }
}
