import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Model, Types } from 'mongoose';
import { hashIp } from '../../common/security/ip-hash';
import { AppConfigService } from '../../config/app-config.service';
import { trusted } from '../../database/query-operators';
import { actorOf, type AuthenticatedUser } from '../../security/auth.types';
import { AuditService } from '../audit/audit.service';
import { formatMXN } from '../../common/money/money';
import { BillingService } from '../billing/billing.service';
import type { ContractListItem } from '../billing/contract-view';
import { LeadsService, type RequestContext } from '../leads/leads.service';
import { BusinessSettings, DEFAULT_INVITATION_MONTHLY_CENTS } from '../settings/schemas/business-settings.schema';
import { INVITATION_CONSENT_VERSION } from './invitations.dto';
import type {
  AdminCreateGalaInvitationDto,
  AdminCreateInvitationDto,
  AdminUpdateInvitationDto,
  CreateRsvpDto,
  GalaContentDto,
  InvitationContactDto,
  PublicCreateGalaInvitationDto,
  PublicCreateInvitationDto,
} from './invitations.dto';
import { type GalaContent, galaEventTypeOf, Invitation, type InvitationContent } from './schemas/invitation.schema';
import { InvitationRsvp } from './schemas/invitation-rsvp.schema';

type Doc<T> = T & { _id: Types.ObjectId };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function contentOf(c: InvitationContent) {
  return {
    eventoTitulo: c.eventoTitulo,
    festejado: c.festejado ?? '',
    subtitulo: c.subtitulo ?? '',
    fecha: c.fecha,
    hora: c.hora,
    horaFin: c.horaFin ?? '',
    lugar: c.lugar ?? '',
    direccion: c.direccion ?? '',
    dressCode: c.dressCode ?? '',
    notaExtra: c.notaExtra ?? '',
    colorAcento: c.colorAcento,
    textoBoton: c.textoBoton,
  };
}

function galaContentOf(g: GalaContent) {
  return {
    tipoEvento: g.tipoEvento,
    frasePrevia: g.frasePrevia ?? '',
    nombres: g.nombres,
    subtitulo: g.subtitulo ?? '',
    fecha: g.fecha,
    hora: g.hora,
    eventos: (g.eventos ?? []).map((e) => ({ etiqueta: e.etiqueta ?? '', hora: e.hora ?? '', lugar: e.lugar ?? '', direccion: e.direccion ?? '' })),
    padrinos: g.padrinos ?? '',
    vestimenta: g.vestimenta ?? '',
    versiculo: g.versiculo ?? '',
    numeroDestacado: g.numeroDestacado ?? '',
    iniciales: g.iniciales ?? '',
    colorAcento: g.colorAcento,
    mostrarCuentaRegresiva: g.mostrarCuentaRegresiva !== false,
    textoBoton: g.textoBoton,
  };
}

/** Lo que ve cualquier persona con el enlace. */
function toPublic(i: Doc<Invitation>) {
  if (i.family === 'gala' && i.gala) return { slug: i.slug, family: 'gala' as const, template: i.gala.plantilla, content: galaContentOf(i.gala) };
  return { slug: i.slug, family: 'fiesta' as const, template: i.template!, content: contentOf(i.content!) };
}

/** Plantilla de una invitación (para la bitácora). */
const templateOf = (i: Pick<Invitation, 'family' | 'template' | 'gala'>) => (i.family === 'gala' ? i.gala?.plantilla : i.template);

/** Texto base del enlace: «ana-cumple-30», «valeria-andres-boda». */
const SLUG_EVENT: Record<string, string> = { boda: 'boda', xv: 'xv', bautizo: 'bautizo', presentacion: 'presentacion', cumpleanos: 'cumple' };
const slugBaseOf = (i: { family?: string; content?: { festejado: string; eventoTitulo: string } | null; gala?: { nombres: string; tipoEvento: string } | null }) =>
  i.family === 'gala' && i.gala ? `${i.gala.nombres} ${SLUG_EVENT[i.gala.tipoEvento] ?? ''}` : `${i.content?.festejado ?? ''} ${i.content?.eventoTitulo ?? ''}`;

/** El tipo de evento debe corresponder a la plantilla (sus prefijos coinciden). */
function checkGala(gala: GalaContentDto) {
  if (galaEventTypeOf(gala.plantilla) !== gala.tipoEvento) throw new BadRequestException('El tipo de evento no corresponde a la plantilla.');
}

