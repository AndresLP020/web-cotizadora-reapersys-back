/**
 * Plataforma multi-negocio del punto de venta (SaaS).
 *
 * - Base de control (POS_PLATAFORMA_DB_NAME, por defecto "pos_plataforma"): negocios y cuentas de acceso.
 * - Cada negocio guarda sus datos (productos, ventas, nóminas…) en su propia base de datos.
 * - Las cuentas tienen un usuario único en toda la plataforma (correo o nombre de usuario): al iniciar sesión
 *   se sabe a qué negocio pertenecen sin pedir un código de negocio.
 *
 * Los negocios, sus administradores y la contraseña del modo administrador se crean y gestionan solo desde el
 * panel administrativo de la cotizadora (API de NestJS → src/pos/pos-platform.service.ts): al arrancar no se
 * crea ningún negocio ni cuenta.
 */
import mongoose from './mongoose.js';
import { conexionDeBase, DB_PLATAFORMA } from './db.js';
import { ejecutarEnNegocio } from './contexto.js';
import { hashPassword } from './auth.js';
import { migrarDatos } from './migraciones.js';
import { publicarInicial } from './tienda/config.js';
import { normalizarPermisos } from './permisos.js';
import { HttpError, texto } from './utils.js';


export const MIN_PASSWORD = 8;
const USUARIO_RE = /^[a-z0-9][a-z0-9._@+-]{2,99}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const ESTADOS = ['activo', 'suspendido'];
export const ROLES = ['propietario', 'empleado'];
/**
 * Plan contratado:
 * - 'pos': solo punto de venta, sin tienda.
 * - 'tienda': catálogo público con su propio panel (/tienda/<slug>/admin); no entra al POS.
 * - 'combinada': POS y tienda con el mismo catálogo e inventario; la tienda se configura desde el POS.
 * Los negocios anteriores a los planes son 'pos'.
 */
export const PLANES = ['pos', 'tienda', 'combinada'];
export const planDe = (negocio) => (PLANES.includes(negocio?.plan) ? negocio.plan : 'pos');
export const incluyeTienda = (negocio) => planDe(negocio) !== 'pos';
export const incluyeCaja = (negocio) => planDe(negocio) !== 'tienda';

// ---------------------------------------------------------------------------
// Modelos de la base de control
// ---------------------------------------------------------------------------

const permisosSchema = new mongoose.Schema(
  {
    hacerVentas: { type: Boolean, default: true },
    darDeBajaProductos: { type: Boolean, default: false },
    actualizarProductos: { type: Boolean, default: true },
    borrarProductos: { type: Boolean, default: false },
    cobrarEnCaja: { type: Boolean, default: false },
  },
  { _id: false }
);

const negocioSchema = new mongoose.Schema(
  {
    id: { type: Number, required: true, unique: true },
    slug: { type: String, required: true, unique: true },
    nombre: { type: String, required: true },
    /** Cliente de la cotizadora al que pertenece (ObjectId en texto). */
    clienteId: { type: String, default: null },
    dbName: { type: String, required: true, unique: true },
    estado: { type: String, enum: ESTADOS, default: 'activo' },
    plan: { type: String, enum: PLANES, default: 'pos' },
    /** Dirección pública de la tienda (/tienda/<slug>). Se asigna al contratar un plan con tienda; solo ReaperSys la cambia. */
    tiendaSlug: { type: String, unique: true, sparse: true },
    /** Contraseña del "Modo administrador" (hash scrypt). */
    adminPassword: { type: String, default: '' },
  },
  { timestamps: true, collection: 'negocios' }
);

const cuentaSchema = new mongoose.Schema(
  {
    id: { type: Number, required: true, unique: true },
    usuario: { type: String, required: true, unique: true },
    negocioId: { type: Number, required: true, index: true },
    nombre: { type: String, default: '' },
    telefono: { type: String, default: '' },
    rol: { type: String, enum: ROLES, default: 'empleado' },
    password: { type: String, required: true },
    permisos: permisosSchema,
    activo: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'cuentas' }
);

const contadorSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false, collection: 'contadores' });

let control = null;
function modelos() {
  if (!control) {
    const conn = conexionDeBase(DB_PLATAFORMA);
    control = {
      Negocio: conn.model('Negocio', negocioSchema),
      Cuenta: conn.model('Cuenta', cuentaSchema),
      Contador: conn.model('Contador', contadorSchema),
    };
  }
  return control;
}

