import type { FieldKey, NfcLevel, NfcQuantityTier } from './digital.constants';
import type { TemplateColors } from './schemas/digital-template.schema';
import type { SiteNfcDesign } from './nfc-card.content';
import type { NfcColors } from './schemas/nfc-design.schema';

/**
 * Catálogo inicial de productos digitales. Todo se crea en borrador y sin precio:
 * no se publica nada hasta que el dueño cargue la URL de su demo desde el panel.
 */

export const seedOccasions = [
  { slug: 'para-mi-pareja', label: 'Para mi pareja' },
  { slug: 'cumpleanos', label: 'Cumpleaños' },
  { slug: 'amigas-y-amigos', label: 'Amigas y amigos' },
  { slug: 'invitaciones', label: 'Invitaciones' },
  { slug: 'aniversario', label: 'Aniversario' },
  // Detalles que dibuja el sitio: flores amarillas (21 de marzo y 21 de septiembre) y los virales.
  { slug: 'flores-amarillas', label: 'Flores amarillas' },
  { slug: 'virales', label: 'Virales' },
];

interface SeedTemplate {
  slug: string;
  name: string;
  description: string;
  occasions: string[];
  fields: { key: FieldKey; required: boolean; max?: number }[];
  colors: TemplateColors;
}

const c = (bg: string, accent: string, ink: string, stage: string): TemplateColors => ({ bg, accent, ink, stage });

export const seedTemplates: SeedTemplate[] = [
  {
    slug: 'carta-que-se-abre',
    name: 'Carta que se abre',
    description: 'Un sobre que se abre al tocarlo y revela tu carta, con sus fotos.',
    occasions: ['para-mi-pareja', 'aniversario'],
    fields: [
      { key: 'recipientName', required: true },
      { key: 'senderName', required: true },
      { key: 'message', required: true },
      { key: 'photos', required: false, max: 3 },
    ],
    colors: c('#3B1424', '#F4A6B8', '#FFE4EA', '#FCE7EC'),
  },
  {
    slug: 'cuenta-regresiva',
    name: 'Cuenta regresiva',
    description: 'Los días, horas y minutos que faltan para la fecha especial.',
    occasions: ['cumpleanos', 'invitaciones'],
    fields: [
      { key: 'recipientName', required: true },
      { key: 'title', required: false },
      { key: 'date', required: true },
      { key: 'message', required: false },
      { key: 'place', required: false },
    ],
    colors: c('#2A1A10', '#F6C77A', '#FBE7C6', '#FDF1DC'),
  },
  {
    slug: 'galaxia-de-recuerdos',
    name: 'Galaxia de recuerdos',
    description: 'Sus fotos flotando entre estrellas, con su canción de fondo.',
    occasions: ['para-mi-pareja', 'aniversario'],
    fields: [
      { key: 'recipientName', required: true },
      { key: 'senderName', required: true },
      { key: 'message', required: true },
      { key: 'photos', required: true, max: 6 },
      { key: 'song', required: false },
    ],
    colors: c('#141E3A', '#9DB4E8', '#DCE6FF', '#E3E9F8'),
  },
  {
    slug: 'invitacion-de-fiesta',
    name: 'Invitación de fiesta',
    description: 'Fecha, lugar y confirmación de asistencia por WhatsApp.',
    occasions: ['invitaciones', 'cumpleanos'],
    fields: [
      { key: 'title', required: true },
      { key: 'date', required: true },
      { key: 'place', required: true },
      { key: 'message', required: false },
      { key: 'rsvp', required: true },
    ],
    colors: c('#0F3B3A', '#8FE3D2', '#E9FFF8', '#DDF5EF'),
  },
  {
    slug: 'album-de-mejores-amigas',
    name: 'Álbum de mejores amigas',
    description: 'Un álbum para recordar juntas sus mejores momentos.',
    occasions: ['amigas-y-amigos', 'cumpleanos'],
    fields: [
      { key: 'recipientName', required: true },
      { key: 'senderName', required: true },
      { key: 'message', required: false },
      { key: 'photos', required: true, max: 6 },
    ],
    colors: c('#3A2218', '#F7B58C', '#FFEADC', '#FDEBDF'),
  },
  {
    slug: 'quieres-ser-mi',
    name: '¿Quieres ser mi…?',
    description: 'La pregunta, con un botón de «sí» que no se puede esquivar.',
    occasions: ['para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true },
      { key: 'senderName', required: true },
      { key: 'title', required: true },
      { key: 'message', required: false },
      { key: 'song', required: false },
    ],
    colors: c('#4A0E1A', '#FF7A8A', '#FFE0E4', '#FDE2E6'),
  },
];

