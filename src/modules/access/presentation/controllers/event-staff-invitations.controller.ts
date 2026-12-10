import { Body, Controller, Get, HttpCode, HttpStatus, Ip, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { OptionalSession, Public } from '@/shared/http/public.decorator';
import { AcceptEventStaffInvitation } from '@/modules/access/application/event-staff/accept-event-staff-invitation.use-case';
import { GetEventStaffInvitation } from '@/modules/access/application/event-staff/get-event-staff-invitation.use-case';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  AlreadyMemberErrorBody,
  InvitationInvalidErrorBody,
  TermsVersionOutdatedErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { EventStaffEmailMismatchErrorBody } from '@/modules/access/presentation/dto/event-staff-error.dto';
import {
  AcceptEventStaffInvitationBody,
  AcceptEventStaffInvitationResponse,
  EventStaffInvitationResponse,
  EventWindowResponse,
} from '@/modules/access/presentation/dto/event-staff.dto';
import { toEventStaffHttpError } from '@/modules/access/presentation/errors/event-staff-http-errors';
import type { AuthenticatedRequest } from '@/modules/access/presentation/http/authenticated-request';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import {
  WeddingBlockedErrorBody,
  WeddingDeletionScheduledErrorBody,
} from '@/modules/billing/presentation/dto/billing-error.dto';

@ApiTags('event-staff')
@Controller('event-staff-invitations/:token')
export class EventStaffInvitationsController {
  constructor(
    private readonly getInvitation: GetEventStaffInvitation,
    private readonly acceptInvitation: AcceptEventStaffInvitation,
  ) {}

  /** O que a pessoa vê antes de aceitar (RN04). */
  @Get()
  @Public()
  @OptionalSession()
  @ApiErrorResponses(...commonErrors({}), InvitationInvalidErrorBody)
  async read(
    @Param('token') token: string,
    @Req() request: AuthenticatedRequest,
    @Ip() ip: string,
  ): Promise<EventStaffInvitationResponse> {
    try {
      const view = await this.getInvitation.execute({
        token,
        sessionUserId: request.auth?.userId ?? null,
        ip,
        now: new Date(),
      });
      return EventStaffInvitationResponse.from({ view });
    } catch (error) {
      throw toEventStaffHttpError(error);
    }
  }

  /** Aceita com a conta da sessão, que tem de ser a do e-mail convidado (RN04). */
  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    EventStaffEmailMismatchErrorBody,
    AlreadyMemberErrorBody,
    TermsVersionOutdatedErrorBody,
    InvitationInvalidErrorBody,
    WeddingBlockedErrorBody,
    WeddingDeletionScheduledErrorBody,
  )
  async accept(
    @CurrentSession() session: AuthenticatedSession,
    @Param('token') token: string,
    @Body() body: AcceptEventStaffInvitationBody,
    @Ip() ip: string,
  ): Promise<AcceptEventStaffInvitationResponse> {
    try {
      const accepted = await this.acceptInvitation.execute({
        token,
        userId: session.userId,
        name: body.name ?? null,
        termsVersion: body.termsVersion ?? null,
        confidentialityVersion: body.confidentialityVersion ?? null,
        ip: ip ?? null,
        now: new Date(),
      });
      return {
        weddingId: accepted.weddingId,
        window: EventWindowResponse.from({ window: accepted.window }),
      };
    } catch (error) {
      throw toEventStaffHttpError(error);
    }
  }
}
