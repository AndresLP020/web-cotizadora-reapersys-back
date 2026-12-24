import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsMongoId, IsOptional, IsString, Length, Matches, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { AdminRoute, CurrentUser } from '../security/admin.guard';
import type { AuthenticatedUser } from '../security/auth.types';
import { PosPlatformService, type PosEstado, type PosPlan, type PosRol } from './pos-platform.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toInt = ({ value }: { value: unknown }) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
const USUARIO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._@+-]{2,99}$/;
const USUARIO_MSG = 'El usuario debe ser un correo o un nombre de usuario de 3 a 100 caracteres.';

class NegocioParam {
  @Transform(toInt) @IsInt() @Min(1) id!: number;
}

class CuentaParam extends NegocioParam {
  @Transform(toInt) @IsInt() @Min(1) cuentaId!: number;
}

class PermisosDto {
  @IsOptional() @IsBoolean() hacerVentas?: boolean;
  @IsOptional() @IsBoolean() darDeBajaProductos?: boolean;
  @IsOptional() @IsBoolean() actualizarProductos?: boolean;
  @IsOptional() @IsBoolean() borrarProductos?: boolean;
  @IsOptional() @IsBoolean() cobrarEnCaja?: boolean;
}

class PropietarioDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) nombre?: string;
  @Transform(trim) @Matches(USUARIO_RE, { message: USUARIO_MSG }) usuario!: string;
  @IsString() @Length(8, 128, { message: 'La contraseña debe tener entre 8 y 128 caracteres.' }) password!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) telefono?: string;
}

class CrearNegocioDto {
  @Transform(trim) @IsString() @Length(2, 120) nombre!: string;
  @IsOptional() @Transform(trim) @Matches(/^[a-z0-9-]{1,40}$/, { message: 'Identificador: minúsculas, números y guiones.' }) slug?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsMongoId() clienteId?: string | null;
  @IsOptional() @IsIn(['pos', 'tienda', 'combinada']) plan?: PosPlan;
  /** La Tienda virtual no usa el modo administrador del POS. */
  @ValidateIf((dto: CrearNegocioDto) => dto.plan !== 'tienda') @IsString() @Length(8, 128, { message: 'La contraseña del modo administrador debe tener entre 8 y 128 caracteres.' }) adminPassword?: string;
  @ValidateNested() @Type(() => PropietarioDto) propietario!: PropietarioDto;
}

class ActualizarNegocioDto {
  @IsOptional() @Transform(trim) @IsString() @Length(2, 120) nombre?: string;
  @IsOptional() @IsIn(['activo', 'suspendido']) estado?: PosEstado;
  @IsOptional() @IsIn(['pos', 'tienda', 'combinada']) plan?: PosPlan;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsMongoId() clienteId?: string | null;
  @IsOptional() @Transform(trim) @Matches(/^[a-z0-9-]{3,40}$/, { message: 'Dirección de la tienda: de 3 a 40 letras minúsculas, números o guiones.' }) tiendaSlug?: string;
}

class AdminPasswordDto {
  @IsString() @Length(8, 128, { message: 'La contraseña del modo administrador debe tener entre 8 y 128 caracteres.' }) password!: string;
}

class CrearCuentaDto {
  @Transform(trim) @Matches(USUARIO_RE, { message: USUARIO_MSG }) usuario!: string;
  @IsString() @Length(8, 128, { message: 'La contraseña debe tener entre 8 y 128 caracteres.' }) password!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) nombre?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) telefono?: string;
  @IsIn(['propietario', 'empleado']) rol!: PosRol;
  @IsOptional() @ValidateNested() @Type(() => PermisosDto) permisos?: PermisosDto;
}

class ActualizarCuentaDto {
  @IsOptional() @Transform(trim) @Matches(USUARIO_RE, { message: USUARIO_MSG }) usuario?: string;
  @IsOptional() @IsString() @Length(8, 128, { message: 'La contraseña debe tener entre 8 y 128 caracteres.' }) password?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) nombre?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) telefono?: string;
  @IsOptional() @IsIn(['propietario', 'empleado']) rol?: PosRol;
  @IsOptional() @IsBoolean() activo?: boolean;
  @IsOptional() @ValidateNested() @Type(() => PermisosDto) permisos?: PermisosDto;
}

/** Negocios del punto de venta (SaaS): cada uno con su base de datos, administradores y usuarios. */
@Controller('admin/pos')
@AdminRoute('pos:manage')
export class PosAdminController {
  constructor(private readonly pos: PosPlatformService) {}

  @Get('negocios')
  @ApiOperation({ summary: 'Negocios del punto de venta con su número de cuentas.' })
  listar() {
    return this.pos.listarNegocios();
  }

  @Post('negocios')
  @ApiOperation({ summary: 'Crea un negocio con su base de datos, su administrador y los accesos de su plan.' })
  crear(@CurrentUser() user: AuthenticatedUser, @Body() dto: CrearNegocioDto) {
    return this.pos.crearNegocio(user, dto);
  }

  @Get('negocios/:id')
  @ApiOperation({ summary: 'Detalle del negocio y sus cuentas de acceso.' })
  detalle(@Param() { id }: NegocioParam) {
    return this.pos.obtenerNegocio(id);
  }

  @Patch('negocios/:id')
  @ApiOperation({ summary: 'Cambia el nombre, el cliente, el plan, la dirección de la tienda o el estado (activo / suspendido) del negocio.' })
  actualizar(@CurrentUser() user: AuthenticatedUser, @Param() { id }: NegocioParam, @Body() dto: ActualizarNegocioDto) {
    return this.pos.actualizarNegocio(user, id, dto);
  }

  @Put('negocios/:id/admin-password')
  @ApiOperation({ summary: 'Establece la contraseña del "Modo administrador" del negocio.' })
  adminPassword(@CurrentUser() user: AuthenticatedUser, @Param() { id }: NegocioParam, @Body() dto: AdminPasswordDto) {
    return this.pos.cambiarPasswordAdmin(user, id, dto.password);
  }

  @Post('negocios/:id/cuentas')
  @ApiOperation({ summary: 'Crea un administrador o un usuario del punto de venta.' })
  crearCuenta(@CurrentUser() user: AuthenticatedUser, @Param() { id }: NegocioParam, @Body() dto: CrearCuentaDto) {
    return this.pos.crearCuenta(user, id, dto);
  }

  @Patch('negocios/:id/cuentas/:cuentaId')
  @ApiOperation({ summary: 'Actualiza datos, rol, permisos, estado o contraseña de una cuenta.' })
  actualizarCuenta(@CurrentUser() user: AuthenticatedUser, @Param() { id, cuentaId }: CuentaParam, @Body() dto: ActualizarCuentaDto) {
    return this.pos.actualizarCuenta(user, id, cuentaId, dto);
  }

  @Delete('negocios/:id/cuentas/:cuentaId')
  @HttpCode(204)
  async eliminarCuenta(@CurrentUser() user: AuthenticatedUser, @Param() { id, cuentaId }: CuentaParam) {
    await this.pos.eliminarCuenta(user, id, cuentaId);
  }
}
