import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiHeader, ApiOperation, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { AdminRoute, CurrentUser, RequirePermissions } from '../../security/admin.guard';
import type { AuthenticatedUser } from '../../security/auth.types';
import { IdParam } from '../admin/admin.dto';
import { MAX_CARD_PDF_BYTES, MAX_ORDER_AUDIO_BYTES, MAX_ORDER_PHOTOS } from './digital.constants';
import {
  CardFileParam,
  CardSlugParam,
  CardVisitDto,
  CreateDigitalOrderDto,
  CreateNfcDesignDto,
  CreateOccasionDto,
  CreateTemplateDto,
  EditCardDto,
  GiftMediaParam,
  GiftSlugParam,
  LinkPreviewRequestDto,
  NfcAssetParam,
  OrderListQuery,
  OrderPhotoParam,
  ProductListQuery,
  PublicTemplatesQuery,
  PublishGiftDto,
  TemplateAssetParam,
  UpdateDigitalOrderDto,
  UpdateNfcDesignDto,
  UpdateNfcPricingDto,
  UpdateOccasionDto,
  UpdateTemplateDto,
} from './digital.dto';
import { DigitalGiftsService, type GiftMediaFile } from './digital-gifts.service';
import { DigitalOrdersService } from './digital-orders.service';
import { DigitalService } from './digital.service';
import { MAX_IMAGE_BYTES } from './link-preview';
import { MAX_CARD_FILES } from './nfc-card.content';
import { NfcCardsService } from './nfc-cards.service';
import { NfcService } from './nfc.service';
import { ProductImagesService, type UploadedImage } from './product-images.service';

/** JSON del formulario: una tarjeta con sus 8 propiedades y todos sus textos al tope cabe de sobra. */
const MAX_PAYLOAD_BYTES = 40_000;
/** Archivos de un pedido: las fotos de un detalle o los de la tarjeta que más lleva (el servicio revisa el tope de cada uno). */
const MAX_ORDER_FILES = Math.max(MAX_ORDER_PHOTOS, MAX_CARD_FILES);

/** Cabecera de las claves de enlaces privados (la misma del panel de invitaciones; no va en la URL de la API). */
const HOST_KEY_HEADER = 'x-host-key';

const imageFile = (content: { content: Buffer; contentType: string }) =>
  new StreamableFile(content.content, {
    type: content.contentType,
    length: content.content.length,
    // Un PDF que subió un cliente se descarga; nunca se abre dentro del dominio de la API.
    ...(content.contentType === 'application/pdf' ? { disposition: 'attachment; filename="presentacion.pdf"' } : {}),
  });

/**
 * Foto o canción con soporte de rangos (Range: bytes=…): Safari no reproduce audio si el servidor no responde 206.
 * Los archivos son pequeños (≤ 10 MB) y ya están en memoria.
 */
function mediaFile(file: GiftMediaFile, range: string | undefined, res: Response): StreamableFile {
  const size = file.content.length;
  res.setHeader('Accept-Ranges', 'bytes');
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!m || (m[1] === '' && m[2] === '')) return imageFile(file);
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
  let end = m[1] === '' || m[2] === '' ? size - 1 : Number(m[2]);
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  if (start > end || start >= size) {
    res.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
    res.setHeader('Content-Range', `bytes */${size}`);
    return new StreamableFile(Buffer.alloc(0));
  }
  res.status(HttpStatus.PARTIAL_CONTENT);
  res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  const part = file.content.subarray(start, end + 1);
  return new StreamableFile(part, { type: file.contentType, length: part.length });
}

// ====================================================================== público

@ApiTags('Público')
@Controller('digital-templates')
export class PublicDigitalController {
  constructor(private readonly digital: DigitalService) {}

  @Get()
  @ApiOperation({ summary: 'Plantillas publicadas de detalles digitales (filtro opcional por ocasión).' })
  list(@Query() query: PublicTemplatesQuery) {
    return this.digital.listPublic(query.ocasion);
  }

