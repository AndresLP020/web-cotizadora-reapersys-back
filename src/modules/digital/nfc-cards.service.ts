import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type Model, Types } from 'mongoose';
import { AppConfigService } from '../../config/app-config.service';
import { trusted } from '../../database/query-operators';
import { actorOf, type AuthenticatedUser } from '../../security/auth.types';
import { AuditService } from '../audit/audit.service';
import { Lead } from '../leads/schemas/lead.schema';
import { NFC_CARD_PHOTOS_BUCKET, ORDER_PHOTOS_BUCKET, RESERVED_CARD_SLUGS } from './digital.constants';
import { slugify } from './digital.service';
import { sniffImageType } from './link-preview';
import { isSiteNfcDesign, type NfcPhotoSlot, parseCardContent, parsePhotoSlots } from './nfc-card.content';
import { validateCardFiles } from './order-files';
import { ProductImagesService, type UploadedImage } from './product-images.service';
import { NfcCard, type NfcCardPhoto } from './schemas/nfc-card.schema';

type Doc<T> = T & { _id: Types.ObjectId };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const newKey = () => randomBytes(24).toString('base64url');

export interface CardFile {
  content: Buffer;
  contentType: string;
}

/** Resumen de la tarjeta de un pedido para el panel. */
export interface CardSummary {
  slug: string;
  url: string;
  chipUrl: string;
  status: NfcCard['status'];
  visits: { nfc: number; link: number; lastAt: Date | null };
  content: NfcCard['content'];
  updatedAt: Date;
}

function toPublic(card: Doc<NfcCard>) {
  const base = `/nfc-cards/${card.slug}/files`;
  return {
    slug: card.slug,
    design: card.design,
    content: card.content,
    photos: Object.fromEntries(card.photos.map((p) => [p.slot, `${base}/${p.fileId.toString()}`])),
    shareImage: card.shareImage ? `${base}/${card.shareImage.fileId.toString()}` : null,
  };
}

/**
 * Tarjetas NFC publicadas (/t/[slug]). Se publican desde un pedido del panel; después el cliente cambia sus datos con su
 * enlace privado, sin regrabar el chip ni reimprimir.
 */
