import type { LucideIcon } from 'lucide-react';
import { Award, CreditCard, LayoutDashboard, ShieldCheck, ShoppingCart, Users } from 'lucide-react';

/** Módulos locales del escritorio y vistas de apoyo. */
export type Modulo = 'inicio' | 'ingreso' | 'clientes' | 'membresias' | 'ventas' | 'caja';
export type Vista = Modulo | 'pendientes' | 'pin' | 'equipo' | 'web';

export interface ModuloNavegacion {
  id: Modulo;
  etiqueta: string;
  tecla: string;
  icono: LucideIcon;
  descripcion: string;
}

/** Mismos nombres, iconos y textos que la navegación de la web (gym-jefe-web/src/navegacion.ts). */
export const MODULOS: ModuloNavegacion[] = [
  { id: 'inicio', etiqueta: 'Inicio', tecla: 'Inicio', icono: LayoutDashboard, descripcion: 'Resumen del día y accesos rápidos' },
  { id: 'ingreso', etiqueta: 'Control de ingreso', tecla: 'F1', icono: ShieldCheck, descripcion: 'Valida el acceso de cada persona y registra su salida' },
  { id: 'clientes', etiqueta: 'Deportistas', tecla: 'F2', icono: Users, descripcion: 'Registro, ficha y mediciones' },
  { id: 'membresias', etiqueta: 'Membresías', tecla: 'F3', icono: Award, descripcion: 'Asigna planes, congela, cambia o cancela membresías' },
  { id: 'ventas', etiqueta: 'Punto de venta', tecla: 'F4', icono: ShoppingCart, descripcion: 'Venta de productos y pases' },
  { id: 'caja', etiqueta: 'Caja', tecla: 'F5', icono: CreditCard, descripcion: 'Apertura, egresos y cierre del turno' },
];

export const TECLAS: Record<string, Modulo> = {
  Home: 'inicio',
  F1: 'ingreso',
  F2: 'clientes',
  F3: 'membresias',
  F4: 'ventas',
  F5: 'caja',
};
