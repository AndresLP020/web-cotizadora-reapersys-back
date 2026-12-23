import { BadRequestException } from '@nestjs/common';
import { MAX_CARD_PDF_BYTES, MAX_ORDER_PHOTO_BYTES, MAX_ORDER_PHOTOS, ORDER_PHOTO_TYPES } from './digital.constants';
import { sniffImageType } from './link-preview';
import { type NfcPhotoSlot, PDF_SLOT } from './nfc-card.content';
import type { UploadedImage } from './product-images.service';

/** Valida las fotos (cantidad, peso y tipo real por sus bytes). Devuelve su tipo detectado. */
export function validatePhotos(files: UploadedImage[]): string[] {
  if (files.length > MAX_ORDER_PHOTOS) throw new BadRequestException(`Puedes subir hasta ${MAX_ORDER_PHOTOS} fotos.`);
  return files.map(photoType);
}

/** Archivos de una tarjeta NFC (los espacios ya validados por parsePhotoSlots): fotos y, en su espacio, la presentación en PDF. */
export function validateCardFiles(files: UploadedImage[], slots: readonly NfcPhotoSlot[]): string[] {
  return files.map((file, index) => {
    if (slots[index] !== PDF_SLOT) return photoType(file, index);
    if (file.size > MAX_CARD_PDF_BYTES) throw new BadRequestException('La presentación pesa más de 10 MB.');
    if (file.buffer.toString('latin1', 0, 5) !== '%PDF-') throw new BadRequestException('La presentación debe ser un archivo PDF.');
    return 'application/pdf';
  });
}

function photoType(file: UploadedImage, index: number): string {
  if (file.size > MAX_ORDER_PHOTO_BYTES) throw new BadRequestException(`La foto ${index + 1} pesa más de 5 MB.`);
  const type = sniffImageType(file.buffer);
  if (!type || !ORDER_PHOTO_TYPES.includes(type)) throw new BadRequestException(`La foto ${index + 1} debe ser JPEG, PNG o WebP.`);
  return type;
}
