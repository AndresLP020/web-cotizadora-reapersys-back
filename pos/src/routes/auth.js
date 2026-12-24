import { Router } from 'express';
import { esHash, firmarToken, hashPassword, limiteIntentos, tokenAdmin, verificarPassword } from '../auth.js';
import { contextoActual } from '../contexto.js';
import { PERMISOS_PROPIETARIO, normalizarPermisos } from '../permisos.js';
import { actualizarHashCuenta, buscarCuentaPorUsuario, buscarNegocio, incluyeCaja, planDe, usaTienda } from '../plataforma.js';
import { serverError } from '../utils.js';

const limiteLogin = limiteIntentos('login');
const limiteAdmin = limiteIntentos('admin');

const MSG_BLOQUEO = 'Demasiados intentos fallidos. Espera 15 minutos e inténtalo de nuevo.';

function usuarioDeSesion(sesion, negocio) {
  return {
    nombre: sesion.nombre,
    email: sesion.sub,
    principal: sesion.principal,
    permisos: sesion.permisos,
    negocio: { id: negocio.id, nombre: negocio.nombre, plan: planDe(negocio) },
  };
}

/** Rutas públicas: inicio de sesión con el usuario (correo o nombre de usuario) y su contraseña. */
export const loginRouter = Router();

loginRouter.post('/login', async (req, res) => {
  try {
    if (limiteLogin.bloqueado(req)) return res.status(429).json({ error: MSG_BLOQUEO });
    const { usuario, password } = req.body || {};
    const user = usuario != null ? String(usuario).trim().toLowerCase() : '';
    const pass = password != null ? String(password) : '';
    if (!user || !pass) {
      return res.status(400).json({ error: 'Usuario y contraseña son requeridos' });
    }

    const cuenta = await buscarCuentaPorUsuario(user);
    const valida = cuenta && cuenta.activo !== false && (await verificarPassword(pass, cuenta.password));
    const negocio = valida ? await buscarNegocio(cuenta.negocioId) : null;
    if (!valida || !negocio) {
      limiteLogin.fallo(req);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    if (negocio.estado !== 'activo') {
      return res.status(403).json({ error: 'El acceso de este negocio está suspendido. Contacta a tu proveedor.' });
    }
    if (!esHash(cuenta.password)) await actualizarHashCuenta(cuenta.id, await hashPassword(pass));
    limiteLogin.exito(req);
    if (!incluyeCaja(negocio)) return res.status(403).json(usaTienda(negocio));

    const propietario = cuenta.rol === 'propietario';
    const sesion = {
      sub: cuenta.usuario,
      uid: cuenta.id,
      neg: negocio.id,
      nombre: cuenta.nombre || cuenta.usuario,
      principal: propietario,
      permisos: propietario ? PERMISOS_PROPIETARIO : normalizarPermisos(cuenta.permisos),
      admin: false,
    };
    return res.json({ ok: true, token: firmarToken(sesion), usuario: usuarioDeSesion(sesion, negocio) });
  } catch (err) {
    serverError(res, err);
  }
});

/** Rutas que requieren sesión (se montan después de validar la sesión y el negocio). */
export const sesionRouter = Router();

sesionRouter.post('/verify-admin', async (req, res) => {
  try {
    if (limiteAdmin.bloqueado(req)) return res.status(429).json({ error: MSG_BLOQUEO });
    const { password } = req.body || {};
    const provided = password != null ? String(password).trim() : '';
    const { negocio } = contextoActual();
    if (!negocio.adminPassword) {
      return res.status(503).json({ error: 'Este negocio no tiene contraseña de administrador. Configúrala desde el panel de administración.' });
    }
    if (provided && (await verificarPassword(provided, negocio.adminPassword))) {
      limiteAdmin.exito(req);
      return res.json({ ok: true, token: tokenAdmin(req.sesion) });
    }
    limiteAdmin.fallo(req);
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  } catch (err) {
    serverError(res, err);
  }
});

sesionRouter.get('/me', (req, res) => {
  const { negocio } = contextoActual();
  res.json({ ...usuarioDeSesion(req.sesion, negocio), admin: Boolean(req.sesion.admin) });
});
