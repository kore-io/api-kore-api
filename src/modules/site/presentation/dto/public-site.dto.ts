import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PREVIEW_MODES, type PreviewMode } from '@/modules/site/domain/site-preview';
import { NoControlCharacters } from '@/shared/http/no-control-characters.decorator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import { SITE_PHASES, type SitePhase } from '@/modules/site/domain/event-day-site';

class PublicAppearanceResponse {
  fontPairKey: string;
  primaryColor: string;
  /** #FFFFFF ou #1F1F1F, escolhido pelo servidor (Aparência RN09). */
  primaryForeground: string;
  accentColor: string;
  backgroundMode: string;
}

class PublicCoverResponse {
  url: string;
  width: number;
  height: number;
}

class PublicSeatedGuestResponse {
  name: string;
  table: string;
}

class PublicPartyTableResponse {
  /** O grupo junto: uma linha com o nome da mesa. Vem este ou `guests` (RN03). */
  @ApiPropertyOptional({ example: 'Mesa 7' }) together?: string;
  /** Dividido ou em parte sem mesa: só quem tem mesa, nome por nome. */
  @ApiPropertyOptional({ type: [PublicSeatedGuestResponse] }) guests?: PublicSeatedGuestResponse[];
  /** Só na prévia: a chave da mesa está desligada. */
  @ApiPropertyOptional() hidden?: boolean;
}

class PublicEntryQrResponse {
  /** O QR do link do grupo, preto sobre branco, com margem (Mesa e QR no site RN06). */
  svg: string;
}

class PublicViewerPartyResponse {
  name: string;
  /** Nula quando não há mesa para mostrar. */
  @ApiProperty({ type: PublicPartyTableResponse, nullable: true })
  table: PublicPartyTableResponse | null;
  /** Só dentro da janela do evento; sempre nulo na prévia. */
  @ApiProperty({ type: PublicEntryQrResponse, nullable: true })
  entryQr: PublicEntryQrResponse | null;
  /** Só na prévia, até o fim da janela: a chave do QR está ligada; no lugar dele vai o texto. */
  entryQrPreview: boolean;
  /** Só na prévia: por que os convidados não veem a mesa (decisão 459(9)). */
  @ApiProperty({ enum: ['setting_off', 'after_window'], nullable: true })
  tableHiddenReason: 'setting_off' | 'after_window' | null;
}

class PublicPreviewModeResponse {
  @ApiProperty({ enum: ['visitor', 'party'] }) as: 'visitor' | 'party';
  /** O site já foi publicado: "Prévia do site." em vez de "O site ainda não foi publicado." (RN06). */
  published: boolean;
  /** A voz da barra pelo papel de quem gerou a prévia: dono → couple, colaborador → planner (RN06). */
  @ApiProperty({ enum: ['couple', 'planner'] }) audience: 'couple' | 'planner';
  /** Antes · Depois: a escolhida na barra ou, sem escolha, a real (Agradecimento RN06). */
  @ApiProperty({ enum: SITE_PHASES }) phase: SitePhase;
}

class PublicViewerResponse {
  /** Visitante, grupo identificado (link do convite) ou prévia (Site público RN05). */
  @ApiProperty({ enum: ['visitor', 'party', 'preview'] }) kind: 'visitor' | 'party' | 'preview';
  @ApiProperty({ type: PublicViewerPartyResponse, nullable: true })
  party: PublicViewerPartyResponse | null;
  @ApiProperty({ type: PublicPreviewModeResponse, nullable: true })
  preview: PublicPreviewModeResponse | null;
}

class PublicPlannerCreditResponse {
  @ApiProperty({ example: 'Prado Assessoria' }) name: string;
}

class PublicContactResponse {
  @ApiProperty({ type: String, nullable: true }) whatsapp: string | null;
  @ApiProperty({ type: String, nullable: true }) email: string | null;
}

class PublicSectionResponse {
  @ApiProperty({
    enum: ['story', 'countdown', 'ceremony', 'lodging', 'dress_code', 'faq', 'gifts'],
  })
  type: string;
  /** O título do menu (RN10); a contagem não tem. */
  @ApiProperty({ type: String, nullable: true, required: false }) title?: string | null;
  /** Cerimônia para o visitante: o cartão fechado, sem conteúdo (RN05). */
  @ApiProperty({ type: Boolean, required: false }) locked?: boolean;
  /** O conteúdo do tipo, com as imagens prontas no lugar dos ids. */
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  content?: Record<string, unknown>;
}