  @Get(':slug/:asset')
  // El sitio puede vivir en otro origen: sin esto, helmet (same-origin) impediría mostrar la imagen.
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  // La URL lleva el id del archivo (?v=): una imagen nueva cambia la URL, así que se puede cachear.
  @Header('Cache-Control', 'public, max-age=604800, immutable')
  @ApiOperation({ summary: 'Imagen (image) o ícono (favicon) de la vista previa de la plantilla.' })
  async asset(@Param() { slug, asset }: TemplateAssetParam): Promise<StreamableFile> {
    return imageFile(await this.digital.getAsset(slug, asset));
  }
}

@ApiTags('Público')
@Controller('occasions')
export class PublicOccasionsController {
  constructor(private readonly digital: DigitalService) {}

  @Get()
  @ApiOperation({ summary: 'Ocasiones de los detalles digitales, en orden.' })
  list() {
    return this.digital.listOccasions();
  }
}

@ApiTags('Público')
@Controller()
export class PublicNfcController {
  constructor(private readonly nfc: NfcService) {}

  @Get('nfc-designs')
  @ApiOperation({ summary: 'Diseños publicados de tarjetas NFC.' })
  designs() {
    return this.nfc.listPublic();
  }

  @Get('nfc-designs/:slug/:asset')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  @Header('Cache-Control', 'public, max-age=604800, immutable')
  @ApiOperation({ summary: 'Imagen del diseño: preview, favicon, front o back.' })
  async asset(@Param() { slug, asset }: NfcAssetParam): Promise<StreamableFile> {
    return imageFile(await this.nfc.getAsset(slug, asset));
  }

  @Get('nfc-pricing')
  @ApiOperation({ summary: 'Precio por tarjeta según la cantidad (1, 10, 25, 50+). null = «Por cotizar».' })
  pricing() {
    return this.nfc.pricing();
  }
}

@ApiTags('Público')
@Controller('digital-gifts')
export class PublicDigitalGiftsController {
  constructor(private readonly gifts: DigitalGiftsService) {}

  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Detalle digital publicado (página /d/[slug]): sus textos y las rutas de sus fotos y canción.' })
  get(@Param() { slug }: GiftSlugParam) {
    return this.gifts.getPublic(slug);
  }

  @Get(':slug/media/:fileId')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  // Privado del navegador y por poco tiempo: al despublicar el detalle, sus archivos dejan de servirse.
  @Header('Cache-Control', 'private, max-age=300')
  @ApiOperation({ summary: 'Foto o canción de un detalle publicado (admite Range).' })
  async media(@Param() { slug, fileId }: GiftMediaParam, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return mediaFile(await this.gifts.media(slug, fileId), req.headers.range, res);
  }
}

/** Fotos de la tarjeta e imagen para compartir (el frente, que genera el navegador). */
/** El tope por archivo es el de la presentación en PDF (10 MB); el de las fotos (5 MB) lo revisa validateCardFiles. */
const cardFiles = () =>
  FileFieldsInterceptor(
    [
      { name: 'photos', maxCount: MAX_CARD_FILES },
      { name: 'share', maxCount: 1 },
    ],
    { limits: { fileSize: MAX_CARD_PDF_BYTES, files: MAX_CARD_FILES + 1, fields: 1, fieldSize: MAX_PAYLOAD_BYTES } },
  );
interface CardFiles {
  photos?: UploadedImage[];
  share?: UploadedImage[];
}

@ApiTags('Público')
@Controller('nfc-cards')
export class PublicNfcCardsController {
  constructor(private readonly cards: NfcCardsService) {}

  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Tarjeta NFC publicada (página /t/[slug]): su diseño, sus datos y las rutas de sus fotos.' })
  get(@Param() { slug }: CardSlugParam) {
    return this.cards.getPublic(slug);
  }

  @Get(':slug/files/:fileId')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  // Una foto nueva cambia de ruta; por poco tiempo para que al pausar la tarjeta dejen de servirse.
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Foto o imagen para compartir de una tarjeta publicada.' })
  async file(@Param() { slug, fileId }: CardFileParam): Promise<StreamableFile> {
    return imageFile(await this.cards.file(slug, fileId));
  }

