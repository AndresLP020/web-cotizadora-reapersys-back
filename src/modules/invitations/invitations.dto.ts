import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsDefined, IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import {
  GALA_EVENT_TYPES,
  GALA_TEMPLATES,
  type GalaEventType,
  type GalaTemplateSlug,
  INVITATION_SLUG_PATTERN,
  INVITATION_STATUSES,
  INVITATION_TEMPLATES,
  type InvitationStatus,
  type InvitationTemplateId,
} from './schemas/invitation.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Conserva los saltos de línea (los títulos los usan) pero quita espacios sobrantes y caracteres de control. */
const clean = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex -- se eliminan a propósito los caracteres de control (salvo \n)
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
        .split('\n')
        .map((l) => l.trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : value;

const FECHA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

export class InvitationContentDto {
  @Transform(clean) @IsString() @Length(1, 80, { message: 'El título debe tener entre 1 y 80 caracteres.' }) eventoTitulo!: string;
  @Transform(clean) @IsString() @MaxLength(80) festejado!: string;
  @Transform(clean) @IsString() @MaxLength(120) subtitulo!: string;
  @Matches(FECHA, { message: 'Fecha inválida (AAAA-MM-DD).' }) fecha!: string;
  @Matches(HORA, { message: 'Hora inválida (HH:mm).' }) hora!: string;
  @ValidateIf((_, v) => v !== '') @Matches(HORA, { message: 'Hora de término inválida (HH:mm).' }) horaFin!: string;
  @Transform(clean) @IsString() @MaxLength(120) lugar!: string;
  @Transform(clean) @IsString() @MaxLength(160) direccion!: string;
  @Transform(clean) @IsString() @MaxLength(80) dressCode!: string;
  @Transform(clean) @IsString() @MaxLength(240) notaExtra!: string;
  @Matches(HEX, { message: 'Color inválido (#RRGGBB).' }) colorAcento!: string;
  @Transform(trim) @IsString() @Length(1, 40, { message: 'El texto del botón debe tener entre 1 y 40 caracteres.' }) textoBoton!: string;
}

export class GalaEventDto {
  @Transform(clean) @IsString() @MaxLength(40) etiqueta!: string;
  @ValidateIf((_, v) => v !== '') @Matches(HORA, { message: 'Hora del evento inválida (HH:mm).' }) hora!: string;
  @Transform(clean) @IsString() @MaxLength(100) lugar!: string;
  @Transform(clean) @IsString() @MaxLength(160) direccion!: string;
}

/** Contenido de una invitación de gala (25 plantillas: bodas, XV años, bautizos, presentaciones y cumpleaños de gala). */
export class GalaContentDto {
  @IsIn(GALA_TEMPLATES, { message: 'Plantilla inválida.' }) plantilla!: GalaTemplateSlug;
  @IsIn(GALA_EVENT_TYPES, { message: 'Tipo de evento inválido.' }) tipoEvento!: GalaEventType;
  @Transform(clean) @IsString() @MaxLength(60) frasePrevia!: string;
  @Transform(clean) @IsString() @Length(1, 60, { message: 'Escribe el nombre (o los nombres) de la invitación.' }) nombres!: string;
  @Transform(clean) @IsString() @MaxLength(120) subtitulo!: string;
  @Matches(FECHA, { message: 'Fecha inválida (AAAA-MM-DD).' }) fecha!: string;
  @Matches(HORA, { message: 'Hora inválida (HH:mm).' }) hora!: string;
  @IsArray() @ArrayMinSize(1, { message: 'Agrega al menos un evento.' }) @ArrayMaxSize(2, { message: 'Máximo 2 eventos.' })
  @ValidateNested({ each: true }) @Type(() => GalaEventDto) eventos!: GalaEventDto[];
  @Transform(clean) @IsString() @MaxLength(80) padrinos!: string;
  @Transform(clean) @IsString() @MaxLength(60) vestimenta!: string;
  @Transform(clean) @IsString() @MaxLength(140) versiculo!: string;
  @Transform(trim) @IsString() @MaxLength(6) numeroDestacado!: string;
  @Transform(trim) @IsString() @MaxLength(6) iniciales!: string;
  @Matches(HEX, { message: 'Color inválido (#RRGGBB).' }) colorAcento!: string;
  @IsBoolean() mostrarCuentaRegresiva!: boolean;
  @Transform(trim) @IsString() @Length(1, 40, { message: 'El texto del botón debe tener entre 1 y 40 caracteres.' }) textoBoton!: string;
}

const slugField = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() || null : value);

