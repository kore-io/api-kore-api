import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { validationError } from '@/shared/http/validation-errors';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import {
  ActionNotAllowedErrorBody,
  ReauthRequiredErrorBody,
  RecentAccessChangeErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import {
  AccountDeletionNotAllowedErrorBody,
  AccountDeletionScheduledErrorBody,
  AccountDeletionUserNotFoundErrorBody,
  LastAdminErrorBody,
} from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { RequestAccountDeletionByAdmin } from '@/modules/billing/application/account-deletion/request-account-deletion-by-admin.use-case';
import {
  InvalidDataSubjectCursorError,
  ListDataSubjectRequests,
} from '@/modules/backoffice/application/list-data-subject-requests.use-case';
import { OrganizationAdmin } from '@/modules/backoffice/application/organization-admin.use-cases';
import { brasiliaToday } from '@/modules/backoffice/domain/data-subject-request';
import type { StaffMember } from '@/modules/backoffice/domain/staff';
import {
  AdminOrganizationOwnerBody,
  AdminOrganizationOwnerResponse,
  AdminOrganizationResponse,
  AdminUserDeletionBody,
  AdminUserDeletionResponse,
  DataSubjectRequestResponse,
  DataSubjectRequestsQuery,
  DataSubjectRequestsResponse,
} from '@/modules/backoffice/presentation/dto/admin-data-subject.dto';
import {
  ChecksFailedErrorBody,
  ChecksRequiredErrorBody,
  NotAnOrganizationMemberErrorBody,
  OrganizationHasOwnerErrorBody,
  OrganizationNotFoundErrorBody,
  StaffOnlyErrorBody,
} from '@/modules/backoffice/presentation/dto/backoffice-error.dto';
import { toHttpError } from '@/modules/backoffice/presentation/errors/backoffice-http-errors';
import {
  CurrentStaff,
  StaffGuard,
  StaffRoles,
} from '@/modules/backoffice/presentation/http/guards/staff.guard';

const idPipe = new ParseUUIDPipe({
  exceptionFactory: () =>
    validationError({ errors: [{ path: 'id', code: 'IS_UUID', params: {} }] }),
});

/** AAAA-MM-DD que existe no calendário. */
function isCalendarDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Os pedidos do titular no Backoffice, só do Admin (Conta RN18 e RN19; 471(7) e (8)): a fila dos
 * pedidos de exclusão, o pedido aberto pelo Admin a quem escreveu pelo `privacidade@` (mesmo caso
 * de uso do app) e a dona indicada para a assessoria que ficou sem (484(15)(B)). O suporte só vê o
 * estado do pedido na pessoa, sem os dados da fila.
 */
@ApiTags('admin')
@Controller('admin')
@UseGuards(StaffGuard)
@StaffRoles('admin')
export class AdminDataSubjectController {
  constructor(
    private readonly queue: ListDataSubjectRequests,
    private readonly deletion: RequestAccountDeletionByAdmin,
    private readonly organizations: OrganizationAdmin,
  ) {}

  /** A fila: do pedido mais novo ao mais antigo, com o prazo de resposta e as travas. */
  @Get('data-subject-requests')
  @OwnTransactions()
  @ApiOkResponse({ type: DataSubjectRequestsResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
  )
  async list(@Query() query: DataSubjectRequestsQuery): Promise<DataSubjectRequestsResponse> {
    try {
      const page = await this.queue.execute({
        state: query.state ?? null,
        cursor: query.cursor ?? null,
        now: new Date(),
      });
      return {
        items: page.items.map((row) => DataSubjectRequestResponse.from({ row })),
        nextCursor: page.nextCursor,
      };
    } catch (error) {
      if (error instanceof InvalidDataSubjectCursorError)
        throw validationError({ errors: [{ path: 'cursor', code: 'INVALID_CURSOR', params: {} }] });
      throw toHttpError(error);
    }
  }

  /**
   * Abrir o pedido de exclusão de quem não consegue entrar ou escreveu pelo canal de
   * privacidade: sessão recente (501(1)).
   */
  @Post('users/:id/deletion')
  @OwnTransactions()
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: AdminUserDeletionResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    AccountDeletionUserNotFoundErrorBody,
    ChecksRequiredErrorBody,
    ChecksFailedErrorBody,
    LastAdminErrorBody,
    AccountDeletionNotAllowedErrorBody,
    AccountDeletionScheduledErrorBody,
    RecentAccessChangeErrorBody,
  )
  async requestDeletion(
    @CurrentStaff() staff: StaffMember,
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) userId: string,
    @Body() body: AdminUserDeletionBody,
  ): Promise<AdminUserDeletionResponse> {
    const now = new Date();
    if (body.receivedAt !== undefined) {
      if (!isCalendarDay(body.receivedAt))
        throw validationError({
          errors: [{ path: 'receivedAt', code: 'INVALID_DATE', params: {} }],
        });
      if (body.receivedAt > brasiliaToday({ now }))
        throw validationError({
          errors: [{ path: 'receivedAt', code: 'DATE_IN_FUTURE', params: {} }],
        });
    }
    try {
      requireRecentSession({ session, now });
      const opened = await this.deletion.execute({
        adminUserId: staff.userId,
        userId,
        reason: body.reason,
        weddingId: body.weddingId ?? null,
        checks: body.checks ?? null,
        payerLast4: body.payerLast4 ?? null,
        taxId: body.taxId ?? null,
        receivedOn: body.receivedAt ?? null,
        now,
      });
      return { requestId: opened.requestId, accessEndsAt: opened.accessEndsAt.toISOString() };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** A assessoria, para o Admin escolher a dona entre os membros ativos. */
  @Get('organizations/:id')
  @OwnTransactions()
  @ApiOkResponse({ type: AdminOrganizationResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    OrganizationNotFoundErrorBody,
  )
  async organization(
    @Param('id', idPipe) organizationId: string,
  ): Promise<AdminOrganizationResponse> {
    try {
      return AdminOrganizationResponse.from({
        view: await this.organizations.view({ organizationId }),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Indicar a nova dona da assessoria que ficou sem (484(15)(B)), com sessão recente; fecha o Alert. */
  @Put('organizations/:id/owner')
  @OwnTransactions()
  @ApiOkResponse({ type: AdminOrganizationOwnerResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    StaffOnlyErrorBody,
    ActionNotAllowedErrorBody,
    ReauthRequiredErrorBody,
    OrganizationNotFoundErrorBody,
    OrganizationHasOwnerErrorBody,
    NotAnOrganizationMemberErrorBody,
  )
  async assignOwner(
    @CurrentStaff() staff: StaffMember,
    @CurrentSession() session: AuthenticatedSession,
    @Param('id', idPipe) organizationId: string,
    @Body() body: AdminOrganizationOwnerBody,
  ): Promise<AdminOrganizationOwnerResponse> {
    try {
      const now = new Date();
      requireRecentSession({ session, now });
      await this.organizations.assignOwner({
        organizationId,
        userId: body.userId,
        adminUserId: staff.userId,
        reason: body.reason,
        now,
      });
      return { status: 'assigned' };
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
