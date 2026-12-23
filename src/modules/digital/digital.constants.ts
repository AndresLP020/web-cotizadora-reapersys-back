/**
 * Constantes compartidas de los productos digitales (detalles personalizables y tarjetas NFC).
 * Las claves son el contrato con el frontend: no cambiarlas sin migrar los datos.
 */

/** Datos que una plantilla de detalle puede pedir al cliente. */
export const FIELD_KEYS = [
  'recipientName',
  'senderName',
  'title',
  'message',
  'date',
  'photos',
  'song',
  'place',
  'rsvp',
  // Detalles que dibuja el sitio (flores amarillas, virales): frases, anillos, carta, chat y canción en archivo.
  'phrases',
  'bigPhrases',
  'ringText1',
  'ringText2',
  'letter',
  'chatName',
  'fileName',
  'cardText',
  'audio',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
/** Datos que llegan como archivo (el resto son texto). */
export type FileFieldKey = 'photos' | 'audio';

export const FIELD_LABELS: Record<FieldKey, string> = {
  recipientName: 'Para quién es',
  senderName: 'De parte de',
  title: 'Título',
  message: 'Mensaje especial',
  date: 'Fecha especial',
  photos: 'Fotos',
  song: 'Canción',
  place: 'Lugar y hora',
  rsvp: 'Confirmar asistencia (WhatsApp)',
  phrases: 'Frases',
  bigPhrases: 'Frases grandes',
  ringText1: 'Frases del anillo exterior',
  ringText2: 'Frases del anillo interior',
  letter: 'Carta',
  chatName: 'Nombre en el chat',
  fileName: 'Nombre del archivo',
  cardText: 'Texto de la tarjeta',
  audio: 'Canción (archivo de audio)',
};

/** Longitud máxima de cada dato de texto (el campo `max` de la plantilla puede bajarla, nunca subirla). */
export const FIELD_MAX_LENGTH: Record<Exclude<FieldKey, FileFieldKey>, number> = {
  recipientName: 60,
  senderName: 60,
  title: 80,
  message: 1000,
  date: 10,
  song: 300,
  place: 200,
  rsvp: 20,
  phrases: 1000,
  bigPhrases: 300,
  ringText1: 200,
  ringText2: 200,
  letter: 1000,
  chatName: 40,
  fileName: 60,
  cardText: 300,
};

/** Listas de frases (una por renglón): cuántos renglones admiten como máximo. */
export const FIELD_MAX_LINES: Partial<Record<FieldKey, number>> = { phrases: 20, bigPhrases: 6 };

/** Fotos que sube el cliente: máximo por pedido (cada plantilla puede pedir menos), peso y tipos. */
export const MAX_ORDER_PHOTOS = 6;
export const MAX_ORDER_PHOTO_BYTES = 5_000_000;
export const ORDER_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Presentación en PDF que descarga la página de una tarjeta NFC corporativa. */
export const MAX_CARD_PDF_BYTES = 10_000_000;

/** Canción que sube quien envía el detalle: un archivo de audio por pedido (privado hasta que se publica el detalle). */
export const MAX_ORDER_AUDIO_BYTES = 10_000_000;
export const ORDER_AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav'];

/** Tarjetas NFC: para quién es la tarjeta y qué lleva su página. */
export const NFC_AUDIENCES = ['person', 'business', 'team'] as const;
export type NfcAudience = (typeof NFC_AUDIENCES)[number];
export const NFC_AUDIENCE_LABELS: Record<NfcAudience, string> = { person: 'Persona', business: 'Negocio', team: 'Equipo' };

export const NFC_INCLUDES = ['saveContact', 'whatsapp', 'callEmail', 'location', 'social', 'portfolio'] as const;
export type NfcInclude = (typeof NFC_INCLUDES)[number];
export const NFC_INCLUDE_LABELS: Record<NfcInclude, string> = {
  saveContact: 'Guardar contacto',
  whatsapp: 'WhatsApp',
  callEmail: 'Llamar y correo',
  location: 'Ubicación',
  social: 'Redes sociales',
  portfolio: 'Sitio o portafolio',
};

/** Nivel de un diseño: los Premium llevan insignia, filtro y precio propios en el sitio. */
export const NFC_LEVELS = ['estandar', 'premium'] as const;
export type NfcLevel = (typeof NFC_LEVELS)[number];

/** Tramos de cantidad de tarjetas. El último (50+) siempre se cotiza. */
export const NFC_QUANTITY_TIERS = [1, 10, 25, 50] as const;
export type NfcQuantityTier = (typeof NFC_QUANTITY_TIERS)[number];
export const NFC_QUOTE_ONLY_TIER: NfcQuantityTier = 50;

export const PRODUCT_STATUSES = ['draft', 'published'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/** Estado de entrega de un pedido digital (independiente del estado comercial del prospecto). */
export const FULFILLMENT_STATUSES = ['new', 'in_progress', 'delivered'] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

/** Bucket de GridFS para portadas, íconos e imágenes de diseños (públicas). */
export const PRODUCT_IMAGES_BUCKET = 'digital_template_images';
/** Bucket de GridFS para las fotos que suben los clientes (privadas: solo el panel). */
export const ORDER_PHOTOS_BUCKET = 'digital_order_photos';
/** Bucket de GridFS para las canciones de los pedidos (privadas: el panel y, ya publicado, su detalle). */
export const ORDER_AUDIO_BUCKET = 'digital_order_audio';

/** Bucket de GridFS para las fotos y la imagen para compartir de las tarjetas NFC publicadas (/t/[slug]). */
export const NFC_CARD_PHOTOS_BUCKET = 'nfc_card_photos';
/** Enlaces /t/… que no puede usar una tarjeta (la de ReaperSys vive en el código del sitio). */
export const RESERVED_CARD_SLUGS = ['andres-lopez', 'demo', 'editar'];

/** Enlaces de los detalles publicados (/d/[slug]). «demo» queda reservado. */
export const GIFT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/;
export const RESERVED_GIFT_SLUGS = ['demo'];

/**
 * Plantillas que el sitio dibuja por sí mismo (frontend: features/digital/detalles/registry.ts): sus pedidos se
 * publican desde el panel como /d/[slug]. Las demás se entregan como siempre (link externo).
 */
export const SITE_RENDERED_TEMPLATES = [
  'jardin-de-luz',
  'ramo-que-se-arma',
  'codigo-que-florece',
  'universo-de-frases',
  'corazon-de-estrellas',
  'galaxia-de-amor',
  'ramo-de-flores-moradas',
] as const;

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;
export const SLUG_PATTERN = /^[a-z0-9-]{2,80}$/;