/** Alta de una invitación de gala desde el editor público (el enlace personalizado es opcional). */
export class CreateGalaInvitationDto {
  @IsDefined({ message: 'Faltan los datos de la invitación.' }) @ValidateNested() @Type(() => GalaContentDto) gala!: GalaContentDto;

  @IsOptional()
  @Transform(slugField)
  @ValidateIf((_, v) => v !== null)
  @Length(3, 60, { message: 'El enlace debe tener entre 3 y 60 caracteres.' })
  @Matches(INVITATION_SLUG_PATTERN, { message: 'El enlace solo admite minúsculas, números y guiones.' })
  slug?: string | null;
}

/** Alta desde el editor público. */
export class CreateInvitationDto {
  @Type(() => Number) @IsIn(INVITATION_TEMPLATES, { message: 'Plantilla inválida.' }) template!: InvitationTemplateId;
  @IsDefined({ message: 'Faltan los datos de la invitación.' }) @ValidateNested() @Type(() => InvitationContentDto) content!: InvitationContentDto;
}

export const INVITATION_CONSENT_VERSION = 'invitacion-2026-12';

/** Contacto de quien pide la invitación en el sitio: se necesita para cobrar su renta y activarla. */
export class InvitationContactDto {
  @Transform(trim) @IsString() @Length(2, 120, { message: 'Escribe tu nombre (2 a 120 caracteres).' }) name!: string;
  @Transform(trim) @IsEmail({}, { message: 'El correo electrónico no es válido.' }) @MaxLength(254) email!: string;
  @Transform(trim) @Matches(/^\+?[\d\s-]{10,20}$/, { message: 'El WhatsApp no es válido.' }) phone!: string;
  @IsBoolean() @Equals(true, { message: 'Se requiere tu autorización para atender tu invitación.' }) consent!: boolean;
  /** Campo trampa para bots: debe llegar vacío. */
  @IsOptional() @IsString() @MaxLength(0, { message: 'Solicitud inválida.' }) website?: string;
}

export class PublicCreateInvitationDto extends CreateInvitationDto {
  @IsDefined({ message: 'Faltan tus datos de contacto.' }) @ValidateNested() @Type(() => InvitationContactDto) contact!: InvitationContactDto;
}

export class PublicCreateGalaInvitationDto extends CreateGalaInvitationDto {
  @IsDefined({ message: 'Faltan tus datos de contacto.' }) @ValidateNested() @Type(() => InvitationContactDto) contact!: InvitationContactDto;
}

export class InvitationPricingDto {
  @IsInt({ message: 'La renta debe estar en centavos enteros.' }) @Min(100) @Max(10_000_000) monthlyCents!: number;
}

/** Alta o edición desde el panel administrativo. */
export class AdminCreateInvitationDto extends CreateInvitationDto {
  @IsOptional()
  @Transform(slugField)
  @ValidateIf((_, v) => v !== null)
  @Matches(INVITATION_SLUG_PATTERN, { message: 'El enlace solo admite minúsculas, números y guiones.' })
  slug?: string | null;

  @IsOptional() @IsIn(INVITATION_STATUSES) status?: InvitationStatus;
  @IsOptional() @Transform(trim) @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(300) internalNote?: string | null;
}

export class AdminCreateGalaInvitationDto extends CreateGalaInvitationDto {
  @IsOptional() @IsIn(INVITATION_STATUSES) status?: InvitationStatus;
  @IsOptional() @Transform(trim) @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(300) internalNote?: string | null;
}

export class AdminUpdateInvitationDto extends PartialType(AdminCreateInvitationDto) {
  /** Contenido de gala (solo para invitaciones de gala). */
  @IsOptional() @ValidateNested() @Type(() => GalaContentDto) gala?: GalaContentDto;
}

export class CreateRsvpDto {
  @Transform(trim) @IsString() @Length(2, 80, { message: 'Escribe tu nombre.' }) name!: string;
  @IsBoolean() attending!: boolean;
  @Type(() => Number) @IsInt() @Min(0) @Max(20) guests!: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) message?: string;
  /** Campo trampa para bots: debe llegar vacío. */
  @IsOptional() @IsString() @MaxLength(0, { message: 'Solicitud inválida.' }) website?: string;
}

export class InvitationSlugParam {
  @Matches(INVITATION_SLUG_PATTERN, { message: 'Invitación no encontrada.' })
  slug!: string;
}
