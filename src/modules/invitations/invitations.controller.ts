import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiOperation, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AdminRoute, CurrentUser, RequirePermissions } from '../../security/admin.guard';
import type { AuthenticatedUser } from '../../security/auth.types';
import { IdParam } from '../admin/admin.dto';
import {
  AdminCreateGalaInvitationDto,
  AdminCreateInvitationDto,
  AdminUpdateInvitationDto,
  CreateRsvpDto,
  InvitationPricingDto,
  InvitationSlugParam,
  PublicCreateGalaInvitationDto,
  PublicCreateInvitationDto,
} from './invitations.dto';
import { InvitationsService } from './invitations.service';

/** Cabecera con la clave del panel del anfitrión (no va en la URL de la API para que no quede en registros). */
export const HOST_KEY_HEADER = 'x-host-key';

@ApiTags('Público')
@Controller('invitations')
export class PublicInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  // Límite por IP: 5 invitaciones cada 10 minutos.
  @Throttle({ default: { limit: 5, ttl: 10 * 60 * 1000 } })
  @ApiOperation({ summary: 'Pide una invitación desde el editor: queda por activar hasta confirmar el pago; devuelve su enlace, folio y la clave del panel del anfitrión (solo esta vez).' })
  @ApiCreatedResponse({ description: '{ slug, hostKey, reference }' })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas solicitudes desde la misma IP.' })
  create(@Body() dto: PublicCreateInvitationDto, @Req() req: Request) {
    return this.invitations.createFromEditor(dto, { ip: req.ip, userAgent: req.get('user-agent') });
  }

  @Post('gala')
  @HttpCode(HttpStatus.CREATED)
  // Mismo límite que las de fiesta: 5 invitaciones cada 10 minutos por IP.
  @Throttle({ default: { limit: 5, ttl: 10 * 60 * 1000 } })
  @ApiOperation({ summary: 'Pide una invitación de gala desde el editor (por activar); devuelve su enlace, folio y la clave del panel del anfitrión (solo esta vez).' })
  @ApiCreatedResponse({ description: '{ slug, hostKey, reference }' })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas solicitudes desde la misma IP.' })
  createGala(@Body() dto: PublicCreateGalaInvitationDto, @Req() req: Request) {
    return this.invitations.createGalaFromEditor(dto, { ip: req.ip, userAgent: req.get('user-agent') });
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Invitación publicada (página /i/[slug]).' })
  get(@Param() { slug }: InvitationSlugParam) {
    return this.invitations.getPublished(slug);
  }

  @Post(':slug/rsvp')
  @HttpCode(HttpStatus.CREATED)
  // Límite por IP: 10 confirmaciones cada 10 minutos.
  @Throttle({ default: { limit: 10, ttl: 10 * 60 * 1000 } })
  @ApiOperation({ summary: 'Confirma (o declina) la asistencia a una invitación.' })
  rsvp(@Param() { slug }: InvitationSlugParam, @Body() dto: CreateRsvpDto, @Req() req: Request) {
    return this.invitations.rsvp(slug, dto, req.ip);
  }

  @Get(':slug/host')
  @ApiHeader({ name: 'X-Host-Key', required: true, description: 'Clave del panel del anfitrión.' })
  @ApiOperation({ summary: 'Panel del anfitrión: confirmaciones y totales.' })
  host(@Param() { slug }: InvitationSlugParam, @Headers(HOST_KEY_HEADER) key: string | undefined, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.invitations.hostView(slug, key);
  }
}

/** Renta mensual de las invitaciones. Ruta aparte: /invitations/:slug admite cualquier enlace. */
@ApiTags('Público')
@Controller('invitation-pricing')
export class PublicInvitationPricingController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @ApiOperation({ summary: 'Renta mensual de una invitación digital, en centavos.' })
  get() {
    return this.invitations.pricing();
  }
}

@Controller('admin/invitation-pricing')
@AdminRoute('invitations:manage')
export class InvitationPricingAdminController {
  constructor(private readonly invitations: InvitationsService) {}

  @Put()
  @RequirePermissions('prices:write')
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: InvitationPricingDto) {
    return this.invitations.updatePricing(user, dto.monthlyCents);
  }
}

@Controller('admin/invitations')
@AdminRoute('invitations:manage')
export class InvitationsAdminController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  list() {
    return this.invitations.list();
  }

  @Get(':id')
  detail(@Param() { id }: IdParam) {
    return this.invitations.adminDetail(id);
  }

  @Post()
  @ApiOperation({ summary: 'Crea una invitación (devuelve la clave del panel del anfitrión).' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdminCreateInvitationDto) {
    return this.invitations.create(user, dto);
  }

  @Post('gala')
  @ApiOperation({ summary: 'Crea una invitación de gala (devuelve la clave del panel del anfitrión).' })
  createGala(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdminCreateGalaInvitationDto) {
    return this.invitations.createGala(user, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edita, publica o despublica una invitación.' })
  update(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: AdminUpdateInvitationDto) {
    return this.invitations.update(user, id, dto);
  }

  @Post(':id/host-key')
  @ApiOperation({ summary: 'Genera una nueva clave del panel del anfitrión (la anterior deja de funcionar).' })
  resetHostKey(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam) {
    return this.invitations.resetHostKey(user, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam): Promise<void> {
    await this.invitations.remove(user, id);
  }
}
