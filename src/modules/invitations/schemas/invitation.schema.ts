import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const INVITATION_STATUSES = ['draft', 'published'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const INVITATION_TEMPLATES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type InvitationTemplateId = (typeof INVITATION_TEMPLATES)[number];

/** Familias de diseños: fiestas (plantillas 1–8) y gala (bodas, XV años, bautizos, presentaciones, cumpleaños de gala). */
export const INVITATION_FAMILIES = ['fiesta', 'gala'] as const;
export type InvitationFamily = (typeof INVITATION_FAMILIES)[number];

export const GALA_EVENT_TYPES = ['boda', 'xv', 'bautizo', 'presentacion', 'cumpleanos'] as const;
export type GalaEventType = (typeof GALA_EVENT_TYPES)[number];

/** Las 25 plantillas de gala (el prefijo es el tipo de evento). Ver el frontend: plantillas/gala/catalog.ts. */
export const GALA_TEMPLATES = [
  'boda-clasica-cuenta-regresiva', 'boda-sobre-que-se-abre', 'boda-esmeralda-y-oro', 'boda-arco-floral-azul', 'boda-editorial-velas',
  'xv-princesa-rosa-tiara', 'xv-noche-estrellada', 'xv-arco-lavanda-mariposas', 'xv-editorial-vino-y-oro', 'xv-sobre-oro-rosa',
  'bautizo-paloma-y-luz', 'bautizo-arco-de-olivo', 'bautizo-clasico-rosa-y-oro', 'bautizo-editorial-azul-marino', 'bautizo-sobre-con-lacre-de-olivo',
  'presentacion-arco-con-alas-de-angel', 'presentacion-luz-y-rosas-lavanda', 'presentacion-clasico-menta-y-oro', 'presentacion-sobre-rosa-y-oro', 'presentacion-editorial-terracota',
  'cumpleanos-art-deco-negro-y-oro', 'cumpleanos-brindis-azul-y-oro', 'cumpleanos-globos-dorados', 'cumpleanos-arco-esmeralda-pastel', 'cumpleanos-sobre-negro-y-plata',
] as const;
export type GalaTemplateSlug = (typeof GALA_TEMPLATES)[number];

/** Tipo de evento de una plantilla de gala (su prefijo). */
export const galaEventTypeOf = (slug: string) => GALA_EVENT_TYPES.find((t) => slug.startsWith(`${t}-`));

export const INVITATION_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/** Textos y datos que cada plantilla animada acomoda a su manera (ver el frontend: plantillas/types.ts). */
@Schema({ _id: false })
export class InvitationContent {
  @Prop({ type: String, required: true, trim: true, maxlength: 80 }) eventoTitulo!: string;
  @Prop({ type: String, trim: true, maxlength: 80, default: '' }) festejado!: string;
  @Prop({ type: String, trim: true, maxlength: 120, default: '' }) subtitulo!: string;
  /** AAAA-MM-DD (día calendario del evento, hora local de México). */
  @Prop({ type: String, required: true }) fecha!: string;
  /** HH:mm */
  @Prop({ type: String, required: true }) hora!: string;
  @Prop({ type: String, default: '' }) horaFin!: string;
  @Prop({ type: String, trim: true, maxlength: 120, default: '' }) lugar!: string;
  @Prop({ type: String, trim: true, maxlength: 160, default: '' }) direccion!: string;
  @Prop({ type: String, trim: true, maxlength: 80, default: '' }) dressCode!: string;
  @Prop({ type: String, trim: true, maxlength: 240, default: '' }) notaExtra!: string;
  @Prop({ type: String, required: true }) colorAcento!: string;
  @Prop({ type: String, required: true, trim: true, maxlength: 40 }) textoBoton!: string;
}

/** Un bloque de evento de una invitación de gala (ceremonia, recepción, misa, cena…). */
@Schema({ _id: false })
export class GalaEvent {
  @Prop({ type: String, trim: true, maxlength: 40, default: '' }) etiqueta!: string;
  /** HH:mm (opcional: «Música en vivo y baile»). */
  @Prop({ type: String, default: '' }) hora!: string;
  @Prop({ type: String, trim: true, maxlength: 100, default: '' }) lugar!: string;
  /** Dirección o ciudad (para «Cómo llegar»). */
  @Prop({ type: String, trim: true, maxlength: 160, default: '' }) direccion!: string;
}
const GalaEventSchema = SchemaFactory.createForClass(GalaEvent);

/** Contenido de una invitación de gala (ver el frontend: plantillas/gala/types.ts). */
@Schema({ _id: false })
export class GalaContent {
  @Prop({ type: String, required: true, enum: GALA_TEMPLATES }) plantilla!: GalaTemplateSlug;
  @Prop({ type: String, required: true, enum: GALA_EVENT_TYPES }) tipoEvento!: GalaEventType;
  @Prop({ type: String, trim: true, maxlength: 60, default: '' }) frasePrevia!: string;
  @Prop({ type: String, required: true, trim: true, maxlength: 60 }) nombres!: string;
  @Prop({ type: String, trim: true, maxlength: 120, default: '' }) subtitulo!: string;
  /** AAAA-MM-DD */
  @Prop({ type: String, required: true }) fecha!: string;
  /** HH:mm: inicio (cuenta regresiva y calendario). */
  @Prop({ type: String, required: true }) hora!: string;
  @Prop({ type: [GalaEventSchema], default: [] }) eventos!: GalaEvent[];
  @Prop({ type: String, trim: true, maxlength: 80, default: '' }) padrinos!: string;
  @Prop({ type: String, trim: true, maxlength: 60, default: '' }) vestimenta!: string;
  @Prop({ type: String, trim: true, maxlength: 140, default: '' }) versiculo!: string;
  @Prop({ type: String, trim: true, maxlength: 6, default: '' }) numeroDestacado!: string;
  @Prop({ type: String, trim: true, maxlength: 6, default: '' }) iniciales!: string;
  @Prop({ type: String, required: true }) colorAcento!: string;
  @Prop({ type: Boolean, default: true }) mostrarCuentaRegresiva!: boolean;
  @Prop({ type: String, required: true, trim: true, maxlength: 40 }) textoBoton!: string;
}
const GalaContentSchema = SchemaFactory.createForClass(GalaContent);

/** Quien pidió la invitación en el sitio (solo lo ve el panel). */
@Schema({ _id: false })
export class InvitationContact {
  @Prop({ type: String, required: true, trim: true, maxlength: 120 }) name!: string;
  @Prop({ type: String, required: true, trim: true, lowercase: true, maxlength: 254 }) email!: string;
  @Prop({ type: String, required: true, trim: true, maxlength: 20 }) phone!: string;
}
const InvitationContactSchema = SchemaFactory.createForClass(InvitationContact);

/**
 * Invitación digital animada: se crea desde el editor del sitio (o el panel) y se ve en /i/[slug].
 * El anfitrión consulta las confirmaciones con una clave secreta (solo se guarda su hash).
 */
@Schema({ collection: 'invitations', timestamps: true })
export class Invitation {
  @Prop({ required: true, unique: true, trim: true, lowercase: true, match: INVITATION_SLUG_PATTERN })
  slug!: string;

  @Prop({ type: String, enum: INVITATION_FAMILIES, default: 'fiesta' })
  family!: InvitationFamily;

  /** Fiestas: plantilla 1–8 y su contenido. */
  @Prop({ type: Number, enum: INVITATION_TEMPLATES, required(this: Invitation) { return this.family !== 'gala'; } })
  template?: InvitationTemplateId;

  @Prop({ type: InvitationContent, required(this: Invitation) { return this.family !== 'gala'; } })
  content?: InvitationContent;

  /** Gala: plantilla y contenido. */
  @Prop({ type: GalaContentSchema, required(this: Invitation) { return this.family === 'gala'; } })
  gala?: GalaContent;

  @Prop({ type: String, required: true, enum: INVITATION_STATUSES, default: 'published' })
  status!: InvitationStatus;

  /** SHA-256 de la clave del panel del anfitrión. */
  @Prop({ type: String, required: true, select: false })
  hostKeyHash!: string;

  @Prop({ type: String, enum: ['editor', 'admin'], default: 'editor' })
  createdVia!: 'editor' | 'admin';

  /** Contacto de quien la pidió; las creadas en el panel no lo traen. */
  @Prop({ type: InvitationContactSchema })
  contact?: InvitationContact;

  /** Folio del prospecto con el que se avisó al equipo. */
  @Prop({ type: String })
  reference?: string;

  /** Renta mensual publicada cuando se pidió, en centavos. */
  @Prop({ type: Number, min: 1 })
  monthlyCents?: number;

  /** Nota interna del panel administrativo. Nunca se publica. */
  @Prop({ type: String, trim: true, maxlength: 300, default: null })
  internalNote!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const InvitationSchema = SchemaFactory.createForClass(Invitation);
InvitationSchema.index({ updatedAt: -1 });