function toAdmin(i: Doc<Invitation>, rsvps?: { responses: number; attendees: number }, contract: ContractListItem | null = null) {
  return {
    id: i._id.toString(),
    ...toPublic(i),
    status: i.status,
    createdVia: i.createdVia,
    internalNote: i.internalNote ?? null,
    contact: i.contact ? { name: i.contact.name, email: i.contact.email, phone: i.contact.phone } : null,
    reference: i.reference ?? null,
    monthlyCents: i.monthlyCents ?? null,
    /** Renta registrada en Cobranza. */
    contract,
    responses: rsvps?.responses ?? 0,
    attendees: rsvps?.attendees ?? 0,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  };
}

function toRsvp(r: Doc<InvitationRsvp>) {
  return { id: r._id.toString(), name: r.name, attending: r.attending, guests: r.guests, message: r.message ?? '', createdAt: r.createdAt };
}

function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
}

/** Totales de confirmaciones: respuestas y personas que asistirán (cada «sí» cuenta a la persona y sus acompañantes). */
function totals(rsvps: { attending: boolean; guests: number }[]) {
  const going = rsvps.filter((r) => r.attending);
  return {
    responses: rsvps.length,
    attending: going.length,
    declined: rsvps.length - going.length,
    attendees: going.reduce((sum, r) => sum + 1 + r.guests, 0),
  };
}

@Injectable()
export class InvitationsService {
  constructor(
    @InjectModel(Invitation.name) private readonly invitations: Model<Invitation>,
    @InjectModel(InvitationRsvp.name) private readonly rsvps: Model<InvitationRsvp>,
    @InjectModel(BusinessSettings.name) private readonly settings: Model<BusinessSettings>,
    private readonly billing: BillingService,
    private readonly leads: LeadsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ------------------------------------------------------------------ público

  async getPublished(slug: string) {
    const doc = await this.invitations.findOne({ slug, status: 'published' }).lean<Doc<Invitation>>();
    if (!doc) throw new NotFoundException('Invitación no encontrada.');
    return toPublic(doc);
  }

  /**
   * Enlace legible y difícil de adivinar: «ana-cumple-30-k3f9»
   * (o el indicado desde el panel, si está libre).
   */
  private async newSlug(baseText: string, wanted?: string | null, exceptId?: Types.ObjectId): Promise<string> {
    const exists = (slug: string) => this.invitations.exists({ slug, ...(exceptId ? { _id: trusted({ $ne: exceptId }) } : {}) });
    if (wanted) {
      if (await exists(wanted)) throw new ConflictException('Ese enlace ya está ocupado; prueba con otro.');
      return wanted;
    }
    const base = slugify(baseText) || 'invitacion';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = `${base}-${randomBytes(3).toString('hex').slice(0, 4)}`;
      if (!(await exists(candidate))) return candidate;
    }
    throw new ConflictException('No se pudo generar un enlace; inténtalo de nuevo.');
  }

  // ------------------------------------------------------------------ renta

  async pricing(): Promise<{ monthlyCents: number }> {
    const settings = await this.settings.findOne({ key: 'default' }).select({ invitationMonthlyCents: 1 }).lean<Partial<BusinessSettings>>();
    return { monthlyCents: settings?.invitationMonthlyCents ?? DEFAULT_INVITATION_MONTHLY_CENTS };
  }

  async updatePricing(actor: AuthenticatedUser, monthlyCents: number) {
    const before = await this.pricing();
    const updated = await this.settings.findOneAndUpdate({ key: 'default' }, { $set: { invitationMonthlyCents: monthlyCents } }, { returnDocument: 'after', runValidators: true }).lean<Doc<BusinessSettings>>();
    if (!updated) throw new NotFoundException('La configuración no se ha inicializado.');
    await this.audit.record({ action: 'invitation_pricing.updated', entityType: 'settings', entityId: updated._id, actor: actorOf(actor), before, after: { monthlyCents } });
    return { monthlyCents };
  }

  /** Guarda la invitación pedida en el sitio como borrador («por activar») y avisa al equipo. */
  private async request(
    data: Pick<Invitation, 'slug' | 'family'> & Partial<Pick<Invitation, 'template' | 'content' | 'gala'>>,
    contact: InvitationContactDto,
    context: RequestContext,
  ) {
    const hostKey = randomBytes(24).toString('base64url');
    const { monthlyCents } = await this.pricing();
    const doc = await this.invitations.create({
      ...data,
      status: 'draft',
      hostKeyHash: sha256(hostKey),
      createdVia: 'editor',
      contact: { name: contact.name, email: contact.email, phone: contact.phone },
      monthlyCents,
    });
    const event = data.gala ?? data.content!;
    try {
      const { reference } = await this.leads.createFromInvitation(
        {
          name: contact.name,
          email: contact.email,
          phone: contact.phone,
          consentVersion: INVITATION_CONSENT_VERSION,
          message: [
            `Invitación digital: ${'nombres' in event ? event.nombres : `${event.festejado} ${event.eventoTitulo}`.trim()}`,
            `Fecha del evento: ${event.fecha}`,
            `Enlace: /i/${data.slug} (por activar)`,
            `Renta: ${formatMXN(monthlyCents)} al mes, hasta el evento`,
          ].join('\n'),
        },
        context,
      );
      await this.invitations.updateOne({ _id: doc._id }, { $set: { reference } });
      return { slug: data.slug, hostKey, reference };
    } catch (error) {
      await this.invitations.deleteOne({ _id: doc._id });
      throw error;
    }
  }

