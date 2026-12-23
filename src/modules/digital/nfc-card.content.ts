import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * Tarjetas NFC que dibuja el sitio (frontend: features/digital/tarjetas). El contenido editable tiene las mismas claves
 * que su `CardContent` (types.ts); aquí se valida todo lo que llega del navegador, tanto en el pedido como al editar.
 */

/** Los 19 diseños Premium que dibuja el sitio. */
export const PREMIUM_NFC_DESIGNS = [
  'corporativo-circuito',
  'corporativo-titanio',
  'corporativo-red-de-datos',
  'floreria',
  'decoracion-de-eventos',
  'servicio-de-meseros',
  'inmobiliaria-de-lujo',
  'spa-y-bienestar',
  'joyeria',
  'taqueria-premium',
  'abarrotes-premium',
  'polleria-premium',
  'carniceria-premium',
  'panaderia-premium',
  'tortilleria-premium',
  'fruteria-premium',
  'ferreteria-premium',
  'papeleria-premium',
  'taller-mecanico-premium',
] as const;

/** Diseños que el sitio dibuja por sí mismo: sus pedidos se publican desde el panel como /t/[slug]. */
export const SITE_RENDERED_NFC_DESIGNS = [
  'ejecutivo-negro-y-oro',
  'barberia',
  'cafeteria',
  'boutique',
  'creativo-holografico',
  'consultorio-medico',
  'taqueria',
  'abarrotes',
  'polleria',
  'carniceria',
  'panaderia',
  'tortilleria',
  'fruteria',
  'ferreteria',
  'papeleria',
  'taller-mecanico',
  ...PREMIUM_NFC_DESIGNS,
] as const;
export type SiteNfcDesign = (typeof SITE_RENDERED_NFC_DESIGNS)[number];
export const isSiteNfcDesign = (slug: string): slug is SiteNfcDesign => (SITE_RENDERED_NFC_DESIGNS as readonly string[]).includes(slug);

const isPremium = (slug: string): boolean => (PREMIUM_NFC_DESIGNS as readonly string[]).includes(slug);

const PROPERTY_SLOTS = ['propiedad1', 'propiedad2', 'propiedad3', 'propiedad4', 'propiedad5', 'propiedad6', 'propiedad7', 'propiedad8'] as const;
/** Espacio de la presentación: es un PDF, no una foto. */
export const PDF_SLOT = 'presentacion';
export const NFC_PHOTO_SLOTS = ['foto', 'look1', 'look2', 'look3', 'look4', 'portada', ...PROPERTY_SLOTS, PDF_SLOT] as const;
export type NfcPhotoSlot = (typeof NFC_PHOTO_SLOTS)[number];
/** Espacios de foto de cada diseño; los demás no llevan. */
const DESIGN_PHOTOS: Partial<Record<SiteNfcDesign, readonly NfcPhotoSlot[]>> = {
  barberia: ['foto'],
  boutique: ['foto', 'look1', 'look2', 'look3'],
  'creativo-holografico': ['foto'],
  'consultorio-medico': ['foto'],
  'corporativo-circuito': ['foto', PDF_SLOT],
  'corporativo-titanio': ['foto', PDF_SLOT],
  'corporativo-red-de-datos': ['foto'],
  floreria: ['foto', 'portada', 'look1', 'look2', 'look3'],
  'servicio-de-meseros': ['foto'],
  'inmobiliaria-de-lujo': ['foto', ...PROPERTY_SLOTS],
  joyeria: ['foto', 'look1', 'look2', 'look3', 'look4'],
};
/** Los demás Premium llevan portada y retrato; los demás estándar, ninguna foto. */
export const photoSlotsOf = (design: string): readonly NfcPhotoSlot[] => DESIGN_PHOTOS[design as SiteNfcDesign] ?? (isPremium(design) ? ['foto', 'portada'] : []);
/** El diseño que más archivos admite define el tope de los formularios. */
export const MAX_CARD_FILES = Math.max(...SITE_RENDERED_NFC_DESIGNS.map((slug) => photoSlotsOf(slug).length));

/** Elementos de la sección: los que llevan foto, tantos como espacios tiene el diseño. */
const maxItemsOf = (design: SiteNfcDesign): number => (design === 'floreria' ? 3 : design === 'joyeria' ? 4 : isPremium(design) ? 8 : 6);

