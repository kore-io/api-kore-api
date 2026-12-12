import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsISO8601,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { OptionalNotNull } from '@/shared/http/optional-not-null';
import {
  BRAZILIAN_STATES,
  PARTNER_TITLES,
  type BrazilianState,
  type PartnerTitle,
} from '@/modules/access/domain/weddings/wedding-signup';
import { DATE_ONLY, lowercaseSlug } from '@/modules/access/presentation/dto/weddings.dto';
import {
  SITE_SECTION_TYPES,
  THANK_YOU_MAX_LENGTH,
  normalizeSiteText,
  type SiteSectionType,
} from '@/modules/site/domain/site-sections';
import type { SiteEditorView } from '@/modules/site/application/editor/site-editor-view';
import type { SiteBasicsResult } from '@/modules/site/application/editor/update-site-basics.use-case';

/** Nomes e cidade: sem espaços sobrando (decisão 166). */
const clean = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;
/** Campo de contato apagado no formulário: vazio é o mesmo que null. */
const emptyToNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() === '' ? null : value;
const email = ({ value }: { value: unknown }): unknown => {
  const normalized = emptyToNull({ value });
  return typeof normalized === 'string' ? normalized.trim().toLowerCase() : normalized;
};

/** Texto simples; vazio é o mesmo que null (Agradecimento RN07). */
const siteTextOrNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normalizeSiteText({ value }) || null : value;

/**
 * O limite em caracteres como o CHECK do banco conta (code points): o
 * `MaxLength` ignora os seletores de variação dos emojis e deixaria passar um
 * texto que o banco recusa. Mesmo código de erro (`MAX_LENGTH`).
 */
const MaxCharacters = (max: number) =>
  ValidateBy({
    name: 'maxLength',
    constraints: [max],
    validator: {
      validate: (value) => typeof value === 'string' && [...value].length <= max,
      defaultMessage: () => `$property must be shorter than or equal to ${max} characters`,
    },
  });

export class SitePartnerBody {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
  /** Até 80, obrigatório (RN02 e RN03). */
  @Transform(clean) @IsString() @IsNotEmpty() @MaxLength(80) name: string;
}