  @Post(':slug/visits')
  @HttpCode(HttpStatus.NO_CONTENT)
  // Límite por IP para que nadie infle el contador.
  @Throttle({ default: { limit: 30, ttl: 60 * 1000 } })
  @ApiOperation({ summary: 'Cuenta una visita: toque de la tarjeta (nfc) o apertura por enlace (link).' })
  async visit(@Param() { slug }: CardSlugParam, @Body() { source }: CardVisitDto): Promise<void> {
    await this.cards.visit(slug, source);
  }

  @Get(':slug/edit')
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-Host-Key', required: true, description: 'Clave del enlace de edición.' })
  @ApiOperation({ summary: 'Datos de la tarjeta para editarlos, con sus visitas.' })
  getForEdit(@Param() { slug }: CardSlugParam, @Headers(HOST_KEY_HEADER) key: string | undefined) {
    return this.cards.getForEdit(slug, key);
  }

  @Put(':slug/edit')
  @Throttle({ default: { limit: 20, ttl: 10 * 60 * 1000 } })
  @UseInterceptors(cardFiles())
  @ApiConsumes('multipart/form-data')
  @ApiHeader({ name: 'X-Host-Key', required: true, description: 'Clave del enlace de edición.' })
  @ApiBody({ description: 'multipart: `payload` (JSON de EditCardDto), fotos nuevas en `photos` y el frente de la tarjeta en `share`.' })
  @ApiOperation({ summary: 'Guarda los cambios del cliente; se ven de inmediato en /t/[slug].' })
  async edit(@Param() { slug }: CardSlugParam, @Headers(HOST_KEY_HEADER) key: string | undefined, @Body() body: Record<string, unknown>, @UploadedFiles() files: CardFiles | undefined) {
    const dto = await parsePayload(EditCardDto, body, 'Los datos de la tarjeta no son válidos.');
    return this.cards.edit(slug, key, dto, files?.photos ?? [], files?.share?.[0]);
  }
}

@ApiTags('Público')
@Controller('digital-orders')
export class DigitalOrdersController {
  constructor(private readonly orders: DigitalOrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  // Límite estricto por IP: 5 pedidos cada 10 minutos.
  @Throttle({ default: { limit: 5, ttl: 10 * 60 * 1000 } })
  // El tope por archivo es el de la canción y el PDF (10 MB); el de las fotos (5 MB) lo revisa el servicio.
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'photos', maxCount: MAX_ORDER_FILES },
        { name: 'audio', maxCount: 1 },
      ],
      { limits: { fileSize: MAX_ORDER_AUDIO_BYTES, files: MAX_ORDER_FILES + 1, fields: 2, fieldSize: MAX_PAYLOAD_BYTES } },
    ),
  )
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody({ description: 'multipart: `payload` (JSON de CreateDigitalOrderDto), `photos` (6 en un detalle; en una tarjeta, las de su diseño) y una `audio` (canción); o el JSON directo sin archivos.' })
  @ApiOperation({ summary: 'Pide un detalle digital o tarjetas NFC; llega al panel como prospecto. No se cobra en línea.' })
  @ApiCreatedResponse({ description: '{ received: true, reference }' })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas solicitudes desde la misma IP.' })
  async create(
    @Body() body: Record<string, unknown>,
    @UploadedFiles() files: { photos?: UploadedImage[]; audio?: UploadedImage[] } | undefined,
    @Req() req: Request,
  ) {
    const dto = await parsePayload(CreateDigitalOrderDto, body, 'El pedido no es válido.');
    return this.orders.create(dto, files?.photos ?? [], { ip: req.ip, userAgent: req.get('user-agent') }, files?.audio?.[0]);
  }
}

/** Los datos llegan como JSON o, con archivos, como multipart con el JSON en `payload`. */
async function parsePayload<T extends object>(type: new () => T, body: Record<string, unknown>, invalid: string): Promise<T> {
  let raw: unknown = body;
  if (typeof body.payload === 'string') {
    try {
      raw = JSON.parse(body.payload);
    } catch {
      throw new BadRequestException(invalid);
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException(invalid);
  const dto = plainToInstance(type, raw);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  if (errors.length > 0) throw new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {})));
  return dto;
}

// ====================================================================== panel

@Controller('admin/digital-templates')
@AdminRoute('catalog:read')
export class DigitalAdminController {
  constructor(private readonly digital: DigitalService) {}