const LINK_TYPES = [
  'llamar', 'whatsapp', 'ubicacion', 'correo', 'instagram', 'facebook', 'tiktok', 'linkedin', 'sitio', 'domicilio', 'factura', 'grua', 'horario', 'menu', 'citas', 'enlace', 'compartir',
] as const;

const text = (label: string, max: number) =>
  z
    .string({ error: `«${label}» no es válido.` })
    .trim()
    .max(max, `«${label}» admite hasta ${max} caracteres.`)
    // Sin caracteres de control: el texto termina en la vCard y en los metadatos.
    .refine((v) => !/\p{Cc}/u.test(v), `«${label}» tiene caracteres no válidos.`);
const phone = (label: string) =>
  text(label, 20).refine((v) => {
    const digits = v.replace(/\D/g, '').length;
    return v === '' || (/^\+?[\d\s()-]+$/.test(v) && digits >= 10 && digits <= 15);
  }, `«${label}» debe ser un número de 10 dígitos.`);
/** Enlace http(s) o dominio sin protocolo («mi-sitio.mx»); nunca otros protocolos (javascript:, data:…). */
const isLink = (v: string): boolean => {
  if (/\s/.test(v) || (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v))) return false;
  try {
    return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.includes('.');
  } catch {
    return false;
  }
};
const link = (label: string, max = 500) => text(label, max).refine((v) => v === '' || isLink(v), `«${label}» debe ser un enlace como https://…`);
const email = (label: string) => text(label, 254).refine((v) => v === '' || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v), `«${label}» no es un correo válido.`);

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const range = z.strictObject({ abre: z.string().regex(TIME, 'Hay una hora no válida en el horario.'), cierra: z.string().regex(TIME, 'Hay una hora no válida en el horario.') });

const content = z.strictObject({
  nombreNegocio: text('Nombre del negocio', 40),
  eslogan: text('Eslogan', 40),
  nombrePersona: text('Nombre de la persona', 40),
  cargo: text('Cargo', 40),
  descripcion: text('Descripción', 60),
  siglas: text('Siglas', 3),
  telefono: phone('Teléfono'),
  whatsapp: phone('WhatsApp'),
  correo: email('Correo'),
  sitioWeb: link('Sitio web', 200),
  direccion: text('Dirección', 120),
  direccionCorta: text('Dirección en la tarjeta', 60),
  notaDireccion: text('Nota de la dirección', 40),
  mapsUrl: link('Enlace de Google Maps'),
  instagram: text('Instagram', 100),
  leyendaReverso: text('Última línea del reverso', 40),
  textoChip: text('Texto del chip', 24),
  horario: z.array(z.array(range).max(3, 'Cada día admite hasta 3 turnos.')).length(7, 'El horario debe tener los 7 días.'),
  notaHorario: text('Nota del horario', 30),
  accesos: z
    .array(z.strictObject({ tipo: z.enum(LINK_TYPES), etiqueta: text('Texto del acceso rápido', 14), destino: text('Destino del acceso rápido', 500) }))
    .max(4, 'Puedes tener hasta 4 accesos rápidos.'),
  ctaTexto: text('Texto del botón principal', 34),
  ctaUrl: link('Enlace del botón principal'),
  ctaMensaje: text('Mensaje de WhatsApp', 200),
  seccionTitulo: text('Título de la sección', 40),
  seccionTipo: z.enum(['lista', 'cuadricula', 'etiquetas']),
  seccionItems: z.array(z.strictObject({ nombre: text('Nombre del elemento', 40), detalle: text('Detalle del elemento', 30), nota: text('Duración del elemento', 16).optional(), foto: z.enum(['look1', 'look2', 'look3', 'look4']).optional() })),
  seccionNota: text('Nota de la sección', 160),
  etiquetas: z.array(text('Etiqueta', 24)).max(6, 'Puedes tener hasta 6 etiquetas.'),
  galeriaTitulo: text('Título de la galería', 40),
  galeriaUrl: link('Enlace de la galería'),
  cedulaProfesional: text('Cédula profesional', 12).refine((v) => v === '' || /^\d{6,10}$/.test(v), 'La cédula profesional son de 6 a 10 números.'),
  telefonoUrgencias: phone('Teléfono de urgencias'),
  // Solo los usan los Premium; con valor por omisión porque las tarjetas anteriores no los traen.
  nombreTarjeta: text('Nombre en el reverso', 40).default(''),
  cargoTarjeta: text('Texto bajo el nombre en el reverso', 60).default(''),
  subtituloPortada: text('Texto bajo la marca', 40).default(''),
  seccionAviso: text('Aviso junto al título', 30).default(''),
  enlaceTexto: text('Texto del segundo enlace', 34).default(''),
  enlaceUrl: link('Destino del segundo enlace').default(''),
  incluye: z.array(text('Lo que incluye', 30)).max(8, 'Lo que incluye admite hasta 8 renglones.').default([]),
  propiedades: z
    .array(
      z.strictObject({
        nombre: text('Nombre de la propiedad', 40),
        zona: text('Zona de la propiedad', 50),
        precio: text('Precio de la propiedad', 24),
        recamaras: text('Recámaras', 6),
        banos: text('Baños', 6),
        metros: text('Superficie', 12),
        etiqueta: text('Etiqueta de la propiedad', 20),
        foto: z.enum(PROPERTY_SLOTS),
      }),
    )
    .max(8, 'Puedes tener hasta 8 propiedades.')
    .default([]),
});
export type NfcCardContent = z.infer<typeof content>;