export class PublicSiteResponse {
  slug: string;
  /** Os primeiros nomes ("Ana & Marcos"); completos se forem iguais (RN05). */
  names: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-14' }) eventDate: string | null;
  city: string;
  state: string;
  timezone: string;
  /** `after` ("depois da festa") das 12:00 do dia seguinte em diante; sem data, `before`. */
  @ApiProperty({ enum: SITE_PHASES }) phase: SitePhase;
  /** Da véspera às 00:00 ao dia seguinte às 12:00, pelo relógio do servidor. */
  inEventWindow: boolean;
  /** Só em `after`; nulo antes e quando vale o texto padrão do Kore. */
  @ApiProperty({ type: String, nullable: true }) thankYouMessage: string | null;
  @ApiProperty({ type: PublicAppearanceResponse }) appearance: PublicAppearanceResponse;
  @ApiProperty({ type: PublicCoverResponse, nullable: true }) cover: PublicCoverResponse | null;
  @ApiProperty({ type: PublicViewerResponse }) viewer: PublicViewerResponse;
  /** Só para o grupo identificado (RN05 e RN10); nulo para o visitante. */
  @ApiProperty({ type: PublicContactResponse, nullable: true })
  contact: PublicContactResponse | null;
  /** Só as ligadas e com conteúdo, na ordem fixa. */
  @ApiProperty({ type: [PublicSectionResponse] }) sections: PublicSectionResponse[];
  /** "Assessoria: {name}" no rodapé, sem link (Assinatura RN01 a RN03); nulo sem assinatura. */
  @ApiProperty({ type: PublicPlannerCreditResponse, nullable: true })
  plannerCredit: PublicPlannerCreditResponse | null;
}

class LinkPreviewImageResponse {
  url: string;
  width: number;
  height: number;
}

export class SiteLinkPreviewResponse {
  /** `generic`: rascunho ou endereço que não existe, sem diferenciar (RN09). */
  @ApiProperty({ enum: ['published', 'generic'] }) state: 'published' | 'generic';
  @ApiProperty({ type: String, nullable: true }) title: string | null;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  /** A og.jpg da capa (1200 × 630); nula sem capa. */
  @ApiProperty({ type: LinkPreviewImageResponse, nullable: true })
  image: LinkPreviewImageResponse | null;
}

/** O token do link do grupo: 22 caracteres base64url (Grupos RN11). */
export class PartySessionBody {
  @ApiProperty({ example: 'q3Xv8LmN2pRtY7wK1cZb4A' })
  @Matches(/^[A-Za-z0-9_-]{22}$/)
  token: string;
}

class PartySessionPartyResponse {
  name: string;
}

export class PartySessionResponse {
  /** O endereço do casamento do token: se for outro, o site vai para ele (RN06). */
  slug: string;
  @ApiProperty({ type: PartySessionPartyResponse }) party: PartySessionPartyResponse;
}

/** O modo da prévia: visitante ou um grupo (Pré-visualização RN02 e RN06). */
export class PreviewModeBody {
  @ApiProperty({ enum: PREVIEW_MODES }) @IsIn(PREVIEW_MODES) mode: PreviewMode;

  /** Obrigatório só no modo party. */
  @ApiProperty({ type: String, format: 'uuid', required: false })
  @ValidateIf((body: PreviewModeBody) => body.mode === 'party')
  @IsUUID()
  partyId?: string;
}

/**
 * A troca pela barra: o modo, o grupo e/ou Antes · Depois; pelo menos um
 * (Pré-visualização RN06; Agradecimento RN06). `partyId` sem `mode` é o modo
 * party; o que não vier fica como está.
 */
export class PreviewChangeBody {
  @ApiProperty({ enum: PREVIEW_MODES, required: false })
  @ValidateIf(
    (body: PreviewChangeBody) =>
      body.mode !== undefined || (body.partyId === undefined && body.phase === undefined),
  )
  @IsIn(PREVIEW_MODES)
  mode?: PreviewMode;

  /** Obrigatório no modo party. */
  @ApiProperty({ type: String, format: 'uuid', required: false })
  @ValidateIf(
    (body: PreviewChangeBody) =>
      body.mode === 'party' || (body.mode === undefined && body.partyId !== undefined),
  )
  @IsUUID()
  partyId?: string;

  @ApiProperty({ enum: SITE_PHASES, required: false })
  @OptionalNotNull()
  @IsIn(SITE_PHASES)
  phase?: SitePhase;
}

export class SitePreviewResponse {
  /** `<SITE_URL>/<slug>?previa=<token>`, para a aba aberta no clique (RN01). */
  url: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}

/** O token da prévia: 22 caracteres base64url (128 bits; RN02). */
export class PreviewSessionBody {
  @ApiProperty({ example: 'q3Xv8LmN2pRtY7wK1cZb4A' })
  @Matches(/^[A-Za-z0-9_-]{22}$/)
  token: string;
}

class PreviewPartyResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  name: string;
}

export class PreviewSessionResponse {
  slug: string;
  @ApiProperty({ enum: PREVIEW_MODES }) mode: PreviewMode;
  @ApiProperty({ type: PreviewPartyResponse, nullable: true }) party: PreviewPartyResponse | null;
}

export class PreviewModeResponse {
  @ApiProperty({ enum: PREVIEW_MODES }) mode: PreviewMode;
  @ApiProperty({ type: PreviewPartyResponse, nullable: true }) party: PreviewPartyResponse | null;
  /** A fase que a prévia passa a mostrar. */
  @ApiProperty({ enum: SITE_PHASES }) phase: SitePhase;
}

export class PreviewPartiesQuery {
  /** Busca pelo nome, sem acento e sem diferenciar maiúsculas (decisão 186(2)). */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @NoControlCharacters()
  q?: string;
}

export class PreviewPartiesResponse {
  /** Quantos grupos batem com a busca, para "Mostrando 100 de {total} grupos." (decisão 203). */
  total: number;
  @ApiProperty({ type: [PreviewPartyResponse] }) data: PreviewPartyResponse[];
}
