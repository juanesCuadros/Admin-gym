import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Calendar,
  CalendarDays,
  CreditCard,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import { Card, KpiCard } from '@web/components/ui/Card';
import { formatCOP, formatDiaMes, formatHora, ZONA_HORARIA } from '@web/utils/formato';
import { cajaService } from '../api/caja.service';
import { ingresoService } from '../api/ingreso.service';
import type { EstadoCaja } from '../types/caja.types';
import type { EstadoEstacion } from '../types/estacion.types';
import type { ResumenIngresos } from '../types/ingreso.types';

const formatoFechaLarga = new Intl.DateTimeFormat('es-CO', {
  timeZone: ZONA_HORARIA,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const formatoHoraNum = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_HORARIA, hour: 'numeric', hour12: false });
const capitalizar = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
function saludo(): string {
  const h = Number(formatoHoraNum.format(new Date())) % 24;
  if (h < 12) return 'Buenos días';
  if (h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/**
 * Primera pantalla: el mismo inicio de la web (saludo, KPIs, acciones rápidas y próximas clases) con los
 * datos que tiene la estación.
 */
export const InicioModulo: React.FC<{
  estacion: EstadoEstacion;
  nombre: string;
  irA: (m: 'ingreso' | 'clientes' | 'membresias' | 'ventas' | 'caja') => void;
  abrirWeb: () => void;
  onNuevoDeportista: () => void;
}> = ({ estacion, nombre, irA, abrirWeb, onNuevoDeportista }) => {
  const [ingresos, setIngresos] = useState<ResumenIngresos | null>(null);
  const [caja, setCaja] = useState<EstadoCaja | null>(null);

  useEffect(() => {
    ingresoService.deHoy().then(setIngresos).catch(() => undefined);
    cajaService.estado().then(setCaja).catch(() => undefined);
  }, []);

  const t = caja?.turno?.totales;
  const abierta = !!caja?.turno;
  // Las clases no se guardan en la estación: se ven en el panel web (la misma pantalla de la web).
  const acciones: { clave: string; titulo: string; icono: React.ReactNode; accion: () => void }[] = [
    { clave: 'checkin', titulo: 'Check-in', icono: <ShieldCheck size={18} />, accion: () => irA('ingreso') },
    { clave: 'caja', titulo: 'Caja', icono: <CreditCard size={18} />, accion: () => irA('caja') },
    { clave: 'deportistas', titulo: 'Deportistas', icono: <Users size={18} />, accion: () => irA('clientes') },
    { clave: 'clases', titulo: 'Clases', icono: <Calendar size={18} />, accion: abrirWeb },
  ];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">
            {saludo()}
            {nombre ? `, ${nombre.split(' ')[0]}` : ''}
          </h1>
          <p className="page-subtitle">{capitalizar(formatoFechaLarga.format(new Date()))}</p>
        </div>
        <Button variant="primary" leftIcon={<UserPlus size={16} />} onClick={onNuevoDeportista}>
          Nuevo deportista
        </Button>
      </div>

      <div className="kpi-grid">
        <KpiCard
          label="Deportistas registrados"
          value={estacion.conteos.deportistas}
          icon={<Users size={18} />}
        />
        <KpiCard
          label="Ingresos de hoy"
          value={ingresos ? ingresos.total : '—'}
          icon={<ShieldCheck size={18} />}
          subtext={ingresos ? `${ingresos.abrieron} permitidos · ${ingresos.alertas} en gracia` : undefined}
        />
        <KpiCard
          label="Caja"
          value={caja ? (abierta && t ? formatCOP(t.total_esperado_efectivo) : 'Cerrada') : '—'}
          icon={<CreditCard size={18} />}
          subtext={abierta ? 'Efectivo esperado en caja' : 'La caja está cerrada'}
        />
        <KpiCard
          label="Próximas clases"
          value={0}
          icon={<Calendar size={18} />}
        />
      </div>

      <div className="dash-grid">
        <Card title="Acciones rápidas">
          <div className="quick-actions">
            {acciones.map((a) => (
              <button key={a.clave} type="button" className="quick-action" onClick={a.accion}>
                <span className="quick-action-icon">{a.icono}</span>
                <span className="quick-action-title">{a.titulo}</span>
                <ArrowRight size={16} className="quick-action-arrow" />
              </button>
            ))}
          </div>
        </Card>

        <Card
          title="Próximas clases"
          action={
            <Button variant="ghost" size="sm" onClick={abrirWeb} rightIcon={<ArrowUpRight size={14} />}>
              Ver todas
            </Button>
          }
        >
          <div className="empty-state">
            <div className="empty-state-icon">
              <CalendarDays size={24} />
            </div>
            <div className="empty-state-title">No hay clases programadas</div>
            <p className="empty-state-text">Las clases que agendes aparecerán aquí.</p>
          </div>
        </Card>
      </div>
    </div>
  );
};