  @Get()
  list(@Query() query: ProductListQuery) {
    return this.digital.listAdmin(query);
  }

  @Post()
  @RequirePermissions('catalog:write')
  @ApiOperation({ summary: 'Agrega una plantilla y lee la vista previa de su demo.' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTemplateDto) {
    return this.digital.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('catalog:write')
  update(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: UpdateTemplateDto) {
    return this.digital.update(user, id, dto);
  }

  @Post(':id/refresh-preview')
  @RequirePermissions('catalog:write')
  @ApiOperation({ summary: 'Vuelve a leer la vista previa de la demo.' })
  refresh(@Param() { id }: IdParam) {
    return this.digital.refreshPreview(id);
  }

  @Get(':id/assets/:asset')
  @Header('Cache-Control', 'private, max-age=3600')
  // Solo el mismo sitio (el panel); helmet pone same-origin y en local el panel usa otro puerto.
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async asset(@Param() { id }: IdParam, @Param('asset') asset: string): Promise<StreamableFile> {
    if (asset !== 'image' && asset !== 'favicon') throw new BadRequestException('Imagen no válida.');
    return imageFile(await this.digital.getAdminAsset(id, asset));
  }

  @Post(':id/image')
  @RequirePermissions('catalog:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Sube una portada (reemplaza a la imagen de la página en la vista previa).' })
  upload(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @UploadedFile() file: UploadedImage | undefined) {
    return this.digital.uploadCover(user, id, file);
  }

  @Delete(':id/image')
  @RequirePermissions('catalog:write')
  removeImage(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam) {
    return this.digital.removeCover(user, id);
  }

  @Delete(':id')
  @RequirePermissions('catalog:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam): Promise<void> {
    await this.digital.remove(user, id);
  }
}

@Controller('admin/occasions')
@AdminRoute('catalog:read')
export class OccasionsAdminController {
  constructor(private readonly digital: DigitalService) {}

  @Get()
  list() {
    return this.digital.listOccasionsAdmin();
  }

  @Post()
  @RequirePermissions('catalog:write')
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOccasionDto) {
    await this.digital.createOccasion(user, dto);
    return this.digital.listOccasionsAdmin();
  }

  @Patch(':id')
  @RequirePermissions('catalog:write')
  async update(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: UpdateOccasionDto) {
    await this.digital.updateOccasion(user, id, dto);
    return this.digital.listOccasionsAdmin();
  }

  @Delete(':id')
  @RequirePermissions('catalog:write')
  async remove(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam) {
    await this.digital.removeOccasion(user, id);
    return this.digital.listOccasionsAdmin();
  }
}

@Controller('admin/nfc-designs')
@AdminRoute('catalog:read')
export class NfcDesignsAdminController {
  constructor(private readonly nfc: NfcService) {}

  @Get()
  list(@Query() query: ProductListQuery) {
    return this.nfc.listAdmin(query);
  }

  @Post()
  @RequirePermissions('catalog:write')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateNfcDesignDto) {
    return this.nfc.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('catalog:write')
  update(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: UpdateNfcDesignDto) {
    return this.nfc.update(user, id, dto);
  }

  @Post(':id/refresh-preview')
  @RequirePermissions('catalog:write')
  refresh(@Param() { id }: IdParam) {
    return this.nfc.refreshPreview(id);
  }

  @Get(':id/assets/:asset')
  @Header('Cache-Control', 'private, max-age=3600')
  // Solo el mismo sitio (el panel); helmet pone same-origin y en local el panel usa otro puerto.
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async asset(@Param() { id }: IdParam, @Param('asset') asset: string): Promise<StreamableFile> {
    if (asset !== 'preview' && asset !== 'favicon' && asset !== 'front' && asset !== 'back') throw new BadRequestException('Imagen no válida.');
    return imageFile(await this.nfc.getAdminAsset(id, asset));
  }

  @Post(':id/images/:which')
  @RequirePermissions('catalog:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Sube la portada del link (preview) o la imagen del frente o reverso de la tarjeta.' })
  upload(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Param('which') which: string, @UploadedFile() file: UploadedImage | undefined) {
    return this.nfc.uploadImage(user, id, imageSlot(which), file);
  }

  @Delete(':id/images/:which')
  @RequirePermissions('catalog:write')
  removeImage(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Param('which') which: string) {
    return this.nfc.removeImage(user, id, imageSlot(which));
  }

  @Delete(':id')
  @RequirePermissions('catalog:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam): Promise<void> {
    await this.nfc.remove(user, id);
  }
}

