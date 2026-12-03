import { Inject, Injectable } from '@nestjs/common';
import { WeddingActionForbiddenError } from '@/modules/access/domain/access.errors';
import { BlockWedding } from '@/modules/billing/application/wedding-lifecycle/block-wedding.use-case';
import { installmentCentsOf } from '@/modules/billing/domain/payments/pricing';
import {
  refundSituation,
  type RefundSituation,
} from '@/modules/billing/domain/refunds/refund-preview';
import { courtesyOptions } from '@/modules/billing/domain/wedding-lifecycle/courtesy';
import {
  ADMIN_PAYMENTS_READER,
  type AdminPaymentsReader,
} from './ports/admin-payments.reader.port';
import { IpHasher } from '@/modules/logs/infrastructure/providers/ip-hasher';
import type { ApplicationLogWriter } from '@/modules/logs/application/ports/application-log-writer.port';
import {
  AlreadyBlockedError,
  NotBlockedError,
  AdminWeddingNotFoundError,
} from '@/modules/backoffice/domain/backoffice.errors';
import {
  hiddenLogActionPrefixes,
  withoutMoney,
  type StaffMember,
} from '@/modules/backoffice/domain/staff';
import {
  ADMIN_WEDDINGS_READER,
  type AdminWeddingGeneral,
  type AdminWeddingGuest,
  type AdminWeddingListQuery,
  type AdminWeddingLogEntry,
  type AdminWeddingNumbers,
  type AdminWeddingRow,
  type AdminWeddingsReader,
  type AdminWeddingTombstone,
  type Page,
} from './ports/admin-weddings.reader.port';
import {
  GetAdminPixKey,
  type AdminPixKey,
} from '@/modules/gifts/application/pix-key/get-admin-pix-key.use-case';

/** A lápide pelo status, como na resposta. */
const isTombstone = (
  general: AdminWeddingGeneral | AdminWeddingTombstone,
): general is AdminWeddingTombstone => general.status === 'purged';

/** O log do staff pela conexão do backoffice (as rotas /v1/admin não têm casamento na transação). */
export const ADMIN_LOG_WRITER = Symbol('AdminLogWriter');

export type AdminWeddingTab = 'general' | 'numbers' | 'guests' | 'log' | 'billing';
export const ADMIN_WEDDING_TABS: readonly AdminWeddingTab[] = [
  'general',
  'numbers',
  'guests',
  'log',
  'billing',
];

export type AdminWeddingDetail =
  | {
      tab: 'general';
      general: (AdminWeddingGeneral & { pixKey: AdminPixKey }) | AdminWeddingTombstone;
    }
  | { tab: 'numbers'; numbers: AdminWeddingNumbers }
  | { tab: 'guests'; guests: Page<AdminWeddingGuest> }
  | { tab: 'log'; log: Page<AdminWeddingLogEntry> }
  | { tab: 'billing'; billing: AdminWeddingBilling };

type WeddingPayments = NonNullable<Awaited<ReturnType<AdminPaymentsReader['ofWedding']>>>;

/** A aba Cobrança com o que os botões precisam (decisão 420(2), (6) e (7)). */
export interface AdminWeddingBilling {
  payments: (WeddingPayments['payments'][number] & {
    installmentCents: number;
    /** O detalhe traria o refundPreview. */
    refundable: boolean;
    refundBlock: RefundSituation['refundBlock'];
  })[];
  courtesies: WeddingPayments['courtesies'];
  courtesy: ReturnType<typeof courtesyOptions>;
}

/** Casamentos do Backoffice (Backoffice - acesso RN05 e RN06). */
@Injectable()
export class AdminWeddings {
  constructor(
    @Inject(ADMIN_WEDDINGS_READER) private readonly reader: AdminWeddingsReader,
    @Inject(ADMIN_LOG_WRITER) private readonly log: ApplicationLogWriter,
    @Inject(ADMIN_PAYMENTS_READER) private readonly payments: AdminPaymentsReader,
    private readonly blocks: BlockWedding,
    private readonly ipHasher: IpHasher,
    private readonly pixKey: GetAdminPixKey,
  ) {}

  list({ query }: { query: AdminWeddingListQuery }): Promise<Page<AdminWeddingRow>> {
    return this.reader.list(query);
  }