  /** Alta desde el editor: devuelve el enlace, el folio y la clave del panel del anfitrión (solo esta vez). */
  async createFromEditor(dto: PublicCreateInvitationDto, context: RequestContext) {
    const slug = await this.newSlug(slugBaseOf({ content: dto.content }));
    return this.request({ slug, family: 'fiesta', template: dto.template, content: dto.content }, dto.contact, context);
  }

  /** Alta de una invitación de gala desde el editor (con enlace personalizado opcional). */
  async createGalaFromEditor(dto: PublicCreateGalaInvitationDto, context: RequestContext) {
    checkGala(dto.gala);
    const slug = await this.newSlug(slugBaseOf({ family: 'gala', gala: dto.gala }), dto.slug);
    return this.request({ slug, family: 'gala', gala: dto.gala }, dto.contact, context);
  }

  async rsvp(slug: string, dto: CreateRsvpDto, ip: string | undefined) {
    const invitation = await this.invitations.findOne({ slug, status: 'published' }).select('_id').lean<Doc<Invitation>>();
    if (!invitation) throw new NotFoundException('Invitación no encontrada.');
    await this.rsvps.create({
      invitation: invitation._id,
      name: dto.name,
      attending: dto.attending,
      guests: dto.attending ? dto.guests : 0,
      message: dto.message ?? '',
      ipHash: ip ? hashIp(ip, this.config.get('SESSION_SECRET')) : null,
    });
    return { received: true };
  }

  /** Panel del anfitrión: requiere la clave secreta que se entregó al crear la invitación. */
  async hostView(slug: string, key: string | undefined) {
    const doc = await this.invitations.findOne({ slug }).select('+hostKeyHash').lean<Doc<Invitation>>();
    const expected = doc ? Buffer.from(doc.hostKeyHash, 'hex') : null;
    const given = Buffer.from(sha256(key ?? ''), 'hex');
    if (!doc || !key || !expected || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new ForbiddenException('El enlace del panel no es válido.');
    }
    const list = await this.rsvps.find({ invitation: doc._id }).sort({ createdAt: -1 }).limit(2000).lean<Doc<InvitationRsvp>[]>();
    return { invitation: toPublic(doc), status: doc.status, totals: totals(list), rsvps: list.map(toRsvp) };
  }

  // ------------------------------------------------------------------ panel administrativo

  private async rsvpCounts(ids: Types.ObjectId[]) {
    const rows = await this.rsvps.aggregate<{ _id: Types.ObjectId; responses: number; attendees: number }>([
      { $match: { invitation: trusted({ $in: ids }) } },
      { $group: { _id: '$invitation', responses: { $sum: 1 }, attendees: { $sum: { $cond: ['$attending', { $add: [1, '$guests'] }, 0] } } } },
    ]);
    return new Map(rows.map((r) => [r._id.toString(), r]));
  }

  async list() {
    const docs = await this.invitations.find().sort({ updatedAt: -1 }).limit(500).lean<Doc<Invitation>[]>();
    const ids = docs.map((d) => d._id);
    const [counts, contracts] = await Promise.all([this.rsvpCounts(ids), this.billing.forSources('invitation', ids)]);
    return { items: docs.map((d) => toAdmin(d, counts.get(d._id.toString()), contracts.get(d._id.toString()) ?? null)) };
  }

  async adminDetail(id: string) {
    const doc = await this.invitations.findById(id).lean<Doc<Invitation>>();
    if (!doc) throw new NotFoundException('Invitación no encontrada.');
    const list = await this.rsvps.find({ invitation: doc._id }).sort({ createdAt: -1 }).limit(2000).lean<Doc<InvitationRsvp>[]>();
    return { invitation: toAdmin(doc, totals(list)), totals: totals(list), rsvps: list.map(toRsvp) };
  }

