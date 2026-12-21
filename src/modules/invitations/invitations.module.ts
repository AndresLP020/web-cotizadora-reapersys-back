import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { InvitationsAdminController, PublicInvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { Invitation, InvitationSchema } from './schemas/invitation.schema';
import { InvitationRsvp, InvitationRsvpSchema } from './schemas/invitation-rsvp.schema';

/** Invitaciones digitales animadas: editor público, página /i/[slug], confirmaciones, panel del anfitrión y administración. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Invitation.name, schema: InvitationSchema },
      { name: InvitationRsvp.name, schema: InvitationRsvpSchema },
    ]),
  ],
  controllers: [PublicInvitationsController, InvitationsAdminController],
  providers: [InvitationsService],
})
export class InvitationsModule {}
