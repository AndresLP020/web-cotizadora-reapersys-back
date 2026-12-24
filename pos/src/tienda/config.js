import { contextoActual } from '../contexto.js';
import { ConfigTienda } from '../models/ConfigTienda.js';
import { incluyeCaja } from '../plataforma.js';
import { HttpError, numero, redondear2, texto } from '../utils.js';

export const MODOS = ['pos', 'catalogo'];
export const DISTRIBUCIONES = ['cuadricula', 'editorial', 'lista'];
export const TEMAS = ['claro', 'oscuro'];
const ID_ARCHIVO = /^[a-f0-9]{24}$/;

export function configInicial(negocio) {
  return {
    enabled: true,
    slug: negocio.tiendaSlug || negocio.slug,
    mode: 'catalogo',
    layout: 'cuadricula',
    theme: 'claro',
    accent: '#B08D57',
    showPrices: true,
    showStock: false,
    marca: { nombre: negocio.nombre, logo: '', lema: '', ciudad: '' },
    portada: { overline: '', titulo: `Bienvenido a ${negocio.nombre}`, subtitulo: '', productoId: null },
    anuncio: '',
    contacto: { whatsapp: '', correo: '', direccion: '', horario: '', instagram: '', facebook: '', correoAvisos: '' },
    entrega: { domicilio: false, costo: 0, gratisDesde: 0, recoger: true },
    pago: { transferencia: false, banco: '', clabe: '', titular: '', efectivo: true },
    seo: { titulo: '', descripcion: '' },
  };
}

/** Dígito de control de la CLABE (pesos 3, 7, 1). */
export function clabeValida(clabe) {
  if (!/^\d{18}$/.test(clabe)) return false;
  const suma = [...clabe.slice(0, 17)].reduce((s, d, i) => s + ((Number(d) * [3, 7, 1][i % 3]) % 10), 0);
  return (10 - (suma % 10)) % 10 === Number(clabe[17]);
}

/** Teléfono en formato internacional sin signos. Diez dígitos se toman como un número de México. */
export function normalizarTelefono(valor) {
  const d = String(valor ?? '').replace(/\D/g, '');
  return d.length === 10 ? `52${d}` : d;
}

const uno = (valor, lista, campo) => {
  if (!lista.includes(valor)) throw new HttpError(400, `${campo}: opción inválida`);
  return valor;
};
const importe = (valor, campo) => {
  const n = numero(valor === '' || valor == null ? 0 : valor, NaN);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpError(400, `${campo} no es válido`);
  return redondear2(n);
};

const CORREO_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Acepta el usuario, "@usuario" o el enlace completo y guarda solo la parte propia del negocio. */
function red(valor, dominios, patron, nombre) {
  let v = texto(valor, 200).replace(/^https?:\/\//i, '').replace(/^(www|m|web)\./i, '');
  const dominio = dominios.find((d) => v.toLowerCase().startsWith(`${d}/`));
  if (dominio) v = v.slice(dominio.length + 1);
  v = v.replace(/^@/, '').replace(/\/+$/, '');
  if (dominio === 'instagram.com') v = v.split(/[/?]/)[0];
  if (v && !patron.test(v)) throw new HttpError(400, `${nombre}: escribe el usuario o el enlace de tu página`);
  return v;
}

/** Limpia lo que manda el panel. El borrador puede estar incompleto; lo obligatorio se exige al publicar. */
export function normalizarConfig(entrada, base) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const seccion = (k) => ({ ...base[k], ...(e[k] && typeof e[k] === 'object' ? e[k] : {}) });
  const c = { ...base, ...e };
  const marca = seccion('marca');
  const portada = seccion('portada');
  const contacto = seccion('contacto');
  const entrega = seccion('entrega');
  const pago = seccion('pago');
  const seo = seccion('seo');
  // La Tienda virtual es solo un catálogo de exhibición, sin importar lo que se haya guardado antes con otro plan.
  const soloCatalogo = !incluyeCaja(contextoActual().negocio);
  const mode = soloCatalogo ? 'catalogo' : uno(c.mode, MODOS, 'Modo de venta');
  const accent = String(c.accent ?? '').toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(accent)) throw new HttpError(400, 'El color de marca no es válido');
  const productoId = portada.productoId == null || portada.productoId === '' ? null : Number(portada.productoId);
  if (productoId !== null && !Number.isInteger(productoId)) throw new HttpError(400, 'El producto destacado no es válido');
  const logo = texto(marca.logo, 24);
  if (logo && !ID_ARCHIVO.test(logo)) throw new HttpError(400, 'El logo no es válido');
  return {
    enabled: soloCatalogo || c.enabled !== false,
    slug: base.slug,
    mode,
    layout: uno(c.layout, DISTRIBUCIONES, 'Distribución'),
    theme: uno(c.theme, TEMAS, 'Estilo'),
    accent,
    showPrices: c.showPrices !== false,
    // Al vender en línea las existencias se muestran siempre.
    showStock: mode === 'pos' ? true : !soloCatalogo && c.showStock === true,
    marca: { nombre: texto(marca.nombre, 60), logo, lema: texto(marca.lema, 80), ciudad: texto(marca.ciudad, 60) },
    portada: { overline: texto(portada.overline, 60), titulo: texto(portada.titulo, 90), subtitulo: texto(portada.subtitulo, 200), productoId },
    anuncio: texto(c.anuncio, 90),
    contacto: {
      whatsapp: normalizarTelefono(contacto.whatsapp).slice(0, 20),
      correo: texto(contacto.correo, 120).toLowerCase(),
      direccion: texto(contacto.direccion, 160),
      horario: texto(contacto.horario, 120),
      instagram: red(contacto.instagram, ['instagram.com'], /^[A-Za-z0-9._]{1,30}$/, 'Instagram'),
      facebook: red(contacto.facebook, ['facebook.com', 'fb.com'], /^[A-Za-z0-9][A-Za-z0-9._/?=&-]{0,119}$/, 'Facebook'),
      correoAvisos: texto(contacto.correoAvisos, 120).toLowerCase(),
    },
    entrega: {
      domicilio: entrega.domicilio === true,
      costo: importe(entrega.costo, 'El costo de envío'),
      gratisDesde: importe(entrega.gratisDesde, 'El monto para envío gratis'),
      recoger: entrega.recoger === true,
    },
    pago: {
      transferencia: pago.transferencia === true,
      banco: texto(pago.banco, 60),
      clabe: String(pago.clabe ?? '').replace(/\D/g, '').slice(0, 18),
      titular: texto(pago.titular, 100),
      efectivo: pago.efectivo === true,
    },
    seo: { titulo: texto(seo.titulo, 70), descripcion: texto(seo.descripcion, 170) },
  };
}