async function siguienteId(nombre) {
  const doc = await modelos().Contador.findOneAndUpdate({ _id: nombre }, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return doc.seq;
}

// ---------------------------------------------------------------------------
// Validaciones
// ---------------------------------------------------------------------------

export function normalizarUsuario(valor) {
  const u = String(valor ?? '').trim().toLowerCase();
  if (!USUARIO_RE.test(u)) {
    throw new HttpError(400, 'El usuario debe ser un correo o un nombre de usuario de 3 a 100 caracteres (letras, números y . _ @ + -).');
  }
  return u;
}

function validarPassword(password, campo = 'La contraseña') {
  const p = String(password ?? '');
  if (p.length < MIN_PASSWORD) throw new HttpError(400, `${campo} debe tener al menos ${MIN_PASSWORD} caracteres.`);
  if (p.length > 128) throw new HttpError(400, `${campo} es demasiado larga.`);
  return p;
}

export function slugDe(textoLibre) {
  return String(textoLibre ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Primer candidato libre: base, base-2, base-3… (siempre de 40 caracteres como máximo). */
async function primerLibre(base, estaLibre) {
  for (let i = 1; i <= 500; i++) {
    const candidato = i === 1 ? base : `${base.slice(0, 40 - String(i).length - 1).replace(/-+$/, '')}-${i}`;
    if (await estaLibre(candidato)) return candidato;
  }
  throw new HttpError(409, 'No se encontró una dirección libre con ese nombre. Escribe otra.');
}

/** Direcciones del sitio con las que se entregan los accesos de cada plan. */
export function urlsDe(negocio) {
  const sitio = (process.env.PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const tienda = incluyeTienda(negocio) && negocio.tiendaSlug ? `${sitio}/tienda/${negocio.tiendaSlug}` : null;
  return { tienda, administracion: tienda && !incluyeCaja(negocio) ? `${tienda}/admin` : null, pos: incluyeCaja(negocio) ? `${sitio}/pos/login` : null };
}

/** Respuesta del POS a una cuenta de Tienda virtual: ese plan se administra en su propio panel. */
export const usaTienda = (negocio) => ({
  error: 'Tu plan es Tienda virtual: no incluye el punto de venta. Administra tu catálogo desde tu tienda.',
  codigo: 'usa_tienda',
  administracion: negocio.tiendaSlug ? `/tienda/${negocio.tiendaSlug}/admin` : null,
});

function validarNombre(nombre) {
  const n = texto(nombre, 120);
  if (n.length < 2) throw new HttpError(400, 'El nombre del negocio debe tener al menos 2 caracteres.');
  return n;
}

// ---------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------

function vistaNegocio(n, totales) {
  return {
    id: n.id,
    _id: String(n._id),
    slug: n.slug,
    nombre: n.nombre,
    clienteId: n.clienteId || null,
    estado: n.estado,
    plan: planDe(n),
    tiendaSlug: n.tiendaSlug || null,
    urls: urlsDe(n),
    baseDatos: n.dbName,
    tieneAdminPassword: Boolean(n.adminPassword),
    cuentas: totales?.cuentas ?? 0,
    propietarios: totales?.propietarios ?? 0,
    creadoEn: n.createdAt,
    actualizadoEn: n.updatedAt,
  };
}

function vistaCuenta(c) {
  return {
    id: c.id,
    _id: String(c._id),
    usuario: c.usuario,
    negocioId: c.negocioId,
    nombre: c.nombre || '',
    telefono: c.telefono || '',
    rol: c.rol,
    activo: c.activo !== false,
    permisos: normalizarPermisos(c.permisos),
    creadoEn: c.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Contexto de las peticiones del POS
// ---------------------------------------------------------------------------

const preparados = new Map();

/** Aplica una sola vez por proceso las migraciones de datos del negocio (idempotentes). */
function prepararNegocio(negocio, conexion) {
  if (!preparados.has(negocio.dbName)) {
    const tarea = ejecutarEnNegocio({ negocio, conexion }, () => migrarDatos()).catch((err) => {
      preparados.delete(negocio.dbName);
      console.error(`[pos][migración] ${negocio.slug}:`, err);
    });
    preparados.set(negocio.dbName, tarea);
  }
  return preparados.get(negocio.dbName);
}

/** Contexto (negocio + conexión) para ejecutar la petición en la base del negocio. */
export async function contextoDeNegocio(negocio) {
  const conexion = conexionDeBase(negocio.dbName);
  await prepararNegocio(negocio, conexion);
  return { negocio, conexion };
}

export async function buscarCuentaPorUsuario(usuario) {
  return modelos().Cuenta.findOne({ usuario: String(usuario ?? '').trim().toLowerCase() });
}

export async function buscarCuentaYNegocio(cuentaId) {
  const { Cuenta, Negocio } = modelos();
  const cuenta = await Cuenta.findOne({ id: Number(cuentaId) }).lean();
  if (!cuenta) return { cuenta: null, negocio: null };
  const negocio = await Negocio.findOne({ id: cuenta.negocioId }).lean();
  return { cuenta, negocio };
}

export async function buscarNegocio(id) {
  return modelos().Negocio.findOne({ id: Number(id) }).lean();
}

/** Negocio dueño de una tienda publicada. */
export async function buscarNegocioPorTienda(slug) {
  const s = String(slug ?? '').toLowerCase();
  return SLUG_RE.test(s) ? modelos().Negocio.findOne({ tiendaSlug: s }).lean() : null;
}

const SLUGS_RESERVADOS = ['vista-previa', 'admin'];

export function validarSlugTienda(valor) {
  const s = String(valor ?? '').trim().toLowerCase();
  if (s.length < 3 || !SLUG_RE.test(s)) {
    throw new HttpError(400, 'La dirección de la tienda debe tener de 3 a 40 letras minúsculas, números o guiones (sin guion al inicio o al final).');
  }
  if (SLUGS_RESERVADOS.includes(s)) throw new HttpError(400, 'Esa dirección está reservada. Elige otra.');
  return s;
}

/** Reserva la dirección pública. El índice único decide si dos negocios piden la misma a la vez. */
async function asignarSlugTienda(negocioId, slug) {
  try {
    await modelos().Negocio.updateOne({ id: Number(negocioId) }, { $set: { tiendaSlug: slug } });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'Esa dirección ya la usa otra tienda. Elige otra.');
    throw err;
  }
}

/**
 * Deja lista la tienda de un negocio cuyo plan la incluye: dirección generada de su nombre y catálogo publicado.
 * Es idempotente: respeta la dirección y la publicación que ya existan.
 */
async function prepararTienda(negocioId, { publicar = true } = {}) {
  const { Negocio } = modelos();
  let negocio = await buscarNegocio(negocioId);
  if (!negocio || !incluyeTienda(negocio)) return;
  for (let intento = 0; !negocio.tiendaSlug && intento < 5; intento++) {
    const nombre = slugDe(negocio.nombre) || negocio.slug;
    const base = nombre.length < 3 || SLUGS_RESERVADOS.includes(nombre) ? `tienda-${nombre}`.slice(0, 40) : nombre;
    const slug = await primerLibre(base, async (s) => !(await Negocio.exists({ tiendaSlug: s })));
    try {
      await asignarSlugTienda(negocio.id, slug);
    } catch (err) {
      if (err.status !== 409) throw err;
    }
    negocio = await buscarNegocio(negocioId);
  }
  if (publicar) await ejecutarEnNegocio(await contextoDeNegocio(negocio), () => publicarInicial());
}

/** Al arrancar: da dirección a las tiendas anteriores que no la tenían. Las combinadas sin publicar siguen sin publicarse. */
export async function migrarTiendas() {
  const pendientes = await modelos().Negocio.find({ plan: { $in: ['tienda', 'combinada'] }, tiendaSlug: { $exists: false } }).select('id plan').lean();
  for (const n of pendientes) await prepararTienda(n.id, { publicar: n.plan === 'tienda' });
  if (pendientes.length) console.log(`[migración] ${pendientes.length} tienda(s) con dirección asignada`);
}

/** Guarda el hash nuevo de una cuenta (cuando se migra una contraseña antigua). */
export async function actualizarHashCuenta(cuentaId, hash) {
  await modelos().Cuenta.updateOne({ id: cuentaId }, { $set: { password: hash } });
}

// ---------------------------------------------------------------------------
// Administración de negocios (panel de la cotizadora)
// ---------------------------------------------------------------------------

async function totalesPorNegocio() {
  const filas = await modelos().Cuenta.aggregate([
    { $group: { _id: '$negocioId', cuentas: { $sum: 1 }, propietarios: { $sum: { $cond: [{ $eq: ['$rol', 'propietario'] }, 1, 0] } } } },
  ]);
  return new Map(filas.map((f) => [f._id, f]));
}

export async function listarNegocios() {
  const [negocios, totales] = await Promise.all([modelos().Negocio.find().sort({ nombre: 1 }).lean(), totalesPorNegocio()]);
  return negocios.map((n) => vistaNegocio(n, totales.get(n.id)));
}

export async function obtenerNegocio(id) {
  const n = await buscarNegocio(id);
  if (!n) throw new HttpError(404, 'Negocio no encontrado.');
  const totales = await totalesPorNegocio();
  return vistaNegocio(n, totales.get(n.id));
}

async function asegurarUsuarioLibre(usuario, excepto = null) {
  const otro = await modelos().Cuenta.findOne({ usuario }).lean();
  if (otro && otro.id !== excepto) throw new HttpError(409, 'Ese usuario ya está registrado en el punto de venta.');
}

/**
 * Crea un negocio con su base de datos, su administrador (propietario) y, si el plan incluye el POS, la contraseña
 * del modo administrador. Los planes con tienda nacen con su dirección asignada y publicada.
 * datos: { nombre, slug?, clienteId?, plan?, adminPassword?, propietario: { nombre, usuario, password, telefono? } }
 */
export async function crearNegocio(datos) {
  const { Negocio, Cuenta } = modelos();
  const nombre = validarNombre(datos?.nombre);
  const pedido = slugDe(datos?.slug || nombre);
  if (!SLUG_RE.test(pedido)) throw new HttpError(400, 'El identificador del negocio no es válido (letras, números y guiones).');
  const baseDe = (s) => `pos_${s.replace(/-/g, '_')}`;
  const libre = async (s) => baseDe(s) !== DB_PLATAFORMA && !(await Negocio.exists({ $or: [{ slug: s }, { dbName: baseDe(s) }] }));
  // Dos negocios pueden llamarse igual; un identificador escrito a mano sí debe ser único.
  if (datos?.slug && !(await libre(pedido))) throw new HttpError(409, 'Ya existe un negocio con ese identificador.');
  const slug = await primerLibre(pedido, libre);
  const dbName = baseDe(slug);

  if (datos?.plan != null && !PLANES.includes(datos.plan)) throw new HttpError(400, 'Plan inválido.');
  const plan = datos?.plan ?? 'pos';
  // La tienda sola no usa el modo administrador del POS.
  const adminPassword = plan === 'tienda' ? '' : validarPassword(datos?.adminPassword, 'La contraseña del modo administrador');
  const p = datos?.propietario || {};
  const usuario = normalizarUsuario(p.usuario);
  const password = validarPassword(p.password);
  await asegurarUsuarioLibre(usuario);

  const negocio = await Negocio.create({
    id: await siguienteId('negocio'),
    slug,
    nombre,
    clienteId: datos?.clienteId ? String(datos.clienteId) : null,
    dbName,
    plan,
    adminPassword: adminPassword ? await hashPassword(adminPassword) : '',
  });
  try {
    await Cuenta.create({
      id: await siguienteId('cuenta'),
      usuario,
      negocioId: negocio.id,
      nombre: texto(p.nombre, 120) || 'Administrador',
      telefono: texto(p.telefono, 40),
      rol: 'propietario',
      password: await hashPassword(password),
    });
  } catch (err) {
    // Sin administrador el negocio quedaría inaccesible: se revierte.
    await Negocio.deleteOne({ _id: negocio._id });
    if (err.code === 11000) throw new HttpError(409, 'Ese usuario ya está registrado en el punto de venta.');
    throw err;
  }
  await prepararTienda(negocio.id);
  return obtenerNegocio(negocio.id);
}

/** cambios: { nombre?, estado?, plan?, clienteId?, tiendaSlug? } */
export async function actualizarNegocio(id, cambios) {
  const { Negocio } = modelos();
  const n = await Negocio.findOne({ id: Number(id) });
  if (!n) throw new HttpError(404, 'Negocio no encontrado.');
  if (cambios?.nombre != null) n.nombre = validarNombre(cambios.nombre);
  if (cambios?.estado != null) {
    if (!ESTADOS.includes(cambios.estado)) throw new HttpError(400, 'Estado inválido.');
    n.estado = cambios.estado;
  }
  if (cambios?.plan != null) {
    if (!PLANES.includes(cambios.plan)) throw new HttpError(400, 'Plan inválido.');
    n.plan = cambios.plan;
  }
  if (cambios?.clienteId !== undefined) n.clienteId = cambios.clienteId ? String(cambios.clienteId) : null;
  if (cambios?.tiendaSlug != null) {
    if (!incluyeTienda(n)) throw new HttpError(400, 'El plan de este negocio no incluye tienda en línea.');
    const slug = validarSlugTienda(cambios.tiendaSlug);
    if (slug !== n.tiendaSlug) await asignarSlugTienda(n.id, slug);
  }
  const estrenaTienda = n.isModified('plan') && incluyeTienda(n);
  await n.save();
  if (estrenaTienda) await prepararTienda(n.id);
  return obtenerNegocio(n.id);
}

export async function cambiarPasswordAdmin(id, password) {
  const { Negocio } = modelos();
  const p = validarPassword(password, 'La contraseña del modo administrador');
  const r = await Negocio.updateOne({ id: Number(id) }, { $set: { adminPassword: await hashPassword(p) } });
  if (r.matchedCount === 0) throw new HttpError(404, 'Negocio no encontrado.');
  return obtenerNegocio(id);
}

// ---------------------------------------------------------------------------
// Cuentas (usuarios del POS)
// ---------------------------------------------------------------------------

export async function listarCuentas(negocioId, { rol } = {}) {
  const filtro = { negocioId: Number(negocioId), ...(rol ? { rol } : {}) };
  const cuentas = await modelos().Cuenta.find(filtro).sort({ rol: -1, id: 1 }).lean();
  return cuentas.map(vistaCuenta);
}

/** datos: { usuario, password, nombre?, telefono?, rol?, permisos? } */
export async function crearCuenta(negocioId, datos) {
  const { Cuenta } = modelos();
  const negocio = await buscarNegocio(negocioId);
  if (!negocio) throw new HttpError(404, 'Negocio no encontrado.');
  const usuario = normalizarUsuario(datos?.usuario);
  const password = validarPassword(datos?.password);
  const rol = datos?.rol ?? 'empleado';
  if (!ROLES.includes(rol)) throw new HttpError(400, 'Rol inválido.');
  await asegurarUsuarioLibre(usuario);
  try {
    const cuenta = await Cuenta.create({
      id: await siguienteId('cuenta'),
      usuario,
      negocioId: negocio.id,
      nombre: texto(datos?.nombre, 120),
      telefono: texto(datos?.telefono, 40),
      rol,
      password: await hashPassword(password),
      permisos: normalizarPermisos(datos?.permisos),
    });
    return vistaCuenta(cuenta.toObject());
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'Ese usuario ya está registrado en el punto de venta.');
    throw err;
  }
}

async function propietariosActivos(negocioId, exceptoId) {
  return modelos().Cuenta.countDocuments({ negocioId, rol: 'propietario', activo: { $ne: false }, id: { $ne: exceptoId } });
}

/**
 * cambios: { usuario?, password?, nombre?, telefono?, rol?, permisos?, activo? }
 * `negocioId` (opcional) restringe la operación a las cuentas de ese negocio.
 */
export async function actualizarCuenta(cuentaId, cambios, { negocioId } = {}) {
  const { Cuenta } = modelos();
  const c = await Cuenta.findOne({ id: Number(cuentaId), ...(negocioId != null ? { negocioId: Number(negocioId) } : {}) });
  if (!c) throw new HttpError(404, 'Usuario no encontrado.');
  if (cambios?.usuario != null) {
    const usuario = normalizarUsuario(cambios.usuario);
    await asegurarUsuarioLibre(usuario, c.id);
    c.usuario = usuario;
  }
  if (cambios?.password != null && String(cambios.password).length > 0) c.password = await hashPassword(validarPassword(cambios.password));
  if (cambios?.nombre != null) c.nombre = texto(cambios.nombre, 120);
  if (cambios?.telefono != null) c.telefono = texto(cambios.telefono, 40);
  if (cambios?.permisos != null) c.permisos = normalizarPermisos(cambios.permisos);
  const dejaDeSerPropietario = (cambios?.rol != null && cambios.rol !== 'propietario') || cambios?.activo === false;
  if (c.rol === 'propietario' && dejaDeSerPropietario && (await propietariosActivos(c.negocioId, c.id)) === 0) {
    throw new HttpError(400, 'El negocio debe conservar al menos un administrador activo.');
  }
  if (cambios?.rol != null) {
    if (!ROLES.includes(cambios.rol)) throw new HttpError(400, 'Rol inválido.');
    c.rol = cambios.rol;
  }
  if (cambios?.activo != null) c.activo = Boolean(cambios.activo);
  try {
    await c.save();
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'Ese usuario ya está registrado en el punto de venta.');
    throw err;
  }
  return vistaCuenta(c.toObject());
}

export async function eliminarCuenta(cuentaId, { negocioId } = {}) {
  const { Cuenta } = modelos();
  const c = await Cuenta.findOne({ id: Number(cuentaId), ...(negocioId != null ? { negocioId: Number(negocioId) } : {}) }).lean();
  if (!c) throw new HttpError(404, 'Usuario no encontrado.');
  if (c.rol === 'propietario' && c.activo !== false && (await propietariosActivos(c.negocioId, c.id)) === 0) {
    throw new HttpError(400, 'El negocio debe conservar al menos un administrador activo.');
  }
  await Cuenta.deleteOne({ _id: c._id });
  return vistaCuenta(c);
}
