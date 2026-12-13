import { Injectable, Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@/generated/prisma/client';
import type { AfterCommit } from './after-commit.port';
import { PrismaService } from './prisma.service';
import { SupportContext } from './support-context';

const logger = new Logger('TenantTransaction');

/** O casamento no ar, lido na primeira consulta da transação do grupo (RSVP RN13). */
export interface PartyTransactionContext {
  status: 'published' | 'post_event' | 'grace';
  timezone: string | null;
  /** AAAA-MM-DD. */
  eventDate: string | null;
  /** AAAA-MM-DD. */
  rsvpDeadline: string | null;
  publishedAt: string | null;
  songQuestionEnabled: boolean;
  songQuestionText: string | null;
  contactWhatsapp: string | null;
  contactEmail: string | null;
}

/**
 * O grupo do cookie deixou de valer entre a leitura e a escrita: link
 * regenerado, grupo na lixeira ou casamento fora do ar (RSVP RN11).
 */
export class PartyTransactionRevokedError extends Error {
  constructor() {
    super('O grupo do cookie não vale mais.');
    this.name = 'PartyTransactionRevokedError';
  }
}

/**
 * O site do grupo está fora do ar (Data de saída do ar RN07 e RN08): expirado
 * (ou com exclusão agendada) ou bloqueado, pela wedding_site_state. Nada é
 * gravado; a rota responde com o estado.
 */
export class PartySiteNotLiveError extends Error {
  constructor(readonly state: 'expired' | 'unavailable') {
    super('O site do grupo está fora do ar.');
    this.name = 'PartySiteNotLiveError';
  }
}

/** O casamento no dia do evento, lido na primeira consulta da transação da equipe. */
export interface EventStaffTransactionContext {
  status: string;
  /** AAAA-MM-DD. */
  eventDate: string;
  timezone: string | null;
  publishedAt: string | null;
}

/**
 * A pessoa não tem (mais) acesso de equipe válido: fora da janela, removida,
 * casamento bloqueado ou com exclusão agendada (Equipe do evento RN07). A rota
 * responde como a quem não tem vínculo.
 */
export class EventStaffTransactionRevokedError extends Error {
  constructor() {
    super('O acesso de equipe não vale.');
    this.name = 'EventStaffTransactionRevokedError';
  }
}

interface RequestTransaction {
  tx: Prisma.TransactionClient;
  afterCommit: (() => Promise<void>)[];
  /** O casamento, quando a transação é a da equipe do evento. */
  eventStaffWeddingId?: string;
}

/**
 * Transação da requisição com a RLS ligada (ADR de multi-tenant; decisão 153):
 * SET LOCAL app.user_id (e app.wedding_id nas rotas de um casamento) vale só
 * dentro dela, então nada vaza para a próxima requisição na mesma conexão.
 * Os repositórios das tabelas do casamento usam client(), que só existe aqui
 * dentro: fora dela, nenhuma consulta às tabelas do casamento acontece.
 *
 * Atenção: um erro que sai da rota desfaz tudo o que ela gravou na transação.
 * Quando uma escrita tem de ficar mesmo com a resposta de erro (como a
 * tentativa errada da RN05 de Login), o caso de uso devolve o resultado como
 * valor e só vira erro depois de a transação terminar.
 *
 * O que sai do banco (e-mail, evento de produto) é agendado com schedule() e
 * roda só depois do commit (decisão 170).
 */
@Injectable()
export class TenantTransaction implements AfterCommit {
  private readonly current = new AsyncLocalStorage<RequestTransaction>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly support: SupportContext,
  ) {}

  /**
   * Com `snapshot`, todas as consultas veem o banco no mesmo instante (REPEATABLE
   * READ). Só para leitura: uma escrita nela pode falhar por concorrência.
   */
  async run<T>({
    userId,
    weddingId,
    snapshot,
    work,
  }: {
    userId: string;
    weddingId?: string;
    snapshot?: boolean;
    work: () => Promise<T>;
  }): Promise<T> {
    // Ver como o casal (Backoffice - acesso RN08; B9-1): no casamento da sessão
    // de suporte, as leituras rodam no papel kore_support (só SELECT), sem o id
    // de ninguém em app.user_id.
    const support = weddingId ? this.support.forWedding(weddingId) : undefined;
    if (support)
      return this.transaction({
        snapshot,
        settings: {
          'app.wedding_id': support.weddingId,
          'app.support_session_id': support.supportSessionId,
        },
        work: async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE kore_support`;
          return work();
        },
      });
    return this.transaction({
      snapshot,
      settings: { 'app.user_id': userId, ...(weddingId ? { 'app.wedding_id': weddingId } : {}) },
      work: () => work(),
    });
  }

  private async transaction<T>({
    settings,
    eventStaffWeddingId,
    snapshot = false,
    work,
  }: {
    settings: Record<string, string>;
    eventStaffWeddingId?: string;
    snapshot?: boolean;
    work: (tx: Prisma.TransactionClient) => Promise<T>;
  }): Promise<T> {
    const afterCommit: (() => Promise<void>)[] = [];
    const result = await this.prisma.$transaction(
      async (tx) => {
        for (const [key, value] of Object.entries(settings))
          await tx.$queryRaw`SELECT set_config(${key}, ${value}, true)`;
        return this.current.run({ tx, afterCommit, eventStaffWeddingId }, () => work(tx));
      },
      ...(snapshot ? [{ isolationLevel: 'RepeatableRead' as const }] : []),
    );
    // Depois do commit: a falha de um envio não desfaz o que já foi gravado
    // nem muda a resposta; fica no log (só o tipo do erro, decisão 134).
    for (const task of afterCommit) {
      try {
        await task();
      } catch (error) {
        logger.error(`Tarefa depois do commit falhou (${(error as Error).name}).`);
      }
    }
    return result;
  }

  /**
   * Transação do grupo (RSVP RN13; decisão 217(a)): sem pessoa, com
   * app.wedding_id e app.party_id, no papel kore_party, sob as policies
   * *_party_* daquele grupo. A
   * primeira consulta reconfere casamento, grupo, versão do link, lixeira e o
   * casamento no ar; se não vale mais, nada roda e sai
   * PartyTransactionRevokedError. O schedule() vale como na run().
   */
  async runAsParty<T>({
    weddingId,
    partyId,
    linkVersion,
    work,
  }: {
    weddingId: string;
    partyId: string;
    linkVersion: number;
    work: (context: PartyTransactionContext) => Promise<T>;
  }): Promise<T> {
    return this.transaction({
      settings: { 'app.wedding_id': weddingId, 'app.party_id': partyId },
      work: async (tx) => {
        // O papel do grupo: só os GRANTs e as policies *_party_* (sem herdar o kore_app).
        await tx.$executeRaw`SET LOCAL ROLE kore_party`;
        const [row] = await tx.$queryRaw<[{ context: PartyTransactionContext | null }]>`
          SELECT party_transaction_context(${linkVersion}::int) AS context`;
        if (!row?.context) throw new PartyTransactionRevokedError();
        const { siteState, ...context } = row.context as PartyTransactionContext & {
          siteState: string;
        };
        if (siteState === 'expired' || siteState === 'unavailable')
          throw new PartySiteNotLiveError(siteState);
        if (siteState !== 'live') throw new PartyTransactionRevokedError();
        return work(context);
      },
    });
  }

  /**
   * Transação da equipe do evento (Equipe do evento RN08; ADR-40): a pessoa e o
   * casamento, no papel kore_event_staff, com os GRANTs por coluna e as policies
   * *_event_staff_*. O app.now leva o relógio da aplicação à janela que o banco
   * confere; só esta transação o escreve, e nunca com dado do cliente. A
   * primeira consulta reconfere o acesso; se não vale, nada roda.
   */
  async runAsEventStaff<T>({
    userId,
    weddingId,
    now,
    work,
  }: {
    userId: string;
    weddingId: string;
    now: Date;
    work: (context: EventStaffTransactionContext) => Promise<T>;
  }): Promise<T> {
    return this.transaction({
      eventStaffWeddingId: weddingId,
      settings: {
        'app.user_id': userId,
        'app.wedding_id': weddingId,
        'app.now': now.toISOString(),
      },
      work: async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE kore_event_staff`;
        const [row] = await tx.$queryRaw<[{ context: EventStaffTransactionContext | null }]>`
          SELECT event_staff_context() AS context`;
        if (!row?.context) throw new EventStaffTransactionRevokedError();
        return work(row.context);
      },
    });
  }

  client(): Prisma.TransactionClient {
    return this.request().tx;
  }

  /** Se a requisição roda como a equipe do evento deste casamento. */
  isEventStaffOf(weddingId: string): boolean {
    return this.current.getStore()?.eventStaffWeddingId === weddingId;
  }

  /** A transação da requisição, quando há uma (rota pública não tem). */
  optionalClient(): Prisma.TransactionClient | undefined {
    return this.current.getStore()?.tx;
  }

  schedule(work: () => Promise<void>): void {
    this.request().afterCommit.push(work);
  }

  private request(): RequestTransaction {
    const request = this.current.getStore();
    if (!request) throw new Error('Consulta ao casamento fora da transação da requisição.');
    return request;
  }
}