/**
 * Detalles que el sitio dibuja por sí mismo (frontend: features/digital/detalles). Su demo es una página del propio
 * sitio, así que se crean publicados (su precio queda «Por cotizar» hasta que se ponga en el panel).
 * `demoPath` se completa con PUBLIC_APP_URL.
 */
export const seedSiteTemplates: (SeedTemplate & { demoPath: string })[] = [
  {
    slug: 'jardin-de-luz',
    name: 'Jardín de luz',
    description: 'Un «¡Hola!» que se enciende y un jardín de noche donde se abren flores amarillas brillantes, con tus frases como letra de canción.',
    occasions: ['flores-amarillas', 'para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true, max: 24 },
      { key: 'title', required: true, max: 8 },
      { key: 'phrases', required: true, max: 120 },
      { key: 'message', required: true, max: 60 },
      { key: 'senderName', required: true, max: 24 },
      { key: 'audio', required: false },
    ],
    colors: c('#000000', '#FFD23F', '#FFF8D6', '#FFF6D6'),
    demoPath: '/detalles-digitales/demo/jardin-de-luz',
  },
  {
    slug: 'ramo-que-se-arma',
    name: 'Ramo que se arma',
    description: 'Se dibujan los tallos, brotan margaritas y tulipanes, se envuelve el ramo y cae la etiqueta con su nombre.',
    occasions: ['flores-amarillas', 'para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true, max: 20 },
      { key: 'title', required: true, max: 40 },
      { key: 'message', required: true, max: 90 },
      { key: 'senderName', required: true, max: 24 },
      { key: 'audio', required: false },
    ],
    colors: c('#2A1E08', '#FFD21F', '#FFF4D6', '#FDF0CF'),
    demoPath: '/detalles-digitales/demo/ramo-que-se-arma',
  },
  {
    slug: 'codigo-que-florece',
    name: 'Código que florece',
    description: 'Un editor de código con su nombre: al tocar «Ejecutar», una flor de neón se dibuja sola.',
    occasions: ['flores-amarillas', 'para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true, max: 16 },
      { key: 'title', required: true, max: 40 },
      { key: 'message', required: true, max: 90 },
      { key: 'senderName', required: true, max: 24 },
      { key: 'audio', required: false },
    ],
    colors: c('#05060A', '#FACC15', '#E5E7EB', '#F3F4F6'),
    demoPath: '/detalles-digitales/demo/codigo-que-florece',
  },
  {
    slug: 'universo-de-frases',
    name: 'Universo de frases',
    description: 'Un girasol que saluda y un viaje en 3D entre tus frases, girasoles y tulipanes, con estrellas fugaces.',
    occasions: ['flores-amarillas', 'para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true, max: 20 },
      { key: 'title', required: true, max: 40 },
      { key: 'phrases', required: true, max: 700 },
      { key: 'bigPhrases', required: false, max: 120 },
      { key: 'senderName', required: false, max: 24 },
      { key: 'audio', required: false },
    ],
    colors: c('#1E1A05', '#FFE14D', '#FFF7C2', '#FDF6D2'),
    demoPath: '/detalles-digitales/demo/universo-de-frases',
  },
  {
    slug: 'corazon-de-estrellas',
    name: 'Corazón de estrellas',
    description: 'Un salto a velocidad luz: cientos de estrellas forman un corazón que late, con tus frases flotando alrededor.',
    occasions: ['virales', 'para-mi-pareja'],
    fields: [
      { key: 'recipientName', required: true, max: 20 },
      { key: 'title', required: true, max: 40 },
      { key: 'phrases', required: true, max: 130 },
      { key: 'message', required: true, max: 90 },
      { key: 'senderName', required: true, max: 24 },
      { key: 'audio', required: false },
    ],
    colors: c('#1A0612', '#FF4FA3', '#FFE3F1', '#FCE4EF'),
    demoPath: '/detalles-digitales/demo/corazon-de-estrellas',
  },
  {
    slug: 'galaxia-de-amor',
    name: 'Galaxia de amor · Día de la Novia',
    description: 'Una galaxia con tus frases en sus anillos, un «Te Amo» de luz, sus fotos orbitando y una carta para leer.',
    occasions: ['virales', 'para-mi-pareja'],
    fields: [
      { key: 'title', required: true, max: 30 },
      { key: 'recipientName', required: true, max: 20 },
      { key: 'ringText1', required: true, max: 90 },
      { key: 'ringText2', required: true, max: 70 },
      { key: 'photos', required: false, max: 4 },
      { key: 'letter', required: true, max: 220 },
      { key: 'senderName', required: true, max: 30 },
      { key: 'audio', required: false },
    ],
    colors: c('#050105', '#FF4FA3', '#FFE3F1', '#FCE4EF'),
    demoPath: '/detalles-digitales/demo/galaxia-de-amor',
  },
  {
    slug: 'ramo-de-flores-moradas',
    name: 'Ramo de flores moradas',
    description: 'Llega como un archivo en el chat; al abrirlo carga de 0 a 100 % y crece un ramo morado bajo la luna.',
    occasions: ['virales', 'para-mi-pareja'],
    fields: [
      { key: 'chatName', required: true, max: 24 },
      { key: 'fileName', required: true, max: 26 },
      { key: 'title', required: true, max: 40 },
      { key: 'recipientName', required: false, max: 16 },
      { key: 'cardText', required: true, max: 90 },
      { key: 'senderName', required: false, max: 16 },
      { key: 'audio', required: false },
    ],
    colors: c('#07030D', '#A78BFA', '#EDE9FE', '#EEE9FB'),
    demoPath: '/detalles-digitales/demo/ramo-de-flores-moradas',
  },
];

