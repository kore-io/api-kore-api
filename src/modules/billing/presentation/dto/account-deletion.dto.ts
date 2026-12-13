import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, MaxLength } from 'class-validator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import type { AccountDeletionPreview } from '@/modules/billing/application/account-deletion/get-account-deletion-preview.use-case';

export class AccountDeletionBody {
  /** O e-mail da conta, digitado (Conta RN08; 475, A6). */
  @ApiProperty({ maxLength: 254 })
  @IsString()
  @MaxLength(254)
  email: string;

  /**
   * Quem fica à frente da assessoria quando o acesso da dona sai (484(15)(B)): um membro ativo
   * dela, de `successorCandidates` da prévia. Opcional; sem ela, a assessoria fica sem dona e o
   * Admin indica.
   */
  @ApiProperty({ required: false, format: 'uuid' })
  @OptionalNotNull()
  @IsUUID()
  successorUserId?: string;
}

export class AccountDeletionRequestedResponse {
  /** 00:00 de Brasília do dia em que o acesso sai (hoje + 7). */
  @ApiProperty({ format: 'date-time', example: '2027-03-18T03:00:00.000Z' }) accessEndsAt: string;
}

export class AccountDeletionPreviewWeddingResponse {
  weddingId: string;
  /** "Ana & Marcos". */
  name: string;
  @ApiProperty({ type: String, nullable: true, example: '2027-03-20' }) eventDate: string | null;
  @ApiProperty({ enum: ['deleted', 'kept'] }) outcome: 'deleted' | 'kept';
  /** Um casamento sem dono que a cerimonialista criou (RN14). */
  ownerless: boolean;
  @ApiProperty({ type: String, nullable: true, example: '2027-03-18' }) deletionDate: string | null;
  /** O outro dono já pediu para excluir a conta dele. */
  otherOwnerRequested: boolean;
}

export class AccountDeletionHoldResponse {
  @ApiProperty({
    enum: [
      'refund_window',
      'refund_in_progress',
      'dispute',
      'wedding_blocked',
      'payout_processing',
    ],
  })
  kind: string;
  @ApiProperty({ type: String, nullable: true }) weddingName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) until: string | null;
}

export class AccountDeletionRefundOfferResponse {
  weddingId: string;
  weddingName: string;
  paymentId: string;
  @ApiProperty({ format: 'date-time' }) until: string;
}

export class AccountDeletionPayoutResponse {
  /** Disponível mais aguardando liberação, em centavos. */
  balanceCents: number;
  pendingCents: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expectedDate: string | null;
  /** Por que não há data (decisão 526(2)): bloqueio, retenção ou atraso, nesta ordem. */
  @ApiProperty({ type: String, enum: ['blocked', 'held', 'late'], nullable: true })
  noDateReason: 'blocked' | 'held' | 'late' | null;
  /** A parte de `pendingCents` que ainda espera as parcelas do cartão entrarem (524(4)). */
  installmentsCents: number;
  /** Dois repasses: o disponível e, depois da última parcela, o resto (524(4)). */
  twoPayouts: boolean;
  /** Outra comissão no prazo, retida ou bloqueada segura também o primeiro repasse (526(3)). */
  firstPayoutWaits: boolean;
  hasTaxId: boolean;
  hasPixKey: boolean;
}

export class AccountDeletionSuccessorCandidateResponse {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  /** Separa pessoas de mesmo nome ou sem nome (decisão 486(3)). */
  email: string;
}

/** A prévia da exclusão (Conta RN08): o que sai, o que fica e o que adia o resto. */
export class AccountDeletionPreviewResponse {
  /** AAAA-MM-DD: o dia em que o acesso sai. */
  @ApiProperty({ example: '2027-03-18' }) accountDeletionDate: string;
  @ApiProperty({ type: [AccountDeletionPreviewWeddingResponse] })
  weddings: AccountDeletionPreviewWeddingResponse[];
  @ApiProperty({ type: [AccountDeletionHoldResponse] }) holds: AccountDeletionHoldResponse[];
  @ApiProperty({ type: [AccountDeletionRefundOfferResponse] })
  refundOffers: AccountDeletionRefundOfferResponse[];
  @ApiProperty({ type: AccountDeletionPayoutResponse, nullable: true })
  payout: AccountDeletionPayoutResponse | null;
  /** Os membros ativos da assessoria da dona, a quem ela pode deixar a assessoria. */
  @ApiProperty({ type: [AccountDeletionSuccessorCandidateResponse] })
  successorCandidates: AccountDeletionSuccessorCandidateResponse[];

  static from({ preview }: { preview: AccountDeletionPreview }): AccountDeletionPreviewResponse {
    return {
      accountDeletionDate: preview.accountDeletionDate,
      weddings: preview.weddings,
      holds: preview.holds.map((hold) => ({ ...hold, until: hold.until?.toISOString() ?? null })),
      refundOffers: preview.refundOffers.map((offer) => ({
        ...offer,
        until: offer.until.toISOString(),
      })),
      successorCandidates: preview.successorCandidates,
      payout: preview.payout
        ? {
            ...preview.payout,
            expectedDate: preview.payout.expectedDate?.toISOString() ?? null,
          }
        : null,
    };
  }
}
