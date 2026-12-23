import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import { NFC_PHOTO_SLOTS, type NfcCardContent, type NfcPhotoSlot, SITE_RENDERED_NFC_DESIGNS, type SiteNfcDesign } from '../nfc-card.content';
import { GIFT_SLUG_PATTERN } from '../digital.constants';
import { StoredImage, StoredImageSchema } from './link-preview.schema';

export const NFC_CARD_STATUSES = ['published', 'paused'] as const;
export type NfcCardStatus = (typeof NFC_CARD_STATUSES)[number];

@Schema({ _id: false })
export class NfcCardPhoto {
  @Prop({ type: String, required: true, enum: NFC_PHOTO_SLOTS })
  slot!: NfcPhotoSlot;

  @Prop({ type: Types.ObjectId, required: true })
  fileId!: Types.ObjectId;

  @Prop({ required: true, maxlength: 40 })
  contentType!: string;
}

/** Visitas de la página: toques de la tarjeta (chip NFC) y aperturas por enlace. */
@Schema({ _id: false })
export class NfcCardVisits {
  @Prop({ default: 0, min: 0 }) nfc!: number;
  @Prop({ default: 0, min: 0 }) link!: number;
  @Prop() lastAt?: Date;
}

/**
 * Tarjeta NFC publicada (página /t/[slug]). La crea el equipo desde «Pedidos digitales»; el cliente la edita con su
 * enlace privado. El slug queda grabado en el chip: no cambia nunca, y despublicar solo la pausa.
 */
@Schema({ collection: 'nfc_cards', timestamps: true })
export class NfcCard {
  @Prop({ required: true, unique: true, trim: true, lowercase: true, match: GIFT_SLUG_PATTERN })
  slug!: string;

  /** Pedido del que sale (colección leads). Un pedido publica una sola tarjeta. */
  @Prop({ type: Types.ObjectId, required: true, unique: true })
  order!: Types.ObjectId;

  @Prop({ type: String, required: true, enum: SITE_RENDERED_NFC_DESIGNS })
  design!: SiteNfcDesign;

  /** Contenido ya validado por parseCardContent. */
  @Prop({ type: mongoose.Schema.Types.Mixed, required: true })
  content!: NfcCardContent;

  @Prop({ type: [SchemaFactory.createForClass(NfcCardPhoto)], default: [] })
  photos!: NfcCardPhoto[];

  /** Imagen para compartir (1200×630, el frente de la tarjeta), generada por el navegador al publicar o guardar. */
  @Prop({ type: StoredImageSchema })
  shareImage?: StoredImage;

  /** SHA-256 de la clave del enlace de edición. */
  @Prop({ required: true, select: false })
  editKeyHash!: string;

  @Prop({ type: String, required: true, enum: NFC_CARD_STATUSES, default: 'published' })
  status!: NfcCardStatus;

  @Prop({ type: SchemaFactory.createForClass(NfcCardVisits), default: () => ({ nfc: 0, link: 0 }) })
  visits!: NfcCardVisits;

  createdAt!: Date;
  updatedAt!: Date;
}

export type NfcCardDocument = HydratedDocument<NfcCard>;
export const NfcCardSchema = SchemaFactory.createForClass(NfcCard);