export const seedNfcDesigns: { slug: string; name: string; colors: NfcColors }[] = [
  {
    slug: 'ejecutivo',
    name: 'Ejecutivo',
    colors: { card: '#0A0D16', line: '#1E2433', ink: '#F5F7FB', muted: '#A9B1C6', accent: '#7DD3FC', onAccent: '#06212F', btn: '#0A0F1E', onBtn: '#FFFFFF' },
  },
  {
    slug: 'minimal',
    name: 'Minimal',
    colors: { card: '#F4F3EF', line: '#DDDAD2', ink: '#111111', muted: '#555555', accent: '#111111', onAccent: '#F4F3EF', btn: '#111111', onBtn: '#FFFFFF' },
  },
  {
    slug: 'color-de-marca',
    name: 'Color de marca',
    colors: { card: '#1E40AF', line: '#3355C4', ink: '#FFFFFF', muted: '#C7D2FE', accent: '#FDE68A', onAccent: '#1E2A5A', btn: '#1E40AF', onBtn: '#FFFFFF' },
  },
  {
    slug: 'creativo',
    name: 'Creativo',
    colors: { card: '#3B0F4A', line: '#5A2370', ink: '#FFF5FF', muted: '#E3C2EA', accent: '#F0ABFC', onAccent: '#3B0F4A', btn: '#3B0F4A', onBtn: '#FFFFFF' },
  },
];

/** Colores [tarjeta, borde, texto, secundario, acento, sobre acento, botón, texto del botón] de cada diseño que dibuja el sitio. */
const siteCard = (slug: SiteNfcDesign, name: string, [card, line, ink, muted, accent, onAccent, btn, onBtn]: [string, string, string, string, string, string, string, string], nivel: NfcLevel = 'estandar') => ({
  slug,
  name,
  nivel,
  demoPath: `/tarjetas-nfc/demo/${slug}`,
  colors: { card, line, ink, muted, accent, onAccent, btn, onBtn } satisfies NfcColors,
});

/**
 * Tarjetas NFC que dibuja el propio sitio (frontend: features/digital/tarjetas). Su demo vive en el sitio, así que se
 * publican desde el seed. Los colores solo se usan en la lista del panel: el diseño está en el código del sitio.
 */
