import { BadRequestException } from '@nestjs/common';
import { MAX_CARD_FILES, type NfcCardContent, parseCardContent, parsePhotoSlots, photoSlotsOf, PREMIUM_NFC_DESIGNS, SITE_RENDERED_NFC_DESIGNS } from './nfc-card.content';
import { seedSiteNfcDesigns } from './digital.seed-data';
import { validateCardFiles } from './order-files';

const base: NfcCardContent = {
  nombreNegocio: 'Tacos El Güero', eslogan: '', nombrePersona: 'Don Ramiro', cargo: 'Taquero', descripcion: '', siglas: '', telefono: '33 1111 2222', whatsapp: '', correo: '', sitioWeb: '',
  direccion: 'Av. Juárez 45', direccionCorta: '', notaDireccion: '', mapsUrl: '', instagram: '@tacoselguero', leyendaReverso: '', textoChip: 'Acerca tu celular',
  horario: [[{ abre: '18:00', cierra: '02:00' }], [], [], [], [], [], []], notaHorario: '',
  accesos: [{ tipo: 'llamar', etiqueta: 'Llamar', destino: '' }], ctaTexto: 'Pedir', ctaUrl: '', ctaMensaje: 'Hola', seccionTitulo: 'El menú', seccionTipo: 'lista',
  seccionItems: [{ nombre: 'Taco', detalle: '$20' }, { nombre: 'Gringa', detalle: '$55' }], seccionNota: '', etiquetas: [], galeriaTitulo: '', galeriaUrl: '', cedulaProfesional: '', telefonoUrgencias: '',
  nombreTarjeta: '', cargoTarjeta: '', subtituloPortada: '', seccionAviso: '', enlaceTexto: '', enlaceUrl: '', incluye: [], propiedades: [],
};
const house: NfcCardContent['propiedades'][number] = { nombre: 'Casa Encino', zona: 'Zapopan', precio: '$9 MDP', recamaras: '3', banos: '2', metros: '280 m²', etiqueta: 'Nuevo', foto: 'propiedad1' };

function errorsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof BadRequestException) return [(error.getResponse() as { message: string | string[] }).message].flat();
    throw error;
  }
  return [];
}

describe('contenido de una tarjeta NFC', () => {
  it('acepta el contenido completo y recorta espacios', () => {
    expect(parseCardContent('taqueria', { ...base, nombreNegocio: '  Tacos El Güero ' })).toEqual(base);
  });

  it('exige negocio y teléfono, y de 2 a 6 elementos en la sección', () => {
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, nombreNegocio: ' ', telefono: '', seccionItems: base.seccionItems.slice(0, 1) }))).toEqual([
      'Falta «Nombre del negocio».', 'Falta «Teléfono».', 'La sección debe tener al menos 2 elementos.',
    ]);
    const seven = Array.from({ length: 7 }, () => base.seccionItems[0]);
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, seccionItems: seven }))).toEqual(['La sección admite hasta 6 elementos.']);
    expect(errorsOf(() => parseCardContent('boutique', { ...base, seccionItems: [] }))).toEqual([]);
  });

  it('la cédula es obligatoria en el consultorio', () => {
    expect(errorsOf(() => parseCardContent('consultorio-medico', base))).toEqual(['Falta «Cédula profesional»: es obligatoria.']);
    expect(errorsOf(() => parseCardContent('consultorio-medico', { ...base, cedulaProfesional: '1234567' }))).toEqual([]);
  });

  it('rechaza protocolos peligrosos, claves de más y horas no válidas', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'http://', 'hola mundo']) {
      expect(errorsOf(() => parseCardContent('taqueria', { ...base, ctaUrl: url }))).toEqual(['«Enlace del botón principal» debe ser un enlace como https://…']);
    }
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, accesos: [{ tipo: 'enlace', etiqueta: 'X', destino: 'javascript:alert(1)' }] }))).toHaveLength(1);
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, $where: '1' }))).toHaveLength(1);
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, telefono: { $gt: '' } }))).toHaveLength(1);
    expect(errorsOf(() => parseCardContent('taqueria', { ...base, horario: [[{ abre: '25:00', cierra: '02:00' }], [], [], [], [], [], []] }))).toEqual(['Hay una hora no válida en el horario.']);
    expect(errorsOf(() => parseCardContent('taqueria', null))).toHaveLength(1);
  });

  it('las fotos deben corresponder a los espacios del diseño', () => {
    expect(parsePhotoSlots('boutique', ['foto', 'look2'], 2)).toEqual(['foto', 'look2']);
    expect(errorsOf(() => parsePhotoSlots('taqueria', ['foto'], 1))).toEqual(['Este diseño no lleva fotos.']);
    expect(errorsOf(() => parsePhotoSlots('barberia', ['look1'], 1))).toHaveLength(1);
    expect(errorsOf(() => parsePhotoSlots('boutique', ['foto', 'foto'], 2))).toHaveLength(1);
    expect(errorsOf(() => parsePhotoSlots('boutique', ['foto'], 2))).toHaveLength(1);
  });

  it('las tarjetas anteriores a los Premium, sin los campos nuevos, siguen siendo válidas', () => {
    const { nombreTarjeta: _n, cargoTarjeta: _c, subtituloPortada: _s, seccionAviso: _a, enlaceTexto: _t, enlaceUrl: _u, incluye: _i, propiedades: _p, ...old } = base;
    expect(parseCardContent('taqueria', old)).toEqual(base);
  });
});

