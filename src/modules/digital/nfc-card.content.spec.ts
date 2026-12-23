import { BadRequestException } from '@nestjs/common';
import { type NfcCardContent, parseCardContent, parsePhotoSlots } from './nfc-card.content';

const base: NfcCardContent = {
  nombreNegocio: 'Tacos El Güero', eslogan: '', nombrePersona: 'Don Ramiro', cargo: 'Taquero', descripcion: '', siglas: '', telefono: '33 1111 2222', whatsapp: '', correo: '', sitioWeb: '',
  direccion: 'Av. Juárez 45', direccionCorta: '', notaDireccion: '', mapsUrl: '', instagram: '@tacoselguero', leyendaReverso: '', textoChip: 'Acerca tu celular',
  horario: [[{ abre: '18:00', cierra: '02:00' }], [], [], [], [], [], []], notaHorario: '',
  accesos: [{ tipo: 'llamar', etiqueta: 'Llamar', destino: '' }], ctaTexto: 'Pedir', ctaUrl: '', ctaMensaje: 'Hola', seccionTitulo: 'El menú', seccionTipo: 'lista',
  seccionItems: [{ nombre: 'Taco', detalle: '$20' }, { nombre: 'Gringa', detalle: '$55' }], seccionNota: '', etiquetas: [], galeriaTitulo: '', galeriaUrl: '', cedulaProfesional: '', telefonoUrgencias: '',
};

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
});