export const seedSiteNfcDesigns = [
  siteCard('ejecutivo-negro-y-oro', 'Ejecutivo negro y oro', ['#0C0B0A', '#3A3226', '#F3E3B3', '#B9A77C', '#D4AF37', '#0C0B0A', '#D4AF37', '#0C0B0A']),
  siteCard('barberia', 'Barbería', ['#14213D', '#2B3A5E', '#FFFFFF', '#C9D1E3', '#C1121F', '#FFFFFF', '#C1121F', '#FFFFFF']),
  siteCard('cafeteria', 'Cafetería', ['#F6EFE4', '#E2D3BD', '#3B2416', '#7A5C46', '#B5673A', '#FFFFFF', '#3B2416', '#FFFFFF']),
  siteCard('boutique', 'Boutique', ['#F6E3E1', '#E6C9C5', '#4A2B32', '#8A5E66', '#B8924A', '#FFFFFF', '#4A2B32', '#FFFFFF']),
  siteCard('creativo-holografico', 'Creativo holográfico', ['#C4B5FD', '#A5B4FC', '#0B0B12', '#3F3F55', '#67E8F9', '#0B0B12', '#0B0B12', '#FFFFFF']),
  siteCard('consultorio-medico', 'Consultorio médico', ['#FFFFFF', '#D5E8E5', '#0B2E2B', '#3E5E5A', '#0F766E', '#FFFFFF', '#0F766E', '#FFFFFF']),
  siteCard('taqueria', 'Taquería', ['#231A12', '#3B2D20', '#FFC72C', '#F28B82', '#D62828', '#FFFFFF', '#D62828', '#FFFFFF']),
  siteCard('abarrotes', 'Abarrotes', ['#FACC15', '#E2B80F', '#0F1E46', '#1E3A8A', '#1D4ED8', '#FFFFFF', '#1D4ED8', '#FFFFFF']),
  siteCard('polleria', 'Pollería', ['#EA580C', '#C94A08', '#FFF7ED', '#FDE68A', '#FDE68A', '#7C2D12', '#EA580C', '#FFFFFF']),
  siteCard('carniceria', 'Carnicería', ['#18181B', '#2E2E33', '#FFFFFF', '#F87171', '#B91C1C', '#FFFFFF', '#B91C1C', '#FFFFFF']),
  siteCard('panaderia', 'Panadería', ['#F7C6D4', '#E9AFC0', '#4A2C12', '#8A3B58', '#7C4A1E', '#FFFFFF', '#7C4A1E', '#FFFFFF']),
  siteCard('tortilleria', 'Tortillería', ['#F2C94C', '#DDB235', '#1F3A1F', '#2F6B2F', '#2F6B2F', '#FFFFFF', '#2F6B2F', '#FFFFFF']),
  siteCard('fruteria', 'Frutería', ['#FFFFFF', '#BBF7D0', '#14532D', '#E11D48', '#16A34A', '#FFFFFF', '#F43F5E', '#FFFFFF']),
  siteCard('ferreteria', 'Ferretería', ['#1F2937', '#374151', '#F59E0B', '#E5E7EB', '#F59E0B', '#1F2937', '#F59E0B', '#1F2937']),
  siteCard('papeleria', 'Papelería', ['#FFFEF7', '#BFDBFE', '#1E3A8A', '#EF4444', '#2563EB', '#FFFFFF', '#2563EB', '#FFFFFF']),
  siteCard('taller-mecanico', 'Taller mecánico', ['#0A0A0A', '#27272A', '#FFFFFF', '#FB7185', '#E11D48', '#FFFFFF', '#E11D48', '#FFFFFF']),
  // Premium
  siteCard('corporativo-circuito', 'Corporativo circuito', ['#050B1F', '#14304F', '#E8F6FF', '#8FB3C9', '#22D3EE', '#050B1F', '#22D3EE', '#050B1F'], 'premium'),
  siteCard('corporativo-titanio', 'Corporativo titanio', ['#0E1116', '#2A313B', '#F1F3F6', '#A6AEBA', '#C7CDD6', '#0E1116', '#F1F3F6', '#0E1116'], 'premium'),
  siteCard('corporativo-red-de-datos', 'Corporativo red de datos', ['#030807', '#12352A', '#E6FFF5', '#86B8A5', '#10B981', '#030807', '#10B981', '#030807'], 'premium'),
  siteCard('floreria', 'Florería', ['#F7F1EA', '#E3D8CB', '#1E3328', '#6C7A70', '#B89458', '#FFFFFF', '#1E3328', '#F7F1EA'], 'premium'),
  siteCard('decoracion-de-eventos', 'Decoración de eventos', ['#FFF8F2', '#EADCD3', '#2B1B3D', '#6F6279', '#C9A45C', '#FFFFFF', '#2B1B3D', '#FFF8F2'], 'premium'),
  siteCard('servicio-de-meseros', 'Servicio de meseros', ['#0B0B0C', '#2C2A26', '#F6F2EA', '#B5AE9F', '#F6E2A8', '#0B0B0C', '#F6F2EA', '#0B0B0C'], 'premium'),
  siteCard('inmobiliaria-de-lujo', 'Inmobiliaria de lujo', ['#10151C', '#2E3744', '#F4F1EB', '#A8ADB5', '#C8B08A', '#10151C', '#C8B08A', '#10151C'], 'premium'),
  siteCard('spa-y-bienestar', 'Spa y bienestar', ['#EFEBE0', '#D8D4C4', '#3B4032', '#6E7363', '#8E9A84', '#FFFFFF', '#3B4032', '#EFEBE0'], 'premium'),
  siteCard('joyeria', 'Joyería', ['#0D0C0A', '#3A352C', '#F5EFE2', '#B0A690', '#D8B878', '#0D0C0A', '#D8B878', '#0D0C0A'], 'premium'),
  siteCard('taqueria-premium', 'Taquería de autor', ['#0E0C0A', '#33291F', '#F3E9DA', '#C9A88E', '#C9A88E', '#0E0C0A', '#F3E9DA', '#0E0C0A'], 'premium'),
  siteCard('abarrotes-premium', 'Abarrotes La Esquina', ['#FBF6EC', '#E0D8C6', '#14213D', '#5B6275', '#1F3A8A', '#FFFFFF', '#1F3A8A', '#FFFFFF'], 'premium'),
  siteCard('polleria-premium', 'Pollos a la brasa', ['#121110', '#33291F', '#F5EDE3', '#E0B596', '#F26B1D', '#121110', '#F26B1D', '#121110'], 'premium'),
  siteCard('carniceria-premium', 'Carnicería de cortes finos', ['#F2EBDD', '#DCCFB8', '#3E0D11', '#7C5A50', '#C9A47A', '#3E0D11', '#3E0D11', '#F2EBDD'], 'premium'),
  siteCard('panaderia-premium', 'Panadería artesanal', ['#F7EFE3', '#E2D3BD', '#3A2412', '#7D6148', '#6B3E1F', '#FFFFFF', '#6B3E1F', '#FFFFFF'], 'premium'),
  siteCard('tortilleria-premium', 'Tortillería artesanal', ['#F3E3B5', '#E0CC98', '#2B2A4C', '#5E5C78', '#2B2A4C', '#F3E3B5', '#2B2A4C', '#F3E3B5'], 'premium'),
  siteCard('fruteria-premium', 'Frutería de la huerta', ['#FFFDF8', '#E3E6D8', '#1F4D2B', '#5F7A65', '#F28C28', '#FFFFFF', '#1F4D2B', '#FFFDF8'], 'premium'),
  siteCard('ferreteria-premium', 'Ferretería industrial', ['#16191D', '#343A42', '#EEF0F2', '#C7CDD4', '#FF6A13', '#16191D', '#FF6A13', '#16191D'], 'premium'),
  siteCard('papeleria-premium', 'Papelería e impresión', ['#FBFAF6', '#DADCE8', '#1B2A6B', '#5D668F', '#FF5E8A', '#FFFFFF', '#1B2A6B', '#FBFAF6'], 'premium'),
  siteCard('taller-mecanico-premium', 'Taller de alto rendimiento', ['#0B0C0E', '#2C2F35', '#F2F2F2', '#B9BCC2', '#F5C518', '#0B0C0E', '#F5C518', '#0B0C0E'], 'premium'),
];

/** Detalle digital: pago único de $300. */
export const SEED_GIFT_PRICE_CENTS = 300_00;

/** Renta mensual por tarjeta: $100 estándar y $200 Premium. */
export const seedNfcPriceTiers: { quantity: NfcQuantityTier; unitPriceCents: number | null; premiumUnitPriceCents: number | null; quoteOnly: boolean }[] = [
  { quantity: 1, unitPriceCents: 100_00, premiumUnitPriceCents: 200_00, quoteOnly: false },
  { quantity: 10, unitPriceCents: 100_00, premiumUnitPriceCents: 200_00, quoteOnly: false },
  { quantity: 25, unitPriceCents: 100_00, premiumUnitPriceCents: 200_00, quoteOnly: false },
  { quantity: 50, unitPriceCents: null, premiumUnitPriceCents: null, quoteOnly: true },
];
