import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BillingModule } from '../billing/billing.module';
import { LeadsModule } from '../leads/leads.module';
import { SettingsModule } from '../settings/settings.module';
import { InvitationPricingAdminController, InvitationsAdminController, PublicInvitationPricingController, PublicInvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { Invitation, InvitationSchema } from './schemas/invitation.schema';
import { InvitationRsvp, InvitationRsvpSchema } from './schemas/invitation-rsvp.schema';

/** Invitaciones digitales animadas: editor público, página /i/[slug], confirmaciones, panel del anfitrión y administración. */
@Module({
  imports: [
    BillingModule,
    LeadsModule,
    SettingsModule,
    MongooseModule.forFeature([
      { name: Invitation.name, schema: InvitationSchema },
      { name: InvitationRsvp.name, schema: InvitationRsvpSchema },
    ]),
  ],
  controllers: [PublicInvitationsController, PublicInvitationPricingController, InvitationsAdminController, InvitationPricingAdminController],
  providers: [InvitationsService],
})
export class InvitationsModule {}
