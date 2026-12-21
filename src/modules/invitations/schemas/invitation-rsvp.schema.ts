import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

/** Confirmación de asistencia a una invitación. */
@Schema({ collection: 'invitation_rsvps', timestamps: { createdAt: true, updatedAt: false } })
export class InvitationRsvp {
  @Prop({ type: Types.ObjectId, required: true, index: true }) invitation!: Types.ObjectId;
  @Prop({ type: String, required: true, trim: true, maxlength: 80 }) name!: string;
  /** Sí voy / no puedo. */
  @Prop({ type: Boolean, required: true }) attending!: boolean;
  /** Acompañantes además de la persona que confirma. */
  @Prop({ type: Number, required: true, min: 0, max: 20, default: 0 }) guests!: number;
  @Prop({ type: String, trim: true, maxlength: 500, default: '' }) message!: string;
  /** Hash de la IP (para limitar abusos sin guardar la IP). */
  @Prop({ type: String, default: null }) ipHash!: string | null;

  createdAt!: Date;
}

export const InvitationRsvpSchema = SchemaFactory.createForClass(InvitationRsvp);
InvitationRsvpSchema.index({ invitation: 1, createdAt: -1 });
