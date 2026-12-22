import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import { type Model, Types } from 'mongoose';
import { AppConfigService } from '../../config/app-config.service';
import { trusted } from '../../database/query-operators';
import { actorOf, type AuthenticatedUser } from '../../security/auth.types';
import { AuditService } from '../audit/audit.service';
import { Lead } from '../leads/schemas/lead.schema';
import { ORDER_AUDIO_BUCKET, ORDER_PHOTOS_BUCKET, RESERVED_GIFT_SLUGS, SITE_RENDERED_TEMPLATES } from './digital.constants';
import { ProductImagesService } from './product-images.service';
import { DigitalGift } from './schemas/digital-gift.schema';

type Doc<T> = T & { _id: Types.ObjectId };

/** Archivo para responder (foto o canción). */
export interface GiftMediaFile {
  content: Buffer;
  contentType: string;
}

function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Datos públicos de un detalle: textos por clave y rutas (relativas a la API) de sus fotos y canción. */
export function toPublicGift(g: Doc<DigitalGift>) {
  const base = `/digital-gifts/${g.slug}/media`;
  return {
    slug: g.slug,
    template: g.templateSlug,
    fields: Object.fromEntries(g.fields.map((f) => [f.key, f.value])),
    photos: g.photos.map((p) => `${base}/${p.fileId.toString()}`),
    audio: g.audio ? `${base}/${g.audio.fileId.toString()}` : null,
  };
}

/**
 * Detalles digitales publicados (/d/[slug]). Se publican desde un pedido del panel con los datos, las fotos y la
 * canción que mandó el cliente; los archivos no se copian: se sirven desde los buckets del pedido solo mientras el
 * detalle exista.
 */
