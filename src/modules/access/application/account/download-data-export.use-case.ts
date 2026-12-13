import { Inject, Injectable } from '@nestjs/common';
import { FIELD_CIPHER, type FieldCipher } from '@/shared/crypto/application/field-cipher.port';
import { maskTaxId } from '@/shared/kernel/pix/tax-id';
import {
  DataExportExpiredError,
  DataExportNotFoundError,
  weddingExportPaths,
} from '@/modules/access/domain/account/data-export';
import {
  OWN_DATA_EXPORT,
  type OwnDataExport,
} from '@/modules/access/application/ports/own-data-export.port';
import {
  SESSION_TOKENS,
  type SessionTokens,
} from '@/modules/access/application/ports/session-token.port';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';

const TAX_ID_CONTEXT = { table: 'referrers', column: 'tax_id_encrypted' };

/**
 * Abrir o link (Conta RN20 e RN21): só com login, e só na conta que pediu. O JSON é montado
 * agora, com a RLS da própria pessoa; nenhum dado de convidado entra, e os casamentos vão
 * como índice com os caminhos das exportações que eles já têm (que seguem pedindo vínculo).
 */
@Injectable()
export class DownloadDataExport {
  constructor(
    @Inject(OWN_DATA_EXPORT) private readonly own: OwnDataExport,
    @Inject(SESSION_TOKENS) private readonly tokens: SessionTokens,
    @Inject(FIELD_CIPHER) private readonly cipher: FieldCipher,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
  ) {}

  async execute({
    userId,
    token,
    ip,
    now,
  }: {
    userId: string;
    token: string;
    ip: string;
    now: Date;
  }): Promise<Record<string, unknown>> {
    const opened = await this.own.open({ tokenHash: this.tokens.hash({ token }), now });
    if (opened === 'not_found') throw new DataExportNotFoundError();
    if (opened === 'expired') throw new DataExportExpiredError();
    const content = await this.own.content({ userId });
    const referrer = content.referrer;
    const taxIdMasked =
      referrer?.taxIdType && referrer.taxIdEncrypted
        ? maskTaxId({
            type: referrer.taxIdType,
            value: await this.cipher.decrypt({
              ciphertext: referrer.taxIdEncrypted,
              context: TAX_ID_CONTEXT,
            }),
          })
        : null;
    await this.log.record({
      entry: {
        action: 'user.data_export_downloaded',
        actorKind: 'user',
        actorUserId: userId,
        entityType: 'user',
        entityId: userId,
        data: {},
        ip,
      },
    });
    return {
      generatedAt: now.toISOString(),
      account: {
        ...content.account,
        createdAt: content.account.createdAt.toISOString(),
        lastLoginAt: content.account.lastLoginAt?.toISOString() ?? null,
        lastEmailLoginAt: content.account.lastEmailLoginAt?.toISOString() ?? null,
        emailIssueAt: content.account.emailIssueAt?.toISOString() ?? null,
        termsAcceptedAt: content.account.termsAcceptedAt?.toISOString() ?? null,
        eventStaffTermsAcceptedAt: content.account.eventStaffTermsAcceptedAt?.toISOString() ?? null,
      },
      loginMethods: content.loginMethods.map((method) => ({
        provider: method.provider,
        createdAt: method.createdAt.toISOString(),
      })),
      weddings: content.weddings.map((wedding) => ({
        weddingId: wedding.weddingId,
        slug: wedding.slug,
        role: wedding.role,
        since: wedding.since.toISOString(),
        leftAt: wedding.leftAt?.toISOString() ?? null,
        exports:
          wedding.leftAt === null ? weddingExportPaths({ weddingId: wedding.weddingId }) : [],
      })),
      eventStaff: content.eventStaff.map((access) => ({
        weddingId: access.weddingId,
        status: access.status,
        grantedAt: access.grantedAt.toISOString(),
        acceptedAt: access.acceptedAt?.toISOString() ?? null,
        revokedAt: access.revokedAt?.toISOString() ?? null,
      })),
      referrer: referrer
        ? {
            kind: referrer.kind,
            referralCode: referrer.referralCode,
            status: referrer.status,
            ratePercent: referrer.ratePercent,
            taxIdType: referrer.taxIdType,
            taxIdMasked,
            planner: referrer.planner,
          }
        : null,
      organizations: content.organizations.map((org) => ({
        organizationId: org.organizationId,
        name: org.name,
        role: org.role,
        since: org.since.toISOString(),
      })),
    };
  }
}