@Injectable()
export class NfcCardsService {
  constructor(
    @InjectModel(NfcCard.name) private readonly cards: Model<NfcCard>,
    @InjectModel(Lead.name) private readonly leads: Model<Lead>,
    private readonly images: ProductImagesService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  private urlOf(slug: string): string {
    return `${this.config.get('PUBLIC_APP_URL').replace(/\/+$/, '')}/t/${slug}`;
  }

  // ------------------------------------------------------------------ público

  async getPublic(slug: string) {
    return toPublic(await this.findPublished(slug));
  }

  /** Foto o imagen para compartir de una tarjeta publicada (solo las que usa). */
  async file(slug: string, fileId: string): Promise<CardFile> {
    const card = await this.findPublished(slug);
    const found = [...card.photos, ...(card.shareImage ? [card.shareImage] : [])].find((f) => f.fileId.toString() === fileId);
    if (!found) throw new NotFoundException('Archivo no encontrado.');
    return { content: await this.images.read(found.fileId, NFC_CARD_PHOTOS_BUCKET), contentType: found.contentType };
  }

  /** Suma una visita: toque de la tarjeta (nfc) o apertura por enlace. No guarda datos de quien la abre. */
  async visit(slug: string, source: 'nfc' | 'link'): Promise<void> {
    // timestamps: false → una visita no cuenta como edición de la tarjeta.
    await this.cards.updateOne({ slug, status: 'published' }, { $inc: { [`visits.${source}`]: 1 }, $set: { 'visits.lastAt': new Date() } }, { timestamps: false });
  }

  // ------------------------------------------------------------------ edición con el enlace privado

  async getForEdit(slug: string, key: string | undefined) {
    const card = await this.authorize(slug, key);
    return { ...toPublic(card), status: card.status, visits: { nfc: card.visits.nfc, link: card.visits.link } };
  }

  /**
   * Guarda los datos que cambió el cliente. `keep` = espacios cuya foto se conserva; `photoSlots` = espacio de cada
   * archivo nuevo, en orden. Las fotos que ya no se usan se borran.
   */
  async edit(slug: string, key: string | undefined, dto: { content: unknown; keep: string[]; photoSlots: string[] }, files: UploadedImage[], share: UploadedImage | undefined) {
    const card = await this.authorize(slug, key);
    const content = parseCardContent(card.design, dto.content);
    const slots = parsePhotoSlots(card.design, dto.photoSlots, files.length);
    const kept = card.photos.filter((p) => dto.keep.includes(p.slot) && !slots.includes(p.slot));
    const types = validateCardFiles(files, slots);
    const shareType = this.shareType(share);
    const added: Types.ObjectId[] = [];
    try {
      const photos = await this.storePhotos(slug, files.map((f, i) => ({ slot: slots[i]!, content: f.buffer, contentType: types[i]! })), added);
      const shareImage = share && shareType ? await this.images.store(share.buffer, shareType, `${slug}-compartir`, NFC_CARD_PHOTOS_BUCKET) : undefined;
      if (shareImage) added.push(shareImage.fileId);
      const updated = await this.cards
        .findByIdAndUpdate(card._id, { $set: { content, photos: [...kept, ...photos], ...(shareImage ? { shareImage } : {}) } }, { returnDocument: 'after', runValidators: true })
        .lean<Doc<NfcCard>>();
      if (!updated) throw new NotFoundException('Tarjeta no encontrada.');
      await this.removeUnused(card, updated);
      return toPublic(updated);
    } catch (error) {
      await this.images.remove(added, NFC_CARD_PHOTOS_BUCKET);
      throw error;
    }
  }

  // ------------------------------------------------------------------ panel

  async forOrders(orderIds: Types.ObjectId[]): Promise<Map<string, CardSummary>> {
    const list = await this.cards.find({ order: trusted({ $in: orderIds }) }).lean<Doc<NfcCard>[]>();
    return new Map(
      list.map((c) => {
        const url = this.urlOf(c.slug);
        return [
          c.order.toString(),
          { slug: c.slug, url, chipUrl: `${url}?nfc`, status: c.status, visits: { nfc: c.visits.nfc, link: c.visits.link, lastAt: c.visits.lastAt ?? null }, content: c.content, updatedAt: c.updatedAt },
        ];
      }),
    );
  }

  /**
   * Publica la tarjeta de un pedido como /t/[slug] y guarda el enlace como link final. La primera vez entrega también la
   * clave de edición (solo se muestra una vez). Si estaba en pausa, la reactiva con lo último que guardó el cliente.
   */
  async publish(user: AuthenticatedUser, orderId: Types.ObjectId, wanted: string | null | undefined, share: UploadedImage | undefined) {
    const lead = await this.leads.findOne({ _id: orderId, source: 'digital_order' }).lean<Doc<Lead>>();
    const order = lead?.digitalOrder;
    if (!lead || !order) throw new NotFoundException('Pedido no encontrado.');
    if (order.kind !== 'nfc_card' || !order.card || !isSiteNfcDesign(order.templateSlug)) {
      throw new BadRequestException('Este pedido no es de un diseño que dibuje el sitio: entrégalo con su link.');
    }
    const current = await this.cards.findOne({ order: lead._id }).lean<Doc<NfcCard>>();
    if (current) {
      if (wanted && wanted !== current.slug) throw new BadRequestException('El enlace de esta tarjeta ya está en su chip y no se puede cambiar.');
      await this.cards.updateOne({ _id: current._id }, { $set: { status: 'published' } });
      await this.finish(user, lead._id, current.slug, 'nfc_card.republished');
      return { slug: current.slug, url: this.urlOf(current.slug), editKey: null };
    }

    const content = parseCardContent(order.templateSlug, order.card);
    const shareType = this.shareType(share);
    const slug = await this.newSlug(content.nombreNegocio, wanted);
    const editKey = newKey();
    const added: Types.ObjectId[] = [];
    try {
      // Copia propia de las fotos: el cliente puede cambiarlas sin tocar las de su pedido.
      const sources = await Promise.all(
        (order.photos ?? []).filter((p) => p.slot).map(async (p) => ({ slot: p.slot as NfcPhotoSlot, contentType: p.contentType, content: await this.images.read(p.fileId, ORDER_PHOTOS_BUCKET) })),
      );
      const photos = await this.storePhotos(slug, sources, added);
      const shareImage = share && shareType ? await this.images.store(share.buffer, shareType, `${slug}-compartir`, NFC_CARD_PHOTOS_BUCKET) : undefined;
      if (shareImage) added.push(shareImage.fileId);
      await this.cards.create({ slug, order: lead._id, design: order.templateSlug, content, photos, ...(shareImage ? { shareImage } : {}), editKeyHash: sha256(editKey), status: 'published' });
    } catch (error) {
      await this.images.remove(added, NFC_CARD_PHOTOS_BUCKET);
      if ((error as { code?: number }).code === 11000) throw new ConflictException('Ese enlace ya está ocupado; prueba con otro.');
      throw error;
    }
    await this.finish(user, lead._id, slug, 'nfc_card.published');
    return { slug, url: this.urlOf(slug), editKey };
  }

  /** Pausa la tarjeta: su página deja de abrir, pero conserva su enlace, sus datos y sus visitas. */
  async pause(user: AuthenticatedUser, orderId: Types.ObjectId): Promise<void> {
    const card = await this.cards.findOneAndUpdate({ order: orderId, status: 'published' }, { $set: { status: 'paused' } }).lean<Doc<NfcCard>>();
    if (!card) throw new NotFoundException('Este pedido no tiene una tarjeta publicada.');
    await this.audit.record({ action: 'nfc_card.paused', entityType: 'lead', entityId: orderId, actor: actorOf(user), after: { slug: card.slug } });
  }

  /** Clave nueva para el enlace de edición; el anterior deja de funcionar. */
  async resetKey(user: AuthenticatedUser, orderId: Types.ObjectId) {
    const editKey = newKey();
    const card = await this.cards.findOneAndUpdate({ order: orderId }, { $set: { editKeyHash: sha256(editKey) } }).lean<Doc<NfcCard>>();
    if (!card) throw new NotFoundException('Este pedido no tiene una tarjeta publicada.');
    await this.audit.record({ action: 'nfc_card.key_reset', entityType: 'lead', entityId: orderId, actor: actorOf(user), after: { slug: card.slug } });
    return { slug: card.slug, editKey };
  }

  // ------------------------------------------------------------------ internos

  private async findPublished(slug: string): Promise<Doc<NfcCard>> {
    const card = await this.cards.findOne({ slug, status: 'published' }).lean<Doc<NfcCard>>();
    if (!card) throw new NotFoundException('Tarjeta no encontrada.');
    return card;
  }

  private async authorize(slug: string, key: string | undefined): Promise<Doc<NfcCard>> {
    const card = await this.cards.findOne({ slug }).select('+editKeyHash').lean<Doc<NfcCard>>();
    const expected = Buffer.from(card?.editKeyHash ?? '', 'hex');
    const given = Buffer.from(sha256(key ?? ''), 'hex');
    if (!card || !key || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new ForbiddenException('El enlace de edición no es válido.');
    }
    return card;
  }

  private shareType(file: UploadedImage | undefined): string | null {
    if (!file) return null;
    const type = sniffImageType(file.buffer);
    if (file.size > 3_000_000 || (type !== 'image/png' && type !== 'image/jpeg')) throw new BadRequestException('La imagen para compartir no es válida.');
    return type;
  }

  private async storePhotos(slug: string, files: { slot: NfcPhotoSlot; content: Buffer; contentType: string }[], added: Types.ObjectId[]): Promise<NfcCardPhoto[]> {
    const photos: NfcCardPhoto[] = [];
    for (const file of files) {
      const stored = await this.images.store(file.content, file.contentType, `${slug}-${file.slot}`, NFC_CARD_PHOTOS_BUCKET);
      added.push(stored.fileId);
      photos.push({ slot: file.slot, fileId: stored.fileId, contentType: file.contentType });
    }
    return photos;
  }

  private async removeUnused(before: Doc<NfcCard>, after: Doc<NfcCard>) {
    const files = (c: Doc<NfcCard>) => [...c.photos.map((p) => p.fileId), ...(c.shareImage ? [c.shareImage.fileId] : [])];
    const used = new Set(files(after).map(String));
    await this.images.remove(files(before).filter((id) => !used.has(String(id))), NFC_CARD_PHOTOS_BUCKET);
  }

  private async finish(user: AuthenticatedUser, orderId: Types.ObjectId, slug: string, action: string) {
    await this.leads.updateOne({ _id: orderId }, { $set: { 'digitalOrder.deliveredUrl': this.urlOf(slug) } });
    await this.audit.record({ action, entityType: 'lead', entityId: orderId, actor: actorOf(user), after: { slug } });
  }

  /** Enlace corto para el chip: «tacos-el-guero» (con un número si ya existe) o el indicado en el panel. */
  private async newSlug(name: string, wanted: string | null | undefined): Promise<string> {
    const taken = async (slug: string) => RESERVED_CARD_SLUGS.includes(slug) || Boolean(await this.cards.exists({ slug }));
    if (wanted) {
      if (await taken(wanted)) throw new ConflictException('Ese enlace ya está ocupado; prueba con otro.');
      return wanted;
    }
    const base = slugify(name, 'tarjeta').slice(0, 40).replace(/-+$/, '').padEnd(3, 'x');
    for (let n = 1; n < 50; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (!(await taken(candidate))) return candidate;
    }
    return `${base}-${randomBytes(3).toString('hex')}`;
  }
}
