import { Inject, Injectable } from '@nestjs/common';
import {
  PLANNER_PROFILES,
  type PlannerProfiles,
} from '@/modules/access/application/ports/planner-profiles.port';
import type { MyWeddingStatus } from '@/modules/planner/domain/my-weddings';
import {
  REFERRED_WEDDINGS_READER,
  type ReferredWeddingsReader,
} from './ports/referred-weddings-reader.port';
import { requirePlannerProfile } from './planner-gate';
import { referredCommission, type ReferredCommission } from '@/modules/planner/domain/commissions';
import {
  REFERRER_COMMISSIONS_READER,
  type ReferrerCommissionsReader,
} from './ports/referrer-commissions-reader.port';
import {
  PLANNER_WEDDINGS_READER,
  type PlannerWeddingsReader,
} from './ports/planner-weddings-reader.port';

export interface ReferredWeddingView {
  /** Nulo quando a linha não é clicável: a API não expõe o id de um casamento em que ela não entra (RN05). */
  weddingId: string | null;
  partnerNames: [string, string];
  status: MyWeddingStatus;
  createdAt: Date;
  clickable: boolean;
  /**
   * A coluna Comissão (Comissões do indicador RN08): a soma por estado; sem
   * pagamento, nula ("—"). Estornada, Bloqueada e Retida não entram.
   */
  /** A coluna Comissão (RN08): a soma com os estados; nula sem comissão ("—"). */
  commission: ReferredCommission | null;
  /**
   * Pix da publicação pendente: o status Aguardando pagamento, como em Meus
   * casamentos RN02 (Link de indicação, Status; decisão 364(2)). Só o booleano.
   */
  awaitingPayment: boolean;
}

/**
 * Casais que vieram pelo seu link (GET /v1/me/referrer/weddings; Link de
 * indicação RN03 a RN05): só nomes e status, do mais recente para o mais
 * antigo. Sem convidados, contatos, endereço nem data (decisões 15 e 116). A
 * coluna Comissão volta na F3 (Comissões do indicador RN08).
 */
@Injectable()
export class ListReferredWeddings {
  constructor(
    @Inject(PLANNER_PROFILES) private readonly profiles: PlannerProfiles,
    @Inject(REFERRED_WEDDINGS_READER) private readonly reader: ReferredWeddingsReader,
    @Inject(REFERRER_COMMISSIONS_READER) private readonly commissions: ReferrerCommissionsReader,
    @Inject(PLANNER_WEDDINGS_READER) private readonly weddings: PlannerWeddingsReader,
  ) {}

  async execute({ userId }: { userId: string }): Promise<ReferredWeddingView[]> {
    await requirePlannerProfile({ profiles: this.profiles, userId });
    const commissionRows = await this.commissions.list();
    const rows = await this.reader.list();
    const awaiting = await this.weddings.awaitingPayment({
      weddingIds: rows.map((row) => row.weddingId),
    });
    return rows.map((row) => {
      const own = commissionRows.filter((commission) => commission.weddingId === row.weddingId);
      return {
        weddingId: row.clickable ? row.weddingId : null,
        partnerNames: row.partnerNames,
        status: row.status,
        createdAt: row.createdAt,
        clickable: row.clickable,
        commission: own.length > 0 ? referredCommission(own) : null,
        awaitingPayment: awaiting.has(row.weddingId),
      };
    });
  }
}