describe('diseños Premium', () => {
  it('son 19, se siembran con su nivel y los 16 anteriores quedan en estándar', () => {
    expect(PREMIUM_NFC_DESIGNS).toHaveLength(19);
    expect(seedSiteNfcDesigns.map((d) => d.slug)).toEqual([...SITE_RENDERED_NFC_DESIGNS]);
    expect(seedSiteNfcDesigns.filter((d) => d.nivel === 'premium').map((d) => d.slug)).toEqual([...PREMIUM_NFC_DESIGNS]);
  });

  it('admiten de 2 a 8 elementos; los que llevan foto, tantos como espacios', () => {
    const items = (n: number) => Array.from({ length: n }, () => base.seccionItems[0]!);
    expect(errorsOf(() => parseCardContent('taqueria-premium', { ...base, seccionItems: items(8) }))).toEqual([]);
    expect(errorsOf(() => parseCardContent('taqueria-premium', { ...base, seccionItems: items(9) }))).toEqual(['La sección admite hasta 8 elementos.']);
    expect(errorsOf(() => parseCardContent('taqueria-premium', { ...base, seccionItems: items(1) }))).toHaveLength(1);
    expect(errorsOf(() => parseCardContent('floreria', { ...base, seccionItems: items(4) }))).toEqual(['La sección admite hasta 3 elementos.']);
    expect(errorsOf(() => parseCardContent('joyeria', { ...base, seccionItems: items(2).map((i) => ({ ...i, foto: 'look1' })) }))).toEqual(['Dos elementos usan el mismo espacio de foto.']);
  });

  it('la inmobiliaria necesita al menos una propiedad con nombre y cada una su foto', () => {
    const check = (propiedades: unknown[]) => errorsOf(() => parseCardContent('inmobiliaria-de-lujo', { ...base, propiedades }));
    expect(check([house, { ...house, foto: 'propiedad2' }])).toEqual([]);
    expect(check([])).toEqual(['Agrega al menos una propiedad.']);
    expect(check([{ ...house, nombre: ' ' }])).toEqual(['Hay propiedades sin nombre.']);
    expect(check([house, house])).toEqual(['Dos elementos usan el mismo espacio de foto.']);
    expect(check([{ ...house, foto: 'portada' }])).toHaveLength(1);
  });

  it('cada diseño acepta solo sus espacios y la presentación debe ser un PDF de verdad', () => {
    expect(photoSlotsOf('taqueria-premium')).toEqual(['foto', 'portada']);
    expect(MAX_CARD_FILES).toBe(9);
    expect(errorsOf(() => parsePhotoSlots('spa-y-bienestar', ['presentacion'], 1))).toHaveLength(1);
    const file = (content: string | Buffer, size?: number) => ({ buffer: Buffer.from(content), mimetype: 'application/pdf', size: size ?? content.length });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(validateCardFiles([file(png), file('%PDF-1.7')], ['foto', 'presentacion'])).toEqual(['image/png', 'application/pdf']);
    expect(errorsOf(() => validateCardFiles([file('<html>')], ['presentacion']))).toEqual(['La presentación debe ser un archivo PDF.']);
    expect(errorsOf(() => validateCardFiles([file('%PDF-1.7', 10_000_001)], ['presentacion']))).toEqual(['La presentación pesa más de 10 MB.']);
    expect(errorsOf(() => validateCardFiles([file('%PDF-1.7')], ['foto']))).toEqual(['La foto 1 debe ser JPEG, PNG o WebP.']);
  });
});