  async create(actor: AuthenticatedUser, dto: AdminCreateInvitationDto) {
    const hostKey = randomBytes(24).toString('base64url');
    const slug = await this.newSlug(slugBaseOf({ content: dto.content }), dto.slug);
    const doc = await this.invitations.create({
      slug,
      family: 'fiesta',
      template: dto.template,
      content: dto.content,
      status: dto.status ?? 'published',
      internalNote: dto.internalNote ?? null,
      hostKeyHash: sha256(hostKey),
      createdVia: 'admin',
    });
    await this.audit.record({ action: 'invitation.created', entityType: 'invitation', entityId: doc._id, actor: actorOf(actor), after: { slug, template: dto.template, status: doc.status } });
    return { invitation: toAdmin(doc.toObject()), hostKey };
  }

  async createGala(actor: AuthenticatedUser, dto: AdminCreateGalaInvitationDto) {
    checkGala(dto.gala);
    const hostKey = randomBytes(24).toString('base64url');
    const slug = await this.newSlug(slugBaseOf({ family: 'gala', gala: dto.gala }), dto.slug);
    const doc = await this.invitations.create({
      slug,
      family: 'gala',
      gala: dto.gala,
      status: dto.status ?? 'published',
      internalNote: dto.internalNote ?? null,
      hostKeyHash: sha256(hostKey),
      createdVia: 'admin',
    });
    await this.audit.record({ action: 'invitation.created', entityType: 'invitation', entityId: doc._id, actor: actorOf(actor), after: { slug, template: dto.gala.plantilla, status: doc.status } });
    return { invitation: toAdmin(doc.toObject()), hostKey };
  }

  async update(actor: AuthenticatedUser, id: string, dto: AdminUpdateInvitationDto) {
    const doc = await this.invitations.findById(id);
    if (!doc) throw new NotFoundException('Invitación no encontrada.');
    const before = { slug: doc.slug, status: doc.status, template: templateOf(doc) };
    const isGala = doc.family === 'gala';
    if ((dto.template || dto.content) && isGala) throw new BadRequestException('Esta invitación es de gala: edita su contenido de gala.');
    if (dto.gala && !isGala) throw new BadRequestException('Esta invitación es de fiesta: edita su contenido de fiesta.');
    if (dto.gala) checkGala(dto.gala);
    if (dto.slug && dto.slug !== doc.slug) doc.slug = await this.newSlug('', dto.slug, doc._id);
    const eventDate = (dto.gala ?? dto.content)?.fecha;
    if (eventDate && eventDate !== (doc.gala ?? doc.content)?.fecha) await this.billing.moveEvent(actor, doc._id, eventDate);
    if (dto.template) doc.template = dto.template;
    if (dto.content) doc.content = dto.content;
    if (dto.gala) doc.gala = dto.gala;
    if (dto.status) doc.status = dto.status;
    if (dto.internalNote !== undefined) doc.internalNote = dto.internalNote;
    await doc.save();
    await this.audit.record({ action: 'invitation.updated', entityType: 'invitation', entityId: doc._id, actor: actorOf(actor), before, after: { slug: doc.slug, status: doc.status, template: templateOf(doc) } });
    return toAdmin(doc.toObject());
  }

  /** Genera una clave nueva para el panel del anfitrión (la anterior deja de funcionar). */
  async resetHostKey(actor: AuthenticatedUser, id: string) {
    const hostKey = randomBytes(24).toString('base64url');
    const doc = await this.invitations.findByIdAndUpdate(id, { $set: { hostKeyHash: sha256(hostKey) } }).lean<Doc<Invitation>>();
    if (!doc) throw new NotFoundException('Invitación no encontrada.');
    await this.audit.record({ action: 'invitation.host_key_reset', entityType: 'invitation', entityId: doc._id, actor: actorOf(actor) });
    return { slug: doc.slug, hostKey };
  }

  async remove(actor: AuthenticatedUser, id: string) {
    const found = await this.invitations.findById(id).select({ _id: 1 }).lean<Doc<Invitation>>();
    const contract = found ? (await this.billing.forSources('invitation', [found._id])).get(id) : undefined;
    if (contract && contract.status !== 'completed') throw new ConflictException(`Tiene una renta vigente (${contract.reference}): cancélala antes de eliminar la invitación.`);
    const doc = await this.invitations.findByIdAndDelete(id).lean<Doc<Invitation>>();
    if (!doc) throw new NotFoundException('Invitación no encontrada.');
    await this.rsvps.deleteMany({ invitation: doc._id });
    await this.audit.record({ action: 'invitation.deleted', entityType: 'invitation', entityId: doc._id, actor: actorOf(actor), before: { slug: doc.slug, template: templateOf(doc) } });
  }
}