  /**
   * O detalhe por aba. As leituras do staff vão ao log (B9-4), uma linha por
   * requisição: a Convidados grava `admin.guests_listed`; as outras abas,
   * `admin.wedding_viewed` com a aba. A Cobrança fica no Backoffice de cobrança (PR 12).
   */
  async detail({
    staff,
    weddingId,
    tab,
    page,
    ip,
    now,
  }: {
    staff: StaffMember;
    weddingId: string;
    tab: AdminWeddingTab;
    page: number;
    ip: string | null;
    now: Date;
  }): Promise<AdminWeddingDetail> {
    switch (tab) {
      case 'general': {
        const general = await this.reader.general({ weddingId, role: staff.role });
        if (!general) throw new AdminWeddingNotFoundError();
        await this.record({ staff, weddingId, action: 'admin.wedding_viewed', ip, data: { tab } });
        // A lápide não tem chave: o expurgo apagou.
        if (isTombstone(general)) return { tab, general };
        const pixKey = await this.pixKey.execute({ weddingId, role: staff.role, now });
        return { tab, general: { ...general, pixKey } };
      }
      case 'numbers': {
        const numbers = await this.reader.numbers({ weddingId });
        if (!numbers) throw new AdminWeddingNotFoundError();
        await this.record({ staff, weddingId, action: 'admin.wedding_viewed', ip, data: { tab } });
        return { tab, numbers };
      }
      case 'guests': {
        const guests = await this.reader.guests({ weddingId, page });
        if (!guests) throw new AdminWeddingNotFoundError();
        await this.record({ staff, weddingId, action: 'admin.guests_listed', ip, data: { page } });
        return { tab, guests };
      }
      case 'billing': {
        // A aba Cobrança é só do Admin (Backoffice - cobrança RN01 e RN02).
        if (staff.role !== 'admin') throw new WeddingActionForbiddenError();
        const billing = await this.billingTab({ weddingId });
        await this.record({ staff, weddingId, action: 'admin.wedding_viewed', ip, data: { tab } });
        return { tab, billing };
      }
      case 'log': {
        const log = await this.reader.log({
          weddingId,
          page,
          hiddenActionPrefixes: hiddenLogActionPrefixes({ role: staff.role }),
        });
        if (!log) throw new AdminWeddingNotFoundError();
        await this.record({
          staff,
          weddingId,
          action: 'admin.wedding_viewed',
          ip,
          data: { tab, page },
        });
        log.items = log.items.map((item) => ({
          ...item,
          data: withoutMoney({ data: item.data, role: staff.role }),
        }));
        return { tab, log };
      }
    }
  }

  /** Bloquear (RN05; Casamento bloqueado RN01): Admin e suporte, com o motivo no log. */
  async block({
    staff,
    weddingId,
    reason,
    ip,
    now,
  }: {
    staff: StaffMember;
    weddingId: string;
    reason: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    const result = await this.blocks.block({
      weddingId,
      byUserId: staff.userId,
      reason,
      ipHash: ip ? this.ipHasher.hash({ ip }) : null,
      now,
    });
    if (result === 'not_found') throw new AdminWeddingNotFoundError();
    if (result === 'already_blocked') throw new AlreadyBlockedError();
  }

  async unblock({
    staff,
    weddingId,
    reason,
    ip,
    now,
  }: {
    staff: StaffMember;
    weddingId: string;
    reason: string;
    ip: string | null;
    now: Date;
  }): Promise<void> {
    const result = await this.blocks.unblock({
      weddingId,
      byUserId: staff.userId,
      reason,
      ipHash: ip ? this.ipHasher.hash({ ip }) : null,
      now,
    });
    if (result === 'not_found') throw new AdminWeddingNotFoundError();
    if (result === 'not_blocked') throw new NotBlockedError();
  }

  private record({
    staff,
    weddingId,
    action,
    ip,
    data,
  }: {
    staff: StaffMember;
    weddingId: string;
    action: string;
    ip: string | null;
    data?: Record<string, unknown>;
  }): Promise<void> {
    return this.log.record({
      entry: {
        action,
        actorKind: 'admin',
        actorUserId: staff.userId,
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { role: staff.role, ...data },
        ...(ip ? { ip } : {}),
      },
    });
  }

  private async billingTab({ weddingId }: { weddingId: string }): Promise<AdminWeddingBilling> {
    const billing = await this.payments.ofWedding({ weddingId });
    if (!billing) throw new AdminWeddingNotFoundError();
    const state = await this.payments.refundState({ weddingId });
    return {
      payments: billing.payments.map((payment) => {
        const { refundPreview, refundBlock } = refundSituation({
          paymentId: payment.id,
          wedding: state,
        });
        return {
          ...payment,
          installmentCents: installmentCentsOf({
            totalCents: payment.amountCents,
            installments: payment.installments,
          }),
          refundable: refundPreview !== null,
          refundBlock,
        };
      }),
      courtesies: billing.courtesies,
      courtesy: courtesyOptions({ ...billing.wedding, now: new Date() }),
    };
  }
}