/** Destino válido de un acceso rápido: vacío, teléfono, correo, enlace o usuario. */
const isDestination = (v: string) => v === '' || /^\+?[\d\s()-]{10,20}$/.test(v) || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v) || /^@?[\w.-]{1,60}$/.test(v) || isLink(v);

const repeated = (list: string[]): boolean => new Set(list).size !== list.length;

/** Valida el contenido completo de una tarjeta y sus reglas por diseño. Lanza BadRequestException con todos los problemas. */
export function parseCardContent(design: SiteNfcDesign, raw: unknown): NfcCardContent {
  const result = content.safeParse(raw);
  const problems = result.success ? [] : result.error.issues.map((i) => (i.code === 'unrecognized_keys' || i.code === 'invalid_type' ? `El contenido de la tarjeta no es válido (${i.path.join('.') || i.message}).` : i.message));
  if (result.success) {
    const c = result.data;
    if (!c.nombreNegocio) problems.push('Falta «Nombre del negocio».');
    if (!c.telefono) problems.push('Falta «Teléfono».');
    if (design === 'consultorio-medico') {
      if (!c.nombrePersona) problems.push('Falta «Nombre de la persona».');
      if (!c.cedulaProfesional) problems.push('Falta «Cédula profesional»: es obligatoria.');
    }
    if (design !== 'boutique' && c.seccionItems.length < 2) problems.push('La sección debe tener al menos 2 elementos.');
    if (c.seccionItems.some((i) => !i.nombre)) problems.push('Hay elementos de la sección sin nombre.');
    const max = maxItemsOf(design);
    if (c.seccionItems.length > max) problems.push(`La sección admite hasta ${max} elementos.`);
    if (repeated(c.seccionItems.flatMap((i) => i.foto ?? [])) || repeated(c.propiedades.map((p) => p.foto))) problems.push('Dos elementos usan el mismo espacio de foto.');
    if (design === 'inmobiliaria-de-lujo' && c.propiedades.length === 0) problems.push('Agrega al menos una propiedad.');
    if (c.propiedades.some((p) => !p.nombre)) problems.push('Hay propiedades sin nombre.');
    if (c.incluye.some((t) => !t)) problems.push('Hay renglones vacíos en lo que incluye.');
    if (c.accesos.some((a) => !a.etiqueta || !isDestination(a.destino))) problems.push('Revisa los accesos rápidos: falta su texto o el destino no es válido.');
  }
  if (problems.length > 0 || !result.success) throw new BadRequestException([...new Set(problems)]);
  return result.data;
}

/** Espacios de las fotos que llegan (en el mismo orden que los archivos): del diseño y sin repetir. */
export function parsePhotoSlots(design: string, slots: readonly string[], files: number): NfcPhotoSlot[] {
  const allowed = photoSlotsOf(design) as readonly string[];
  if (slots.length !== files || new Set(slots).size !== slots.length || slots.some((s) => !allowed.includes(s))) {
    throw new BadRequestException(allowed.length === 0 && files > 0 ? 'Este diseño no lleva fotos.' : 'Las fotos no corresponden a los espacios del diseño.');
  }
  return slots as NfcPhotoSlot[];
}
