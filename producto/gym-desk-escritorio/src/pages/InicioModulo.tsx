import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  CalendarPlus,
  Clock,
  Dumbbell,
  LogIn,
  ShoppingCart,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { Card, KpiCard } from '@web/components/ui/Card';
import { formatCOP } from '@web/utils/formato';
import { cajaService } from '../api/caja.service';
import { ingresoService } from '../api/ingreso.service';
import { AlertasPanel } from '../components/AlertasPanel';
import type { EstadoCaja } from '../types/caja.types';
import type { EstadoEstacion } from '../types/estacion.types';
import type { ResumenIngresos } from '../types/ingreso.types';

/**
 * Primera pantalla: el mismo inicio de la web (KPIs y acciones rápidas) con los datos del día
 * que tiene la estación. El saludo y la fecha van en el encabezado de la página.
 */
export const InicioModulo: React.FC<{
  estacion: EstadoEstacion;
  irA: (m: 'ingreso' | 'clientes' | 'membresias' | 'ventas' | 'caja') => void;
  nuevoCliente: () => void;
}> = ({ estacion, irA, nuevoCliente }) => {
  const [ahora, setAhora] = useState(new Date());
  const [ingresos, setIngresos] = useState<ResumenIngresos | null>(null);
  const [caja, setCaja] = useState<EstadoCaja | null>(null);
  const [porVencer, setPorVencer] = useState<number | null>(null);
  const [logoOk, setLogoOk] = useState(true);

  useEffect(() => {
    const t = window.setInterval(() => setAhora(new Date()), 30_000);
    ingresoService.deHoy().then(setIngresos).catch(() => undefined);
    cajaService.estado().then(setCaja).catch(() => undefined);
    ingresoService.listar('', 'por_vencer', 1).then((p) => setPorVencer(p.total)).catch(() => undefined);
    return () => window.clearInterval(t);
  }, []);

  const sub = estacion.subdominio;
  const logo = sub ? `https://${sub}.gymdeskcolombia.com/api/v1/my-gym/public-imagen/${sub}/logo` : null;
  const hora = ahora.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' });
  const fecha = ahora.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Bogota' });
  const t = caja?.turno?.totales;
  const accesos: { texto: string; tecla: string; icono: React.ReactNode; accion: () => void }[] = [
    { texto: 'Registrar ingreso', tecla: 'F1', icono: <LogIn size={18} />, accion: () => irA('ingreso') },
    { texto: 'Nuevo cliente', tecla: 'F6', icono: <UserPlus size={18} />, accion: nuevoCliente },
    { texto: 'Renovar o vender plan', tecla: 'F3', icono: <CalendarPlus size={18} />, accion: () => irA('membresias') },
    { texto: 'Vender producto', tecla: 'F4', icono: <ShoppingCart size={18} />, accion: () => irA('ventas') },
  ];

  return (
    <div>
      <AlertasPanel enLinea={estacion.en_linea} />

      <div className="kpi-grid">
        <KpiCard
          label="Entraron hoy"
          value={ingresos ? ingresos.abrieron + ingresos.alertas : '—'}
          icon={<LogIn size={18} />}
          subtext={ingresos && ingresos.negados > 0 ? `${ingresos.negados} negados` : undefined}
        />
        <KpiCard
          label="Por vencer esta semana"
          value={porVencer ?? '—'}
          icon={<CalendarDays size={18} />}
          subtext="Avísales y renuévalos"
        />
        <KpiCard
          label="Caja"
          value={t ? formatCOP(t.total_esperado_efectivo) : '—'}
          icon={<Wallet size={18} />}
          subtext={t ? 'Efectivo esperado en caja' : caja && !caja.mostrador.puede_operar ? 'Sin permiso de caja' : 'Caja de hoy no disponible'}
        />
        <KpiCard
          label="Clientes"
          value={estacion.conteos.deportistas}
          icon={<Users size={18} />}
          subtext={`${estacion.conteos.membresias} membresías`}
        />
      </div>

      <div className="dash-grid">
        <Card title="Acciones rápidas">
          <div className="quick-actions">
            {accesos.map((a) => (
              <button key={a.texto} type="button" className="quick-action" onClick={a.accion}>
                <span className="quick-action-icon">{a.icono}</span>
                <span className="quick-action-title">{a.texto}</span>
                <kbd className="gd-atajo">{a.tecla}</kbd>
                <ArrowRight size={16} className="quick-action-arrow" />
              </button>
            ))}
          </div>
        </Card>

        <Card title="Gimnasio">
          <div className="gd-inicio-gym">
            <div className="gd-inicio-logo">
              {logo && logoOk ? <img src={logo} alt="" onError={() => setLogoOk(false)} /> : <Dumbbell size={28} />}
            </div>
            <div>
              <div className="gd-inicio-gym-nombre">{estacion.gimnasio_nombre ?? 'GymDesk'}</div>
              <div className="gd-inicio-gym-estacion">{estacion.estacion_nombre ?? 'Recepción'}</div>
            </div>
          </div>
          <div className="gd-inicio-hora">
            <Clock size={15} />
            <span>{fecha} · {hora}</span>
          </div>
        </Card>
      </div>
    </div>
  );
};
