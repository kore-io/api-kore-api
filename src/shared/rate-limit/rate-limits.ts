import { SetMetadata, type ExecutionContext } from '@nestjs/common';

/** Janela dos limites por IP (ADR do rate limit; decisão 135, Q4). */
export const RATE_LIMIT_WINDOW_MS = 60_000;

export const GENERAL_THROTTLER = 'general';
export const AUTH_THROTTLER = 'auth';

const AUTH_RATE_LIMITED = 'authRateLimited';

/**
 * Rota de autenticação (pedir código, confirmar código, voltar do Google):
 * além do limite geral, entra no limite de auth, somado entre essas rotas.
 */
export const AuthRateLimit = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTH_RATE_LIMITED, true);

export function isAuthRateLimited(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(AUTH_RATE_LIMITED, context.getHandler()) === true ||
    Reflect.getMetadata(AUTH_RATE_LIMITED, context.getClass()) === true
  );
}

/**
 * Importação de convidados (decisões 186, item 16, e 189, item 3): 20 pedidos
 * por minuto por usuário, somados entre as duas prévias e as duas confirmações.
 * O tracker é o userId da sessão; por isso o limite é um guard da rota, que
 * roda depois da sessão, e não um throttler do guard global (que roda antes).
 */
export const GUEST_IMPORT_THROTTLER = 'guest_import';
export const GUEST_IMPORT_PER_MINUTE = 20;

/** O CPF ou CNPJ do indicador (Repasse RN02; decisão 244(3)): 5 por hora por usuário. */
export const TAX_ID_THROTTLER = 'tax_id';
export const TAX_ID_PER_HOUR = 5;

/** Imagens do site (S4 RN07): 30 por minuto por usuário, autorização e confirmação somadas. */
export const SITE_IMAGE_THROTTLER = 'site_image';
export const SITE_IMAGE_PER_MINUTE = 30;

/**
 * Link do grupo (Site público RN06; ADR-36, item 4; decisão 207, item 7): 20
 * falhas por minuto por IP no POST party-session. Contam só as falhas, para
 * um convite aberto por muita gente atrás do mesmo IP (CGNAT) não bloquear o
 * convidado de verdade.
 */
export const PARTY_LINK_THROTTLER = 'party_link';
export const PARTY_LINK_FAILURES_PER_MINUTE = 20;

/**
 * Métricas do simulador (Simule RN11): 30 por minuto por IP. O IP só entra na
 * chave do limite, no Redis (kore:<env>:rl:simulator_event:<ip>), que vence em
 * 1 minuto; não vai ao evento nem ao log.
 */
export const SIMULATOR_EVENT_THROTTLER = 'simulator_event';
export const SIMULATOR_EVENTS_PER_MINUTE = 30;

/**
 * Gravação do RSVP (RSVP RN10; revisão técnica R2-8): 20 por minuto pela chave
 * IP + grupo, para não barrar convidados de verdade atrás do mesmo IP de
 * operadora (CGNAT). O teto do dia por grupo é contado no banco.
 */
export const RSVP_WRITE_THROTTLER = 'rsvp_write';
export const RSVP_WRITES_PER_MINUTE = 20;

/**
 * Novo casamento pela cerimonialista (Novo casamento RN04; decisão 224(9)):
 * além do teto de casamentos sem dono, um limite de pedidos por conta.
 */
export const PLANNER_WEDDING_THROTTLER = 'planner_wedding';
export const PLANNER_WEDDINGS_PER_MINUTE = 10;

/**
 * Webhook do gateway de pagamento (Publicar e pagar RN09; B2-6): limite próprio
 * por IP, fora do limite geral, para um lote de eventos do gateway não ser
 * barrado junto com o tráfego do app (nem o contrário).
 */
export const PAYMENT_WEBHOOK_THROTTLER = 'payment_webhook';
export const PAYMENT_WEBHOOK_PER_MINUTE = 600;

/**
 * Código de indicação (decisão 306(1); Gazua, rodada 3): 20 falhas
 * (REFERRAL_NOT_FOUND) por minuto por IP no GET /v1/referrals/{code}, no molde
 * do `party_link`. Os acertos não contam: o link de uma indicadora aberto por
 * muita gente atrás do mesmo IP não é barrado.
 */
export const REFERRAL_LOOKUP_THROTTLER = 'referral_lookup';
export const REFERRAL_LOOKUP_FAILURES_PER_MINUTE = 20;

/**
 * Endereço do site (decisão 306(2); Gazua, rodada 3): 20 falhas (SITE_NOT_FOUND
 * e SITE_DRAFT) por minuto por IP no GET /v1/sites/{slug}, no molde do
 * `party_link`. Expirado e bloqueado não contam (são páginas da F3).
 */
export const SITE_LOOKUP_THROTTLER = 'site_lookup';
export const SITE_LOOKUP_FAILURES_PER_MINUTE = 20;

/** Ler o QR da chave Pix do casal (Chave Pix do casal RN03): 20 por hora por usuário. */
export const PIX_QR_READ_THROTTLER = 'pix_qr_read';
export const PIX_QR_READS_PER_HOUR = 20;

/** O teste do QR da chave do casal (Chave Pix do casal RN04): 10 por hora por usuário. */
export const PIX_PREVIEW_THROTTLER = 'pix_preview';
export const PIX_PREVIEWS_PER_HOUR = 10;

/**
 * O cancelar a chave Pix do casal pelo e-mail (Chave Pix do casal RN10): 20
 * falhas (link que não vale) por minuto por IP, no molde do `party_link`.
 */
export const PIX_CANCEL_THROTTLER = 'pix_key_cancel';
export const PIX_CANCEL_FAILURES_PER_MINUTE = 20;

/**
 * O código Pix de um presente no site (Presentes no site RN08): 30 por minuto por
 * IP, contando todos os pedidos, também os 404 e os do grupo, porque o código
 * leva a chave.
 */
export const PIX_CODE_THROTTLER = 'pix_code';
export const PIX_CODES_PER_MINUTE = 30;

/**
 * O Desfazer de um presente informado (Presentes informados RN05; decisão
 * 381(8)): o limite da escrita do RSVP, 20 por minuto por IP e grupo.
 */
export const GIFT_WITHDRAW_THROTTLER = 'gift_withdraw';
export const GIFT_WITHDRAWALS_PER_MINUTE = 20;

/**
 * Convite da equipe do evento pelo link (Equipe do evento, Contrato): 20 falhas
 * (convite inválido) por minuto por IP, no molde do `party_link`.
 */
export const EVENT_STAFF_INVITATION_THROTTLER = 'event_staff_invitation';
export const EVENT_STAFF_INVITATION_FAILURES_PER_MINUTE = 20;

/**
 * Check-in (RN06; decisões 406(5) e 407(4)): 60 por minuto por usuário, somados
 * entre o QR e a busca, e 20 QR que não valem por minuto por IP. O placar fica
 * no limite geral.
 */
export const CHECK_IN_READ_THROTTLER = 'check_in_read';
export const CHECK_IN_READS_PER_MINUTE = 60;
export const CHECK_IN_QR_THROTTLER = 'check_in_qr';
export const CHECK_IN_QR_FAILURES_PER_MINUTE = 20;

/**
 * O Cancelar da troca do e-mail, sem login (Conta RN03): 20 falhas (link que não
 * vale) por minuto por IP, no molde do `pix_key_cancel`.
 */
export const EMAIL_CHANGE_CANCEL_THROTTLER = 'email_change_cancel';
export const EMAIL_CHANGE_CANCEL_FAILURES_PER_MINUTE = 20;
