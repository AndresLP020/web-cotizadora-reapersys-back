import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { AuditService } from '../modules/audit/audit.service';
import { actorOf, type AuthenticatedUser } from '../security/auth.types';

export type PosPermisos = {
  hacerVentas: boolean;
  darDeBajaProductos: boolean;
  actualizarProductos: boolean;
  borrarProductos: boolean;
  cobrarEnCaja: boolean;
};

export type PosRol = 'propietario' | 'empleado';
export type PosEstado = 'activo' | 'suspendido';
/** 'pos' = solo punto de venta; 'tienda' = catálogo con su propio panel, sin POS; 'combinada' = ambos. */
export type PosPlan = 'pos' | 'tienda' | 'combinada';

export interface PosNegocio {
  id: number;
  _id: string;
  slug: string;
  nombre: string;
  clienteId: string | null;
  estado: PosEstado;
  plan: PosPlan;
  /** Dirección pública de la tienda (/tienda/<slug>); null si nunca ha tenido un plan con tienda. */
  tiendaSlug: string | null;
  /** Accesos completos según el plan (PUBLIC_APP_URL); null los que el plan no incluye. */
  urls: { tienda: string | null; administracion: string | null; pos: string | null };
  baseDatos: string;
  tieneAdminPassword: boolean;
  cuentas: number;
  propietarios: number;
  creadoEn: string;
  actualizadoEn: string;
}

export interface PosCuenta {
  id: number;
  _id: string;
  usuario: string;
  negocioId: number;
  nombre: string;
  telefono: string;
  rol: PosRol;
  activo: boolean;
  permisos: PosPermisos;
  creadoEn: string;
}

export interface CrearNegocioInput {
  nombre: string;
  slug?: string;
  clienteId?: string | null;
  plan?: PosPlan;
  /** Obligatoria en los planes con punto de venta. */
  adminPassword?: string;
  propietario: { nombre?: string; usuario: string; password: string; telefono?: string };
}

export interface CambiosNegocio {
  nombre?: string;
  estado?: PosEstado;
  plan?: PosPlan;
  clienteId?: string | null;
  tiendaSlug?: string;
}

export interface CuentaInput {
  usuario?: string;
  password?: string;
  nombre?: string;
  telefono?: string;
  rol?: PosRol;
  activo?: boolean;
  permisos?: Partial<PosPermisos>;
}

/** Funciones de pos/src/plataforma.js (módulo ESM cargado al montar el POS). */
export interface PosPlataforma {
  listarNegocios(): Promise<PosNegocio[]>;
  obtenerNegocio(id: number): Promise<PosNegocio>;
  crearNegocio(datos: CrearNegocioInput): Promise<PosNegocio>;
  actualizarNegocio(id: number, cambios: CambiosNegocio): Promise<PosNegocio>;
  cambiarPasswordAdmin(id: number, password: string): Promise<PosNegocio>;
  listarCuentas(negocioId: number, filtro?: { rol?: PosRol }): Promise<PosCuenta[]>;
  crearCuenta(negocioId: number, datos: CuentaInput): Promise<PosCuenta>;
  actualizarCuenta(cuentaId: number, cambios: CuentaInput, opciones?: { negocioId?: number }): Promise<PosCuenta>;
  eliminarCuenta(cuentaId: number, opciones?: { negocioId?: number }): Promise<PosCuenta>;
}

/**
 * Puente entre el panel administrativo (NestJS) y la plataforma multi-negocio del punto de venta.
 * Las reglas viven en pos/src/plataforma.js; aquí se traducen sus errores a HTTP y se auditan los cambios.
 */
@Injectable()
export class PosPlatformService {
  private plataforma: PosPlataforma | null = null;

  constructor(private readonly audit: AuditService) {}

  /** Lo llama mountPos() al cargar el módulo del punto de venta. */
  attach(plataforma: PosPlataforma): void {
    this.plataforma = plataforma;
  }

  private async run<T>(fn: (p: PosPlataforma) => Promise<T>): Promise<T> {
    if (!this.plataforma) throw new ServiceUnavailableException('El punto de venta no está habilitado en este servidor.');
    try {
      return await fn(this.plataforma);
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const status = (err as { status?: unknown }).status;
      const message = err instanceof Error ? err.message : 'Error del punto de venta.';
      if (status === 400) throw new BadRequestException(message);
      if (status === 404) throw new NotFoundException(message);
      if (status === 409) throw new ConflictException(message);
      throw err;
    }
  }

  private async record(actor: AuthenticatedUser, action: string, negocio: PosNegocio, after?: unknown, before?: unknown) {
    await this.audit.record({ action, entityType: 'pos_business', entityId: new Types.ObjectId(negocio._id), actor: actorOf(actor), before, after });
  }

  listarNegocios() {
    return this.run((p) => p.listarNegocios());
  }

  async obtenerNegocio(id: number) {
    return this.run(async (p) => ({ negocio: await p.obtenerNegocio(id), cuentas: await p.listarCuentas(id) }));
  }

  async crearNegocio(actor: AuthenticatedUser, input: CrearNegocioInput) {
    const negocio = await this.run((p) => p.crearNegocio(input));
    await this.record(actor, 'pos_business.created', negocio, { nombre: negocio.nombre, slug: negocio.slug, plan: negocio.plan, propietario: input.propietario.usuario });
    return negocio;
  }

  async actualizarNegocio(actor: AuthenticatedUser, id: number, cambios: CambiosNegocio) {
    const before = await this.run((p) => p.obtenerNegocio(id));
    const negocio = await this.run((p) => p.actualizarNegocio(id, cambios));
    await this.record(actor, 'pos_business.updated', negocio, cambios, { nombre: before.nombre, estado: before.estado, plan: before.plan, clienteId: before.clienteId, tiendaSlug: before.tiendaSlug });
    return negocio;
  }

  async cambiarPasswordAdmin(actor: AuthenticatedUser, id: number, password: string) {
    const negocio = await this.run((p) => p.cambiarPasswordAdmin(id, password));
    // Nunca se audita la contraseña, solo el hecho.
    await this.record(actor, 'pos_business.admin_password_changed', negocio);
    return negocio;
  }

  async crearCuenta(actor: AuthenticatedUser, negocioId: number, input: CuentaInput) {
    const cuenta = await this.run((p) => p.crearCuenta(negocioId, input));
    const negocio = await this.run((p) => p.obtenerNegocio(negocioId));
    await this.record(actor, 'pos_account.created', negocio, { cuenta: cuenta.usuario, rol: cuenta.rol });
    return cuenta;
  }

  async actualizarCuenta(actor: AuthenticatedUser, negocioId: number, cuentaId: number, input: CuentaInput) {
    const cuenta = await this.run((p) => p.actualizarCuenta(cuentaId, input, { negocioId }));
    const negocio = await this.run((p) => p.obtenerNegocio(negocioId));
    const { password, ...cambios } = input;
    await this.record(actor, 'pos_account.updated', negocio, { cuenta: cuenta.usuario, ...cambios, ...(password ? { password: 'cambiada' } : {}) });
    return cuenta;
  }

  async eliminarCuenta(actor: AuthenticatedUser, negocioId: number, cuentaId: number) {
    const cuenta = await this.run((p) => p.eliminarCuenta(cuentaId, { negocioId }));
    const negocio = await this.run((p) => p.obtenerNegocio(negocioId));
    await this.record(actor, 'pos_account.deleted', negocio, undefined, { cuenta: cuenta.usuario, rol: cuenta.rol });
  }
}