function imageSlot(which: string): 'preview' | 'front' | 'back' {
  if (which !== 'preview' && which !== 'front' && which !== 'back') throw new BadRequestException('Imagen no válida.');
  return which;
}

@Controller('admin/nfc-pricing')
@AdminRoute('catalog:read')
export class NfcPricingAdminController {
  constructor(private readonly nfc: NfcService) {}

  @Get()
  get() {
    return this.nfc.pricing();
  }

  @Put()
  @RequirePermissions('catalog:write')
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateNfcPricingDto) {
    return this.nfc.updatePricing(user, dto);
  }
}

@Controller('admin/link-preview')
@AdminRoute('catalog:write')
export class LinkPreviewAdminController {
  constructor(private readonly images: ProductImagesService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60 * 1000 } })
  @ApiOperation({ summary: 'Lee la vista previa (og:title, og:description, og:image, favicon) de una URL https, sin guardar nada.' })
  read(@Body() dto: LinkPreviewRequestDto) {
    return this.images.previewOnce(dto.url);
  }
}

@Controller('admin/digital-orders')
@AdminRoute('leads:read')
export class DigitalOrdersAdminController {
  constructor(
    private readonly orders: DigitalOrdersService,
    private readonly gifts: DigitalGiftsService,
    private readonly cards: NfcCardsService,
  ) {}

  @Post(':id/gift')
  @RequirePermissions('leads:write')
  @ApiOperation({ summary: 'Publica (o actualiza) el detalle del pedido como /d/[slug] y lo guarda como link final.' })
  publishGift(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: PublishGiftDto) {
    return this.gifts.publish(user, new Types.ObjectId(id), dto.slug);
  }

  @Delete(':id/gift')
  @RequirePermissions('leads:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Despublica el detalle del pedido (su enlace deja de abrir).' })
  async unpublishGift(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam): Promise<void> {
    await this.gifts.unpublish(user, new Types.ObjectId(id));
  }

  @Post(':id/card')
  @RequirePermissions('leads:write')
  @UseInterceptors(cardFiles())
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({ summary: 'Publica la tarjeta NFC del pedido como /t/[slug]. La primera vez devuelve la clave de edición.' })
  async publishCard(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() body: Record<string, unknown>, @UploadedFiles() files: CardFiles | undefined) {
    const dto = await parsePayload(PublishGiftDto, body, 'Los datos no son válidos.');
    return this.cards.publish(user, new Types.ObjectId(id), dto.slug, files?.share?.[0]);
  }

  @Delete(':id/card')
  @RequirePermissions('leads:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Pausa la tarjeta: su página deja de abrir, pero conserva enlace, datos y visitas.' })
  async pauseCard(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam): Promise<void> {
    await this.cards.pause(user, new Types.ObjectId(id));
  }

  @Post(':id/card/key')
  @RequirePermissions('leads:write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Crea un enlace de edición nuevo; el anterior deja de funcionar.' })
  resetCardKey(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam) {
    return this.cards.resetKey(user, new Types.ObjectId(id));
  }

  @Get(':id/audio')
  @Header('Cache-Control', 'private, no-store')
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async audio(@Param() { id }: IdParam, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return mediaFile(await this.orders.audio(id), req.headers.range, res);
  }

  @Get()
  list(@Query() query: OrderListQuery) {
    return this.orders.list(query);
  }

  @Patch(':id')
  @RequirePermissions('leads:write')
  update(@CurrentUser() user: AuthenticatedUser, @Param() { id }: IdParam, @Body() dto: UpdateDigitalOrderDto) {
    return this.orders.update(user, id, dto);
  }

  @Get(':id/photos/:fileId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async photo(@Param() { id, fileId }: OrderPhotoParam): Promise<StreamableFile> {
    return imageFile(await this.orders.photo(id, fileId));
  }
}
