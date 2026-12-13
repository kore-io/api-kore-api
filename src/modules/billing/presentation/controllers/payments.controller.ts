import { AllowWhenDeletionScheduled } from '@/modules/access/presentation/http/decorators/allow-when-deletion-scheduled.decorator';
import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { validationError } from '@/shared/http/validation-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { SnapshotRead } from '@/modules/access/presentation/http/decorators/snapshot-read.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import {
  EndDateOutOfRangeErrorBody,
  EventDateMissingErrorBody,
  NotDraftErrorBody,
  SiteSlugMissingErrorBody,
} from '@/modules/site/presentation/dto/site-error.dto';
import { CreatePayment } from '@/modules/billing/application/payments/create-payment.use-case';
import { ChangeEndDate } from '@/modules/billing/application/wedding-lifecycle/change-end-date.use-case';
import { GetBilling } from '@/modules/billing/application/payments/get-billing.use-case';
import { RequestRefund } from '@/modules/billing/application/refunds/request-refund.use-case';
import {
  GatewayUnavailableErrorBody,
  IdempotencyKeyRequiredErrorBody,
  IdempotencyKeyReusedErrorBody,
  PayerNotFoundErrorBody,
  InstallmentsOutOfRangeErrorBody,
  PaymentAlreadyPaidErrorBody,
  PaymentDisputedErrorBody,
  PaymentNotFoundErrorBody,
  PaymentNotPaidErrorBody,
  PaymentPendingErrorBody,
  PriceChangedErrorBody,
  RefundAlreadyRequestedErrorBody,
  RefundInProgressErrorBody,
  RefundNotLastExtensionErrorBody,
  RefundWindowClosedErrorBody,
  WeddingBlockedErrorBody,
  NotPublishedErrorBody,
  WeddingDeletionScheduledErrorBody,
  EndDateBeyondPaidErrorBody,
} from '@/modules/billing/presentation/dto/billing-error.dto';
import { toHttpError } from '@/modules/billing/presentation/errors/billing-http-errors';
import {
  BillingResponse,
  ChangeEndDateBody,
  CreatePaymentBody,
  EndDateChangedResponse,
  PaymentCreatedResponse,
  RefundRequestBody,
  RefundRequestedResponse,
} from '@/modules/billing/presentation/dto/payments.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Publicar e pagar (F3): o pagamento e a leitura da cobrança. */
@ApiTags('billing')
@Controller('weddings/:weddingId')
export class PaymentsController {
  constructor(
    private readonly createPayment: CreatePayment,
    private readonly getBilling: GetBilling,
    private readonly requestRefund: RequestRefund,
    private readonly changeEndDate: ChangeEndDate,
  ) {}

  /**
   * Antecipar ou voltar a data de saída do ar (Data de saída do ar RN05):
   * sem cobrança nem reembolso, até o paidThrough; depois dele, a extensão.
   */
  @Patch('end-date')
  @OwnTransactions()
  @ApiOkResponse({ type: EndDateChangedResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingBlockedErrorBody,
    WeddingNotFoundErrorBody,
    NotPublishedErrorBody,
    WeddingDeletionScheduledErrorBody,
    EndDateOutOfRangeErrorBody,
    EndDateBeyondPaidErrorBody,
  )
  async endDate(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: ChangeEndDateBody,
    @Req() request: Request,
  ): Promise<EndDateChangedResponse> {
    try {
      return await this.changeEndDate.execute({
        userId: session.userId,
        weddingId,
        endDate: body.endDate,
        ip: request.ip ?? null,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * Desistir e pedir reembolso (Pagamentos e arrependimento RN02 a RN04): o
   * site muda no pedido; o estorno pela porta vem depois, por job.
   */
  @Post('payments/:paymentId/refund-request')
  @AllowWhenDeletionScheduled()
  @OwnTransactions()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: RefundRequestedResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingBlockedErrorBody,
    WeddingNotFoundErrorBody,
    PaymentNotFoundErrorBody,
    RefundWindowClosedErrorBody,
    RefundAlreadyRequestedErrorBody,
    RefundNotLastExtensionErrorBody,
    PaymentDisputedErrorBody,
    PaymentNotPaidErrorBody,
  )
  async refund(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Param(
      'paymentId',
      new ParseUUIDPipe({
        exceptionFactory: () =>
          validationError({ errors: [{ path: 'paymentId', code: 'IS_UUID', params: {} }] }),
      }),
    )
    paymentId: string,
    @Body() body: RefundRequestBody,
    @Req() request: Request,
  ): Promise<RefundRequestedResponse> {
    try {
      return await this.requestRefund.execute({
        userId: session.userId,
        weddingId,
        paymentId,
        reason: body.reason ?? null,
        ip: request.ip ?? null,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /**
   * Pagar (Publicar e pagar RN03): grava o pendente, cobra fora de transação
   * e grava o retorno do gateway; o site só vai ao ar na confirmação (RN04).
   * Abre as próprias transações (RN19: nenhuma chamada à porta dentro delas).
   */
  @Post('payments')
  @FrozenDuringAccountDeletion()
  @OwnTransactions()
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID (B2-10).' })
  @ApiCreatedResponse({ type: PaymentCreatedResponse })
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    IdempotencyKeyRequiredErrorBody,
    InstallmentsOutOfRangeErrorBody,
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    NotDraftErrorBody,
    SiteSlugMissingErrorBody,
    EventDateMissingErrorBody,
    PaymentPendingErrorBody,
    PaymentAlreadyPaidErrorBody,
    RefundInProgressErrorBody,
    PriceChangedErrorBody,
    EndDateOutOfRangeErrorBody,
    IdempotencyKeyReusedErrorBody,
    PayerNotFoundErrorBody,
    GatewayUnavailableErrorBody,
    NotPublishedErrorBody,
    WeddingBlockedErrorBody,
    WeddingDeletionScheduledErrorBody,
  )
  async pay(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: CreatePaymentBody,
    @Req() request: Request,
  ): Promise<PaymentCreatedResponse> {
    if (!idempotencyKey || !UUID.test(idempotencyKey))
      throw new BadRequestException({
        statusCode: 400,
        error: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Send an Idempotency-Key header with a UUID.',
      });
    try {
      const payment = await this.createPayment.execute({
        userId: session.userId,
        weddingId,
        idempotencyKey: idempotencyKey.toLowerCase(),
        kind: body.kind,
        endDate: body.endDate,
        method: body.method,
        installments: body.installments,
        // A validação garante uma das formas: o payerId sozinho, ou o nome e o CPF.
        payer: body.payer.payerId
          ? { payerId: body.payer.payerId }
          : { name: body.payer.name ?? '', taxId: body.payer.taxId ?? '' },
        cardToken: body.cardToken ?? null,
        replacesPaymentId: body.replacesPaymentId ?? null,
        priceVersion: body.priceVersion,
        expectedTotalCents: body.expectedTotalCents,
        ip: request.ip ?? null,
        now: new Date(),
      });
      return PaymentCreatedResponse.from({ payment });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** O status, as datas e, para o dono, os valores (Publicar e pagar, GET …/billing). */
  @Get('billing')
  @SnapshotRead()
  @ApiOkResponse({ type: BillingResponse })
  @ApiErrorResponses(...commonErrors({ session: true }), WeddingNotFoundErrorBody)
  async billing(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<BillingResponse> {
    try {
      return BillingResponse.from({
        view: await this.getBilling.execute({
          userId: session.userId,
          weddingId,
          now: new Date(),
        }),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
