import crypto from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(crypto.scrypt);

const SECRET = process.env.POS_AUTH_SECRET || crypto.randomBytes(48).toString('hex');
if (!process.env.POS_AUTH_SECRET) {
  console.warn('[pos-auth] POS_AUTH_SECRET no está definido: se generó uno temporal. Las sesiones se cerrarán cada vez que se reinicie el servidor.');
}

const HORAS_SESION = 12;
const HORAS_ADMIN = 8;

// ---------------------------------------------------------------------------
// Contraseñas (scrypt con sal; formato "scrypt$sal$hash")
// ---------------------------------------------------------------------------

export function esHash(valor) {
  return typeof valor === 'string' && valor.startsWith('scrypt$');
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verificarPassword(password, guardado) {
  if (!guardado) return false;
  if (!esHash(guardado)) return compararSeguro(String(password), String(guardado));
  const [, saltB64, hashB64] = guardado.split('$');
  const esperado = Buffer.from(hashB64, 'base64');
  const calculado = await scrypt(String(password), Buffer.from(saltB64, 'base64'), esperado.length);
  return crypto.timingSafeEqual(esperado, calculado);
}

/** Comparación en tiempo constante (evita ataques por tiempo de respuesta). */
export function compararSeguro(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a).length === String(b).length;
}

// ---------------------------------------------------------------------------
// Tokens firmados (HMAC-SHA256)
// ---------------------------------------------------------------------------

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function firmarToken(payload, horas = HORAS_SESION) {
  const exp = payload.exp ?? Date.now() + horas * 3600 * 1000;
  const cuerpo = b64url(JSON.stringify({ ...payload, exp }));
  const firma = crypto.createHmac('sha256', SECRET).update(cuerpo).digest('base64url');
  return `${cuerpo}.${firma}`;
}

export function verificarToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [cuerpo, firma] = token.split('.');
  const esperada = crypto.createHmac('sha256', SECRET).update(cuerpo).digest('base64url');
  if (!firma || firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Token firmado para un solo fin (ver un archivo privado, vista previa de la tienda). */
export function firmarUso(uso, datos, horas) {
  return firmarToken({ ...datos, uso }, horas);
}

export function verificarUso(uso, token) {
  const datos = verificarToken(token);
  return datos?.uso === uso ? datos : null;
}

export function tokenAdmin(sesion) {
  const exp = Math.min(sesion.exp, Date.now() + HORAS_ADMIN * 3600 * 1000);
  return firmarToken({ ...sesion, admin: true, exp });
}

// ---------------------------------------------------------------------------
// Middlewares
// ---------------------------------------------------------------------------

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const sesion = verificarToken(token);
  // Los tokens de archivos y de vista previa llevan `uso` y no sirven para iniciar sesión.
  if (!sesion || sesion.uso) return res.status(401).json({ error: 'Sesión no válida o expirada. Inicia sesión de nuevo.' });
  req.sesion = sesion;
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.sesion?.admin) return res.status(403).json({ error: 'Requiere modo administrador' });
  next();
}

export function tienePermiso(sesion, permiso) {
  return Boolean(sesion?.admin || sesion?.permisos?.[permiso]);
}

export function requirePermiso(permiso) {
  return (req, res, next) => {
    if (!tienePermiso(req.sesion, permiso)) {
      return res.status(403).json({ error: 'No tienes permiso para realizar esta acción' });
    }
    next();
  };
}

// ---------------------------------------------------------------------------
// Límite de intentos fallidos (en memoria, por IP)
// ---------------------------------------------------------------------------

const MAX_INTENTOS = 10;
const VENTANA_MS = 15 * 60 * 1000;
const intentos = new Map();

export function limiteIntentos(clave) {
  return {
    bloqueado(req) {
      const k = `${clave}:${req.ip}`;
      const reg = intentos.get(k);
      if (!reg || reg.reinicio < Date.now()) return false;
      return reg.fallos >= MAX_INTENTOS;
    },
    fallo(req) {
      const k = `${clave}:${req.ip}`;
      const reg = intentos.get(k);
      if (!reg || reg.reinicio < Date.now()) intentos.set(k, { fallos: 1, reinicio: Date.now() + VENTANA_MS });
      else reg.fallos += 1;
    },
    exito(req) {
      intentos.delete(`${clave}:${req.ip}`);
    },
  };
}

setInterval(() => {
  const ahora = Date.now();
  for (const [k, reg] of intentos) if (reg.reinicio < ahora) intentos.delete(k);
}, VENTANA_MS).unref();

/** Límite de peticiones por IP para las rutas públicas (en memoria). */
export function limitePeticiones(clave, max, ventanaMs) {
  return (req, res, next) => {
    const k = `lim:${clave}:${req.ip}`;
    const ahora = Date.now();
    let reg = intentos.get(k);
    if (!reg || reg.reinicio < ahora) {
      reg = { fallos: 0, reinicio: ahora + ventanaMs };
      intentos.set(k, reg);
    }
    reg.fallos += 1;
    if (reg.fallos > max) {
      res.setHeader('Retry-After', String(Math.ceil((reg.reinicio - ahora) / 1000)));
      return res.status(429).json({ error: 'Demasiadas peticiones. Espera un momento e inténtalo de nuevo.' });
    }
    next();
  };
}
