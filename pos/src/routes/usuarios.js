/**
 * Usuarios del negocio actual (Configuración del POS, modo administrador). Son las cuentas con rol
 * "empleado"; los administradores del negocio se gestionan desde el panel de la cotizadora.
 */
import { Router } from 'express';
import { contextoActual } from '../contexto.js';
import { actualizarCuenta, crearCuenta, eliminarCuenta, listarCuentas } from '../plataforma.js';
import { HttpError, serverError } from '../utils.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toResponse(c) {
  return { id: c.id, email: c.usuario, nombre: c.nombre, telefono: c.telefono, permisos: c.permisos };
}

function validarEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(e)) throw new HttpError(400, 'Correo electrónico inválido');
  return e;
}

const negocioActual = () => contextoActual().negocio.id;

router.get('/', async (req, res) => {
  try {
    res.json((await listarCuentas(negocioActual(), { rol: 'empleado' })).map(toResponse));
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/:id', async (req, res) => {
  try {
    const u = (await listarCuentas(negocioActual(), { rol: 'empleado' })).find((c) => c.id === Number(req.params.id));
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    res.json(toResponse(u));
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/', async (req, res) => {
  try {
    const { email, password, nombre, telefono, permisos } = req.body || {};
    const cuenta = await crearCuenta(negocioActual(), { usuario: validarEmail(email), password, nombre, telefono, permisos, rol: 'empleado' });
    res.status(201).json(toResponse(cuenta));
  } catch (err) {
    serverError(res, err);
  }
});

async function cuentaEmpleado(id) {
  const c = (await listarCuentas(negocioActual(), { rol: 'empleado' })).find((x) => x.id === Number(id));
  if (!c) throw new HttpError(404, 'Usuario no encontrado');
  return c;
}

router.put('/:id', async (req, res) => {
  try {
    const actual = await cuentaEmpleado(req.params.id);
    const { email, password, nombre, telefono, permisos } = req.body || {};
    const cuenta = await actualizarCuenta(
      actual.id,
      { usuario: email != null ? validarEmail(email) : undefined, password, nombre, telefono, permisos },
      { negocioId: negocioActual() }
    );
    res.json(toResponse(cuenta));
  } catch (err) {
    serverError(res, err);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const actual = await cuentaEmpleado(req.params.id);
    await eliminarCuenta(actual.id, { negocioId: negocioActual() });
    res.status(204).send();
  } catch (err) {
    serverError(res, err);
  }
});

export default router;
