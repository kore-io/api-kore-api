export interface EventStaffInvitationEmail {
  to: string;
  token: string;
  /** Reenvio: o e-mail avisa que o link anterior caiu. */
  resent: boolean;
  /** Só o nome do casal e de quem convidou, sem data nem cidade (RN04). */
  inviterName: string;
  partnerNames: [string, string];
}

export interface EventStaffMailer {
  send({ email }: { email: EventStaffInvitationEmail }): Promise<void>;
}

export const EVENT_STAFF_MAILER = Symbol('EventStaffMailer');
