import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { ListEventStaff } from '@/modules/access/application/event-staff/list-event-staff.use-case';
import {
  InviteEventStaff,
  RemoveEventStaff,
  ResendEventStaffInvite,
} from '@/modules/access/application/event-staff/manage-event-staff.use-cases';
import { EventStaffNotFoundError } from '@/modules/access/domain/event-staff/event-staff.errors';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  AlreadyMemberErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import {
  EventStaffAlreadyInvitedErrorBody,
  EventStaffLimitReachedErrorBody,
  EventStaffNotFoundErrorBody,
  EventStaffWindowEndedErrorBody,
} from '@/modules/access/presentation/dto/event-staff-error.dto';
import {
  EventStaffInviteResponse,
  EventStaffListResponse,
  InviteEventStaffBody,
} from '@/modules/access/presentation/dto/event-staff.dto';
import { toEventStaffHttpError } from '@/modules/access/presentation/errors/event-staff-http-errors';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';

const StaffId = () =>
  Param(
    'id',
    new ParseUUIDPipe({
      exceptionFactory: () => toEventStaffHttpError(new EventStaffNotFoundError()) as Error,
    }),
  );

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toEventStaffHttpError(error);
  }
}

/** A equipe do evento (F9), do casal e da cerimonialista. */
@ApiTags('event-staff')
@Controller('weddings/:weddingId/event-staff')
export class EventStaffController {
  constructor(
    private readonly listStaff: ListEventStaff,
    private readonly invite: InviteEventStaff,
    private readonly resendInvite: ResendEventStaffInvite,
    private readonly removeStaff: RemoveEventStaff,
  ) {}

  /** A equipe, os convites, a janela e as sugestões de quem pede (RN03 e RN14). */
  @Get()
  @ApiErrorResponses(
    ...commonErrors({ session: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
  )
  list(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<EventStaffListResponse> {
    return answer(async () =>
      EventStaffListResponse.from({
        list: await this.listStaff.execute({ userId: session.userId, weddingId, now: new Date() }),
      }),
    );
  }

  /** Convida pelo e-mail (RN03 e RN04). */
  @Post()
  @FrozenDuringAccountDeletion()
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    AlreadyMemberErrorBody,
    EventStaffAlreadyInvitedErrorBody,
    EventStaffLimitReachedErrorBody,
    EventStaffWindowEndedErrorBody,
  )
  create(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: InviteEventStaffBody,
    @Ip() ip: string,
  ): Promise<EventStaffInviteResponse> {
    return answer(async () =>
      EventStaffInviteResponse.from({
        invite: await this.invite.execute({
          userId: session.userId,
          weddingId,
          email: body.email,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** Reenvia o convite com um link novo (RN04). */
  @Post(':id/resend')
  @FrozenDuringAccountDeletion()
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    EventStaffNotFoundErrorBody,
    EventStaffLimitReachedErrorBody,
    EventStaffWindowEndedErrorBody,
  )
  resend(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @StaffId() id: string,
    @Ip() ip: string,
  ): Promise<EventStaffInviteResponse> {
    return answer(async () =>
      EventStaffInviteResponse.from({
        invite: await this.resendInvite.execute({
          userId: session.userId,
          weddingId,
          id,
          ip: ip ?? null,
          now: new Date(),
        }),
      }),
    );
  }

  /** Remove o acesso ou cancela o convite; cai na hora (RN09). */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    EventStaffNotFoundErrorBody,
  )
  remove(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @StaffId() id: string,
    @Ip() ip: string,
  ): Promise<void> {
    return answer(() =>
      this.removeStaff.execute({
        userId: session.userId,
        weddingId,
        id,
        ip: ip ?? null,
        now: new Date(),
      }),
    );
  }
}