@Injectable()
export class DigitalGiftsService {
  constructor(
    @InjectModel(DigitalGift.name) private readonly gifts: Model<DigitalGift>,
    @InjectModel(Lead.name) private readonly leads: Model<Lead>,
    private readonly images: ProductImagesService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  urlOf(slug: string): string {
    return `${this.config.get('PUBLIC_APP_URL').replace(/\/+$/, '')}/d/${slug}`;
  }

  // ------------------------------------------------------------------ público

  async getPublic(slug: string) {
    const gift = await this.gifts.findOne({ slug }).lean<Doc<DigitalGift>>();
    if (!gift) throw new NotFoundException('Detalle no encontrado.');
    return toPublicGift(gift);
  }

  /** Foto o canción de un detalle publicado (solo las que el detalle usa). */
  async media(slug: string, fileId: string): Promise<GiftMediaFile> {
    const gift = await this.gifts.findOne({ slug }).lean<Doc<DigitalGift>>();
    if (!gift) throw new NotFoundException('Detalle no encontrado.');
    const photo = gift.photos.find((p) => p.fileId.toString() === fileId);
    if (photo) return { content: await this.images.read(photo.fileId, ORDER_PHOTOS_BUCKET), contentType: photo.contentType };
    if (gift.audio && gift.audio.fileId.toString() === fileId) {
      return { content: await this.images.read(gift.audio.fileId, ORDER_AUDIO_BUCKET), contentType: gift.audio.contentType };
    }
    throw new NotFoundException('Archivo no encontrado.');
  }

  // ------------------------------------------------------------------ panel

  /** Detalle publicado de cada pedido (para la lista del panel). */
  async forOrders(orderIds: Types.ObjectId[]): Promise<Map<string, { slug: string; url: string }>> {
    const list = await this.gifts.find({ order: trusted({ $in: orderIds }) }, { slug: 1, order: 1 }).lean<Doc<DigitalGift>[]>();
    return new Map(list.map((g) => [g.order.toString(), { slug: g.slug, url: this.urlOf(g.slug) }]));
  }

  /**
   * Publica (o vuelve a publicar con los datos actuales del pedido) el detalle de un pedido como /d/[slug].
   * Guarda el enlace como link final del pedido. `wanted` = enlace elegido en el panel (opcional).
   */
  async publish(user: AuthenticatedUser, orderId: Types.ObjectId, wanted?: string | null) {
    const lead = await this.leads.findOne({ _id: orderId, source: 'digital_order' }).lean<Doc<Lead>>();
    const order = lead?.digitalOrder;
    if (!lead || !order) throw new NotFoundException('Pedido no encontrado.');
    if (order.kind !== 'digital_gift' || !(SITE_RENDERED_TEMPLATES as readonly string[]).includes(order.templateSlug)) {
      throw new BadRequestException('Este pedido no es de una plantilla que dibuje el sitio: entrégalo con su link.');
    }
    if (wanted && RESERVED_GIFT_SLUGS.includes(wanted)) throw new BadRequestException('Ese enlace está reservado; prueba con otro.');

    const current = await this.gifts.findOne({ order: lead._id }).lean<Doc<DigitalGift>>();
    const fields = (order.fields ?? []).filter((f) => f.key).map((f) => ({ key: f.key!, value: f.value }));
    const baseText = fields.find((f) => f.key === 'recipientName')?.value ?? fields.find((f) => f.key === 'chatName')?.value ?? '';
    const slug = wanted && wanted !== current?.slug ? await this.newSlug(baseText, wanted) : (current?.slug ?? (await this.newSlug(baseText)));
    const data = {
      slug,
      order: lead._id,
      templateSlug: order.templateSlug,
      fields,
      photos: (order.photos ?? []).map((p) => ({ fileId: p.fileId, contentType: p.contentType, size: p.size })),
      ...(order.audio ? { audio: { fileId: order.audio.fileId, contentType: order.audio.contentType, size: order.audio.size } } : {}),
    };
    if (current) await this.gifts.replaceOne({ _id: current._id }, data);
    else await this.gifts.create(data);

    const url = this.urlOf(slug);
    await this.leads.updateOne({ _id: lead._id }, { $set: { 'digitalOrder.deliveredUrl': url } });
    await this.audit.record({
      action: current ? 'digital_gift.republished' : 'digital_gift.published',
      entityType: 'lead',
      entityId: lead._id,
      actor: actorOf(user),
      before: current ? { slug: current.slug } : null,
      after: { slug, template: order.templateSlug },
    });
    return { slug, url };
  }

  /** Despublica el detalle del pedido (el enlace deja de abrir). Si era el link final, lo quita. */
  async unpublish(user: AuthenticatedUser, orderId: Types.ObjectId): Promise<void> {
    const gift = await this.gifts.findOneAndDelete({ order: orderId }).lean<Doc<DigitalGift>>();
    if (!gift) throw new NotFoundException('Este pedido no tiene un detalle publicado.');
    await this.leads.updateOne({ _id: orderId, 'digitalOrder.deliveredUrl': this.urlOf(gift.slug) }, { $unset: { 'digitalOrder.deliveredUrl': 1 } });
    await this.audit.record({
      action: 'digital_gift.unpublished',
      entityType: 'lead',
      entityId: orderId,
      actor: actorOf(user),
      before: { slug: gift.slug },
      after: null,
    });
  }

  /** Enlace legible y difícil de adivinar: «para-camila-k3f9» (o el indicado en el panel, si está libre). */
  private async newSlug(baseText: string, wanted?: string | null): Promise<string> {
    if (wanted) {
      if (await this.gifts.exists({ slug: wanted })) throw new ConflictException('Ese enlace ya está ocupado; prueba con otro.');
      return wanted;
    }
    const name = slugify(baseText);
    const base = name ? `para-${name}` : 'para-ti';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = `${base}-${randomBytes(3).toString('hex').slice(0, 4)}`;
      if (!(await this.gifts.exists({ slug: candidate }))) return candidate;
    }
    throw new ConflictException('No se pudo generar un enlace; inténtalo de nuevo.');
  }
}
