/** Permisos de los usuarios del punto de venta (empleados). */
export function normalizarPermisos(p) {
  return {
    hacerVentas: p?.hacerVentas !== false,
    darDeBajaProductos: p?.darDeBajaProductos === true,
    actualizarProductos: p?.actualizarProductos !== false,
    borrarProductos: p?.borrarProductos === true,
    cobrarEnCaja: p?.cobrarEnCaja === true,
  };
}

/**
 * Permisos del administrador del negocio (propietario) fuera del modo administrador: solo vender.
 * Administrar productos, gastos, etc. requiere entrar al modo administrador.
 */
export const PERMISOS_PROPIETARIO = {
  hacerVentas: true,
  darDeBajaProductos: false,
  actualizarProductos: false,
  borrarProductos: false,
  cobrarEnCaja: false,
};
