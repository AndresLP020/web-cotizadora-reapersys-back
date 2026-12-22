import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, Types } from 'mongoose';
import { GIFT_SLUG_PATTERN } from '../digital.constants';

/** Dato del detalle (mismas claves que el pedido: recipientName, phrases…). */
@Schema({ _id: false })
export class GiftField {
  @Prop({ required: true, trim: true, maxlength: 40 })
  key!: string;

  @Prop({ required: true, maxlength: 1000 })
  value!: string;
}

/** Foto o canción del pedido (GridFS, buckets privados de pedidos): se sirve solo mientras el detalle está publicado. */
@Schema({ _id: false })
export class GiftMedia {
  @Prop({ type: Types.ObjectId, required: true })
  fileId!: Types.ObjectId;

  @Prop({ required: true, maxlength: 40 })
  contentType!: string;

  @Prop({ required: true, min: 0 })
  size!: number;
}
const GiftMediaSchema = SchemaFactory.createForClass(GiftMedia);

/**
 * Detalle digital publicado (página /d/[slug]). Lo crea el equipo desde «Pedidos digitales» con los datos que el
 * cliente llenó al pedirlo; al despublicarlo se borra (el pedido, sus fotos y su canción se conservan).
 */
@Schema({ collection: 'digital_gifts', timestamps: true })
export class DigitalGift {
  @Prop({ required: true, unique: true, trim: true, lowercase: true, match: GIFT_SLUG_PATTERN })
  slug!: string;

  /** Pedido del que sale (colección leads). Un pedido publica un solo detalle. */
  @Prop({ type: Types.ObjectId, required: true, unique: true })
  order!: Types.ObjectId;

  /** Plantilla (= diseño que dibuja el sitio). */
  @Prop({ required: true, trim: true, maxlength: 80 })
  templateSlug!: string;

  @Prop({ type: [SchemaFactory.createForClass(GiftField)], default: [] })
  fields!: GiftField[];

  @Prop({ type: [GiftMediaSchema], default: [] })
  photos!: GiftMedia[];

  @Prop({ type: GiftMediaSchema })
  audio?: GiftMedia;

  createdAt!: Date;
  updatedAt!: Date;
}

export type DigitalGiftDocument = HydratedDocument<DigitalGift>;
export const DigitalGiftSchema = SchemaFactory.createForClass(DigitalGift);