/** ¿Se puede comprar en línea? Sin precios visibles la tienda solo recibe consultas. */
export const vendeEnLinea = (c) => c.mode === 'pos' && c.showPrices;

/** Lo que falta para publicar. Lista vacía = listo. */
export function problemasParaPublicar(c) {
  const p = [];
  if (c.marca.nombre.length < 2) p.push('Escribe el nombre visible de la tienda.');
  if (c.contacto.whatsapp && !/^\d{11,15}$/.test(c.contacto.whatsapp)) p.push('El WhatsApp debe tener 10 dígitos, o el número completo con lada internacional.');
  if (!c.contacto.whatsapp && !vendeEnLinea(c)) p.push('El WhatsApp es obligatorio: ahí llegan las consultas de tus clientes.');
  if (c.contacto.correo && !CORREO_RE.test(c.contacto.correo)) p.push('El correo de contacto no es válido.');
  if (c.contacto.correoAvisos && !CORREO_RE.test(c.contacto.correoAvisos)) p.push('El correo para avisos no es válido.');
  if (vendeEnLinea(c)) {
    if (!c.entrega.domicilio && !c.entrega.recoger) p.push('Activa al menos una forma de entrega.');
    if (!c.pago.transferencia && !c.pago.efectivo) p.push('Activa al menos una forma de pago.');
    if (c.pago.transferencia) {
      if (!c.pago.banco || !c.pago.titular) p.push('Escribe el banco y el titular para recibir transferencias.');
      if (!clabeValida(c.pago.clabe)) p.push('La CLABE no es válida: revisa los 18 dígitos.');
    }
  }
  return p;
}

export async function obtenerDocumento() {
  const doc = await ConfigTienda.findOneAndUpdate({ clave: 'tienda' }, { $setOnInsert: { clave: 'tienda' } }, { upsert: true, returnDocument: 'after' }).lean();
  const base = configInicial(contextoActual().negocio);
  return { ...doc, borrador: normalizarConfig(doc.borrador, base), publicada: doc.publicada ? normalizarConfig(doc.publicada, base) : null };
}

/** Publica la configuración inicial si la tienda nunca se ha publicado. El WhatsApp se pide después, en su panel. */
export async function publicarInicial() {
  const { borrador, publicada } = await obtenerDocumento();
  if (publicada) return;
  await ConfigTienda.updateOne({ clave: 'tienda', publicada: null }, { $set: { borrador, publicada: borrador, publicadaEn: new Date() } });
}

export async function obtenerPublicada() {
  const doc = await ConfigTienda.findOne({ clave: 'tienda' }).lean();
  return doc?.publicada ? normalizarConfig(doc.publicada, configInicial(contextoActual().negocio)) : null;
}

/** Configuración sin datos internos. Los datos bancarios solo salen si la tienda cobra por transferencia. */
export function configPublica(c) {
  const vende = vendeEnLinea(c);
  const { correoAvisos: _correo, ...contacto } = c.contacto;
  return {
    slug: c.slug,
    // A dónde lleva el botón "Administración": el panel propio de la tienda o el inicio de sesión del POS.
    administracion: incluyeCaja(contextoActual().negocio) ? 'pos' : 'tienda',
    mode: c.mode,
    vende,
    layout: c.layout,
    theme: c.theme,
    accent: c.accent,
    showPrices: c.showPrices,
    showStock: c.showStock,
    marca: c.marca,
    portada: c.portada,
    anuncio: c.anuncio,
    contacto,
    entrega: vende ? c.entrega : null,
    pago: vende ? (c.pago.transferencia ? c.pago : { transferencia: false, efectivo: c.pago.efectivo }) : null,
    seo: c.seo,
  };
}