/** Todos opcionais; só os enviados mudam (PATCH …/site). */
export class UpdateSiteBody {
  @ApiProperty({ type: [SitePartnerBody], required: false })
  @OptionalNotNull()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SitePartnerBody)
  partners?: SitePartnerBody[];

  /** `AAAA-MM-DD`, ou null sem data (RN02). */
  @ApiProperty({ type: String, nullable: true, required: false, example: '2026-11-14' })
  @IsOptional()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  eventDate?: string | null;

  @ApiProperty({ required: false, maxLength: 80 })
  @OptionalNotNull()
  @Transform(clean)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  city?: string;

  @ApiProperty({ enum: BRAZILIAN_STATES, required: false })
  @OptionalNotNull()
  @IsIn(BRAZILIAN_STATES)
  state?: BrazilianState;

  /** Em minúsculas antes de validar; o formato e a disponibilidade vêm no caso de uso (RN06). */
  @ApiProperty({ required: false, example: 'ana-e-marcos' })
  @OptionalNotNull()
  @Transform(lowercaseSlug)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  slug?: string;

  /** O parser de telefone da F1; gravado em E.164; null apaga (RN08). */
  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @Transform(emptyToNull)
  @IsString()
  @MaxLength(40)
  contactWhatsapp?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false, maxLength: 254 })
  @IsOptional()
  @Transform(email)
  @IsEmail()
  @MaxLength(254)
  contactEmail?: string | null;

  /** Imagem `ready` deste casamento, ou null para tirar a capa (RN09). */
  @ApiProperty({ type: String, nullable: true, required: false, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  coverImageId?: string | null;

  /**
   * Mostrar a assinatura da assessoria no rodapé (Assinatura RN05). Aceito
   * mesmo sem colaboradora; só o dono muda (o valor igual ao atual não é erro).
   */
  @ApiProperty({ required: false })
  @OptionalNotNull()
  @IsBoolean()
  showPlannerCredit?: boolean;

  /**
   * O agradecimento do Pós-evento, texto simples, até 600 caracteres; vazio ou
   * null volta ao texto do Kore (Agradecimento RN01 e RN07).
   */
  @ApiProperty({
    type: String,
    nullable: true,
    required: false,
    maxLength: THANK_YOU_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(siteTextOrNull)
  @IsString()
  @MaxCharacters(THANK_YOU_MAX_LENGTH)
  thankYouMessage?: string | null;

  /**
   * A pessoa viu o aviso "este texto parece ter uma chave Pix" e escolheu
   * "Salvar assim" (Agradecimento RN11). Vai ao log e avisa os outros donos;
   * nas 48 h depois da troca do e-mail de acesso, 409 RECENT_ACCESS_CHANGE.
   */
  @ApiProperty({ required: false })
  @OptionalNotNull()
  @IsBoolean()
  pixKeyWarningConfirmed?: boolean;
}

class SitePartnerResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  name: string;
  @ApiProperty({ enum: PARTNER_TITLES, nullable: true }) title: PartnerTitle | null;
}

export class SiteImageRefResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
}

class SiteEditorAppearanceResponse {
  fontPairKey: string;
  @ApiProperty({ type: String, nullable: true }) starterPaletteKey: string | null;
  primaryColor: string;
  accentColor: string;
  backgroundMode: string;
}

class SiteSectionResponse {
  @ApiProperty({ enum: SITE_SECTION_TYPES }) type: SiteSectionType;
  enabled: boolean;
  /** Ligada e vazia não aparece no site (Seções RN03). */
  empty: boolean;
  @ApiProperty({ type: String, nullable: true }) title: string | null;
  /** O conteúdo do tipo (PUT …/site/sections/{type}), com as imagens no lugar dos ids. */
  @ApiProperty({ type: 'object', additionalProperties: true })
  content: Record<string, unknown>;
}

class SiteEditableResponse {
  names: boolean;
  /** `manage_site_identity` (RN04). */
  eventDate: boolean;
  state: boolean;
  /** Também false depois de publicado (RN05). */
  slug: boolean;
}

/** A pergunta de música (Música RN01). */
export class SiteSongQuestionResponse {
  /** "Fazer a pergunta no RSVP"; desligada por padrão. */
  enabled: boolean;
  /** O texto do casal, ou o padrão "Que música não pode faltar na festa?". */
  text: string;
}

/** A pergunta de música, gravada pelo Salvar do Editor (Música RN01). */
export class UpdateSongQuestionBody {
  @IsBoolean() enabled: boolean;

  /** Até 120, sem espaços nas pontas; vazio ou nulo volta ao padrão. */
  @ApiProperty({ type: String, nullable: true, maxLength: 120 })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  text: string | null;

  /** "Salvar assim" no aviso de chave Pix, como nas seções (Agradecimento RN11; 484(16)). */
  @ApiProperty({ required: false })
  @OptionalNotNull()
  @IsBoolean()
  pixKeyWarningConfirmed?: boolean;
}

/** A tela Publicar o site: os limites da data de saída do ar (Publicação RN04; a Cortesia saiu na F3). */
export class SitePublicationResponse {
  /** O dia seguinte ao casamento; nulo sem data ou sem fuso. */
  @ApiProperty({ type: String, nullable: true, example: '2026-11-15' }) endDateMin: string | null;
  /** 12 meses depois do casamento (29/02 → 28/02); nulo sem data ou sem fuso. */
  @ApiProperty({ type: String, nullable: true, example: '2027-11-14' }) endDateMax: string | null;
}

class SitePlannerCreditResponse {
  /** Nulo quando o nome não passa no predicado (Assinatura RN03). */
  @ApiProperty({ type: String, nullable: true, example: 'Prado Assessoria' }) name: string | null;
  showPlannerCredit: boolean;
  /** O Kore ocultou a assinatura (RN06); o motivo não sai da API. */
  hiddenByKore: boolean;
  /** Só o dono muda (manage_planner_credit). */
  canChange: boolean;
}

export class SiteEditorResponse {
  status: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) publishedAt: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) siteUpdatedAt: string | null;
  @ApiProperty({ type: [SitePartnerResponse] }) partners: SitePartnerResponse[];
  @ApiProperty({ type: String, nullable: true, example: '2026-11-14' }) eventDate: string | null;
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty({ type: String, nullable: true }) state: string | null;
  @ApiProperty({ type: String, nullable: true }) timezone: string | null;
  /** Nulo quando o casamento ainda não tem endereço (decisão 196). */
  @ApiProperty({ type: String, nullable: true }) slug: string | null;
  @ApiProperty({ type: String, nullable: true }) contactWhatsapp: string | null;
  @ApiProperty({ type: String, nullable: true }) contactEmail: string | null;
  @ApiProperty({ type: SiteImageRefResponse, nullable: true }) cover: SiteImageRefResponse | null;
  @ApiProperty({ type: SiteEditorAppearanceResponse }) appearance: SiteEditorAppearanceResponse;
  @ApiProperty({ type: [SiteSectionResponse] }) sections: SiteSectionResponse[];
  @ApiProperty({ type: SiteEditableResponse }) editable: SiteEditableResponse;
  @ApiProperty({ type: SitePublicationResponse }) publication: SitePublicationResponse;
  @ApiProperty({ type: SiteSongQuestionResponse }) songQuestion: SiteSongQuestionResponse;
  /** Nulo sem cerimonialista colaboradora: o Switch não aparece (Assinatura RN05). */
  @ApiProperty({ type: SitePlannerCreditResponse, nullable: true })
  plannerCredit: SitePlannerCreditResponse | null;
  /**
   * A preferência do casamento, também sem colaboradora (Assinatura RN05): o
   * aviso C7-6 do Convidar cerimonialista (decisão 277(A)).
   */
  showPlannerCredit: boolean;
  /** O agradecimento do casal; nulo = o texto do Kore (Agradecimento RN07). */
  @ApiProperty({ type: String, nullable: true }) thankYouMessage: string | null;

  static from({ view }: { view: SiteEditorView }): SiteEditorResponse {
    return {
      ...view,
      publishedAt: view.publishedAt?.toISOString() ?? null,
      siteUpdatedAt: view.siteUpdatedAt?.toISOString() ?? null,
    };
  }
}

