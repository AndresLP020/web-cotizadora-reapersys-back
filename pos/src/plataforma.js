/**
 * Plataforma multi-negocio del punto de venta (SaaS).
 *
 * - Base de control (POS_PLATAFORMA_DB_NAME, por defecto "pos_plataforma"): negocios y cuentas de acceso.
 * - Cada negocio guarda sus datos (productos, ventas, nóminas…) en su propia base de datos.
 * - Las cuentas tienen un usuario único en toda la plataforma (correo o nombre de usuario): al iniciar sesión
 *   se sabe a qué negocio pertenecen sin pedir un código de negocio.
 *
 * Los negocios, sus administradores y la contraseña del modo administrador se gestionan desde el panel
 * administrativo de la cotizadora (API de NestJS → src/pos/pos-platform.service.ts).
 */
import mongoose from './mongoose.js';
import { conexionDeBase } from './db.js';
import { ejecutarEnNegocio } from './contexto.js';
import { hashPassword, esHash } from './auth.js';
import { migrarDatos } from './migraciones.js';
import { normalizarPermisos } from './permisos.js';
import { HttpError, texto } from './utils.js';

const DB_PLATAFORMA = (process.env.POS_PLATAFORMA_DB_NAME || 'pos_plataforma').trim();
export const MIN_PASSWORD = 8;
const USUARIO_RE = /^[a-z0-9][a-z0-9._@+-]{2,99}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const ESTADOS = ['activo', 'suspendido'];
export const ROLES = ['propietario', 'empleado'];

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
    /** Contraseña del "Modo administrador" (hash scrypt). */
    adminPassword: { type: String, default: '' },
    /** Solo el negocio migrado del POS original trae sus logos de ticket por defecto. */
    logosIniciales: { type: Boolean, default: false },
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
 * Crea un negocio con su base de datos, su administrador (propietario) y la contraseña del modo administrador.
 * datos: { nombre, slug?, clienteId?, adminPassword, propietario: { nombre, usuario, password, telefono? } }
 */
export async function crearNegocio(datos) {
  const { Negocio, Cuenta } = modelos();
  const nombre = validarNombre(datos?.nombre);
  const slug = slugDe(datos?.slug || nombre);
  if (!SLUG_RE.test(slug)) throw new HttpError(400, 'El identificador del negocio no es válido (letras, números y guiones).');
  if (await Negocio.exists({ slug })) throw new HttpError(409, 'Ya existe un negocio con ese identificador.');
  const dbName = `pos_${slug.replace(/-/g, '_')}`;
  if (dbName === DB_PLATAFORMA || (await Negocio.exists({ dbName }))) throw new HttpError(409, 'Ya existe un negocio con ese identificador.');

  const adminPassword = validarPassword(datos?.adminPassword, 'La contraseña del modo administrador');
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
    adminPassword: await hashPassword(adminPassword),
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
  return obtenerNegocio(negocio.id);
}

/** cambios: { nombre?, estado?, clienteId? } */
export async function actualizarNegocio(id, cambios) {
  const { Negocio } = modelos();
  const n = await Negocio.findOne({ id: Number(id) });
  if (!n) throw new HttpError(404, 'Negocio no encontrado.');
  if (cambios?.nombre != null) n.nombre = validarNombre(cambios.nombre);
  if (cambios?.estado != null) {
    if (!ESTADOS.includes(cambios.estado)) throw new HttpError(400, 'Estado inválido.');
    n.estado = cambios.estado;
  }
  if (cambios?.clienteId !== undefined) n.clienteId = cambios.clienteId ? String(cambios.clienteId) : null;
  await n.save();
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

// ---------------------------------------------------------------------------
// Migración del POS de un solo negocio
// ---------------------------------------------------------------------------

/**
 * La primera vez que arranca la plataforma, convierte el POS original (un solo negocio, configurado con
 * variables de entorno) en el primer negocio: sus datos se quedan en la base original, el usuario principal
 * (POS_LOGIN_USER / POS_LOGIN_PASSWORD) pasa a ser su administrador, POS_ADMIN_PASSWORD la contraseña del
 * modo administrador y los usuarios creados en Configuración se convierten en cuentas del negocio.
 */
export async function migrarNegocioInicial({ loginUser, loginPassword, adminPassword }) {
  const { Negocio, Cuenta } = modelos();
  await Promise.all([Negocio.init(), Cuenta.init()]);
  if ((await Negocio.estimatedDocumentCount()) > 0) return null;

  const dbName = mongoose.connection.name;
  const db = mongoose.connection.db;
  const conDatos = (await db.listCollections({}, { nameOnly: true }).toArray()).length > 0;
  const enProduccion = process.env.NODE_ENV === 'production';
  // En producción solo se crea si hay datos que conservar o credenciales configuradas.
  if (enProduccion && !conDatos && !loginPassword) return null;

  const nombre = (process.env.POS_NEGOCIO_INICIAL || 'El Pollito Mixteco').trim();
  const slug = slugDe(process.env.POS_NEGOCIO_INICIAL_SLUG || nombre) || 'negocio-inicial';
  const negocio = await Negocio.create({
    id: await siguienteId('negocio'),
    slug,
    nombre,
    dbName,
    adminPassword: adminPassword ? await hashPassword(adminPassword) : '',
    logosIniciales: true,
  });

  let migradas = 0;
  if (loginPassword) {
    await Cuenta.create({
      id: await siguienteId('cuenta'),
      usuario: loginUser,
      negocioId: negocio.id,
      nombre: 'Administrador',
      rol: 'propietario',
      password: await hashPassword(loginPassword),
    });
    migradas++;
  }
  // Usuarios creados en Configuración del POS original.
  const usuarios = conDatos ? await db.collection('usuarios').find().toArray() : [];
  for (const u of usuarios) {
    const usuario = String(u.email || '').trim().toLowerCase();
    if (!usuario || (await Cuenta.exists({ usuario }))) continue;
    await Cuenta.create({
      id: await siguienteId('cuenta'),
      usuario,
      negocioId: negocio.id,
      nombre: u.nombre || '',
      telefono: u.telefono || '',
      rol: 'empleado',
      password: esHash(u.password) ? u.password : await hashPassword(String(u.password || '')),
      permisos: normalizarPermisos(u.permisos),
    });
    migradas++;
  }
  console.log(`[pos] Negocio inicial "${nombre}" creado (base ${dbName}) con ${migradas} cuenta(s).`);
  return negocio;
}