/** A seção inteira (PUT …/site/sections/{type}); o `content` é validado pelo tipo no caso de uso. */
export class UpdateSiteSectionBody {
  /** "Mostrar a seção no site"; desligar só esconde (Seções RN11). */
  @IsBoolean() enabled: boolean;

  /** De 1 a 80; null só na contagem regressiva (RN02 e RN12). */
  @ApiProperty({ type: String, nullable: true, maxLength: 80 })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  title: string | null;

  /** O conteúdo do tipo (tabela do contrato), validado pelo DTO do tipo (RN12). */
  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  content: Record<string, unknown>;

  /** "Salvar assim" no aviso de chave Pix (Agradecimento RN11); um aviso só por Salvar. */
  @ApiProperty({ required: false })
  @OptionalNotNull()
  @IsBoolean()
  pixKeyWarningConfirmed?: boolean;
}

/** O PATCH …/site: o Editor e o prazo do RSVP apagado pela data nova (RN12). */
export class SiteBasicsResponse extends SiteEditorResponse {
  /** `AAAA-MM-DD`: o prazo vencido que a data nova apagou, para o aviso ao casal; nulo = nada apagado. */
  @ApiProperty({ type: String, nullable: true, example: '2027-02-10' })
  rsvpDeadlineCleared: string | null;

  static override from({ view }: { view: SiteBasicsResult }): SiteBasicsResponse {
    return { ...SiteEditorResponse.from({ view }), rsvpDeadlineCleared: view.rsvpDeadlineCleared };
  }
}

export { SiteSectionResponse };
