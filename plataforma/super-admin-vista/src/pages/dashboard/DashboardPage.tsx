import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageContainer } from '@/components/layout/PageContainer';
import { PageHeader } from '@/components/layout/PageHeader';
import { DataTable, ColumnDef } from '@/components/data/DataTable';
import { Button } from '@/components/actions/Button';
import { ApprovePlanRequestModal } from '@/components/business/ApprovePlanRequestModal';
import { RejectPlanRequestModal } from '@/components/business/RejectPlanRequestModal';
import { dashboardService } from '@/services/dashboardService';
import { gymService } from '@/services/gymService';
import { parseApiError } from '@/services/api/errorHandler';
import { usePlanRequests } from '@/hooks/usePlanRequests';
import { DashboardMetrics } from '@/types/dashboard.types';
import { FiltroEstadoCalculado, GymListItem } from '@/types/gym.types';
import { SolicitudPlan } from '@/types/planRequest.types';
import { ETIQUETA_ESTADO, etiquetaEstadoCalculado } from '@/utils/estados';
import { formatCOP, formatFecha, formatFechaHora, textoDiasRestantes } from '@/utils/format';
import { PlusCircle } from 'lucide-react';

/* ------------------------------------------------------------------------------------------------
 * Pestañas de estado: son el filtro de la tabla de gimnasios. Cada número aparece una sola vez.
 * ---------------------------------------------------------------------------------------------- */
type IdPestana = 'accion' | FiltroEstadoCalculado | 'todos';

interface Pestana {
  id: IdPestana;
  label: string;
  color: string;
  contar: (m: DashboardMetrics) => number;
}

const PESTANAS: Pestana[] = [
  {
    id: 'accion',
    label: 'Requieren acción',
    color: 'var(--color-error)',
    contar: (m) => m.bloqueados + m.en_gracia + m.por_vencer + m.pruebas_por_vencer,
  },
  { id: 'bloqueado', label: 'Bloqueados', color: 'var(--color-error)', contar: (m) => m.bloqueados },
  { id: 'en_gracia', label: 'En gracia', color: 'var(--color-warning)', contar: (m) => m.en_gracia },
  { id: 'por_vencer', label: 'Por vencer', color: 'var(--color-warning)', contar: (m) => m.por_vencer },
  {
    id: 'prueba_por_vencer',
    label: 'Pruebas por vencer',
    color: 'var(--color-warning)',
    contar: (m) => m.pruebas_por_vencer,
  },
  { id: 'todos', label: 'Todos', color: 'var(--color-text-tertiary)', contar: (m) => m.total_gimnasios },
];

const FILAS_TABLA = 8;

/** Un gimnasio requiere acción si no está al día o si le quedan 5 días o menos. */
function requiereAccion(g: GymListItem): boolean {
  if (g.estado === 'cancelado') return false;
  if (g.estado_calculado && g.estado_calculado !== 'al_dia') return true;
  return g.dias_restantes !== null && g.dias_restantes !== undefined && g.dias_restantes <= 5;
}

function colorEstado(g: GymListItem): string {
  switch (g.estado_calculado) {
    case 'bloqueado':
      return 'var(--color-error)';
    case 'en_gracia':
    case 'por_vencer':
      return 'var(--color-warning)';
    case 'al_dia':
      return g.estado === 'prueba' ? 'var(--color-action)' : 'var(--color-success)';
    default:
      return 'var(--color-text-tertiary)';
  }
}

function textoEstado(g: GymListItem): string {
  if (g.estado === 'prueba') return 'En prueba';
  return g.estado_calculado ? etiquetaEstadoCalculado(g.estado_calculado) : ETIQUETA_ESTADO[g.estado];
}

function textoAccion(g: GymListItem): string {
  if (g.estado_calculado === 'bloqueado' || g.estado_calculado === 'en_gracia') return 'Registrar pago';
  if (g.estado === 'prueba') return 'Activar plan';
  return 'Ver ficha';
}

/* ------------------------------------------------------------------------------------------------
 * Estilos compartidos
 * ---------------------------------------------------------------------------------------------- */
const tarjeta: React.CSSProperties = {
  backgroundColor: 'var(--color-bg-card)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-lg)',
  padding: '22px 24px',
};

const tituloTarjeta: React.CSSProperties = {
  margin: 0,
  fontSize: 'var(--font-size-md)',
  fontWeight: 'var(--font-weight-medium)',
  color: 'var(--color-text-primary)',
};

const textoSuave: React.CSSProperties = {
  fontSize: 'var(--font-size-sm)',
  color: 'var(--color-text-tertiary)',
};

const Punto: React.FC<{ color: string }> = ({ color }) => (
  <span
    aria-hidden="true"
    style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, display: 'inline-block', flexShrink: 0 }}
  />
);

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [errorMetricas, setErrorMetricas] = useState<string | null>(null);

  const [pestana, setPestana] = useState<IdPestana>('accion');
  const [gimnasios, setGimnasios] = useState<GymListItem[]>([]);
  const [cargandoGyms, setCargandoGyms] = useState<boolean>(true);
  const [errorGyms, setErrorGyms] = useState<string | null>(null);
  const ultimaPeticion = useRef(0);

  const { solicitudes, isLoading: cargandoSolicitudes, refetch: recargarSolicitudes } = usePlanRequests('pendiente');
  const [aprobando, setAprobando] = useState<SolicitudPlan | null>(null);
  const [rechazando, setRechazando] = useState<SolicitudPlan | null>(null);

  const cargarMetricas = useCallback(async () => {
    setErrorMetricas(null);
    try {
      setMetrics(await dashboardService.getMetrics());
    } catch (err) {
      setErrorMetricas(parseApiError(err).message);
    }
  }, []);

  const cargarGimnasios = useCallback(async (id: IdPestana) => {
    const peticion = ++ultimaPeticion.current;
    setCargandoGyms(true);
    setErrorGyms(null);
    try {
      let data: GymListItem[];
      if (id === 'accion') {
        const lista = await gymService.listGyms({ order_by: 'urgency', limit: 30 });
        data = lista.filter(requiereAccion).slice(0, FILAS_TABLA);
      } else if (id === 'todos') {
        data = await gymService.listGyms({ order_by: 'urgency', limit: FILAS_TABLA });
      } else {
        data = await gymService.listGyms({ estado_calculado: id, order_by: 'urgency', limit: FILAS_TABLA });
      }
      if (peticion === ultimaPeticion.current) setGimnasios(data);
    } catch (err) {
      if (peticion === ultimaPeticion.current) setErrorGyms(parseApiError(err).message);
    } finally {
      if (peticion === ultimaPeticion.current) setCargandoGyms(false);
    }
  }, []);

  useEffect(() => {
    cargarMetricas();
  }, [cargarMetricas]);

  useEffect(() => {
    cargarGimnasios(pestana);
  }, [pestana, cargarGimnasios]);

  /** Tras aprobar o rechazar, cambian las solicitudes, las métricas y quizá el estado de un gimnasio. */
  const alResolverSolicitud = () => {
    recargarSolicitudes();
    cargarMetricas();
    cargarGimnasios(pestana);
  };

  const pestanaActiva = PESTANAS.find((p) => p.id === pestana) ?? PESTANAS[0];
  const totalPestana = metrics ? pestanaActiva.contar(metrics) : null;
  const enlaceVerTodos =
    pestana === 'accion' || pestana === 'todos' ? '/gyms' : `/gyms?estado_calculado=${pestana}`;

  /* ---------------------------------------------------------------------------------------------- */
  const columns: ColumnDef<GymListItem>[] = [
    {
      id: 'nombre',
      header: 'Gimnasio',
      render: (row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ color: 'var(--color-text-primary)' }}>{row.nombre}</span>
          <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
            {row.subdominio}
            {row.ciudad ? ` · ${row.ciudad}` : ''}
          </span>
        </div>
      ),
    },
    {
      id: 'estado',
      header: 'Estado',
      render: (row) => (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 'var(--font-size-sm)',
            color: colorEstado(row),
          }}
        >
          <Punto color={colorEstado(row)} />
          {textoEstado(row)}
        </span>
      ),
    },
    {
      id: 'corte',
      header: 'Corte',
      render: (row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>{formatFecha(row.fecha_corte)}</span>
          <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
            {textoDiasRestantes(row.dias_restantes)}
          </span>
        </div>
      ),
    },
    {
      id: 'plan',
      header: 'Plan',
      render: (row) => <span>{row.plan_nombre || '—'}</span>,
    },
    {
      id: 'jefe',
      header: 'Jefe',
      render: (row) => <span>{row.jefe_nombre || '—'}</span>,
    },
    {
      id: 'accion',
      header: '',
      align: 'right',
      render: (row) => (
        <Link
          to={`/gyms/${row.id}`}
          onClick={(e) => e.stopPropagation()}
          style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-action)', whiteSpace: 'nowrap' }}
        >
          {textoAccion(row)}
        </Link>
      ),
    },
  ];

  /* ---------------------------------------------------------------------------------------------- */
  const indicadores = metrics
    ? [
        { titulo: 'MRR estimado', valor: formatCOP(metrics.mrr_estimado), detalle: 'Ingreso mensual recurrente' },
        { titulo: 'Recaudo del mes', valor: formatCOP(metrics.ingresos_mes), detalle: null },
        {
          titulo: 'Gimnasios activos',
          valor: String(metrics.por_estado?.['activo'] ?? 0),
          detalle: `${metrics.total_gimnasios} en la red · ${metrics.por_estado?.['prueba'] ?? 0} en prueba`,
        },
        {
          titulo: 'Miembros en la red',
          valor: metrics.total_miembros_global.toLocaleString('es-CO'),
          detalle: 'Suma de todos los gimnasios',
        },
      ]
    : [];

  const porcentajeRecaudo =
    metrics && metrics.mrr_estimado > 0
      ? Math.min(100, Math.round((metrics.ingresos_mes / metrics.mrr_estimado) * 100))
      : 0;

  const composicion = metrics
    ? [
        { etiqueta: 'Activos', n: metrics.por_estado?.['activo'] ?? 0, color: 'var(--color-action)' },
        { etiqueta: 'En prueba', n: metrics.por_estado?.['prueba'] ?? 0, color: 'var(--color-action-muted)' },
        { etiqueta: 'Suspendidos', n: metrics.por_estado?.['suspendido'] ?? 0, color: 'var(--color-text-tertiary)' },
        { etiqueta: 'Cancelados', n: metrics.por_estado?.['cancelado'] ?? 0, color: 'var(--color-text-quaternary)' },
      ]
    : [];
  const totalComposicion = composicion.reduce((s, c) => s + c.n, 0);

  return (
    <PageContainer>
      <PageHeader
        title="Torre de control"
        subtitle="Supervisión de la red GymDesk: ingresos, solicitudes y gimnasios que requieren atención."
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
        {errorMetricas && (
          <div style={{ ...tarjeta, color: 'var(--color-error)', fontSize: 'var(--font-size-sm)' }}>
            No se pudieron cargar las métricas: {errorMetricas}{' '}
            <button type="button" onClick={cargarMetricas} className="dash-enlace">
              Reintentar
            </button>
          </div>
        )}

        {/* 1. Indicadores de dinero y tamaño de la red */}
        <section aria-label="Indicadores" className="dash-indicadores">
          {(metrics ? indicadores : [0, 1, 2, 3].map(() => null)).map((ind, i) => (
            <div key={i} className="dash-indicador">
              <span style={textoSuave}>{ind?.titulo ?? ' '}</span>
              <span className="dash-valor">{ind?.valor ?? '—'}</span>
              {i === 1 && metrics ? (
                <>
                  <div className="dash-barra" aria-hidden="true">
                    <div style={{ width: `${porcentajeRecaudo}%` }} />
                  </div>
                  <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
                    {porcentajeRecaudo} % del MRR recaudado
                  </span>
                </>
              ) : (
                <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
                  {ind?.detalle ?? ''}
                </span>
              )}
            </div>
          ))}
        </section>

        {/* 2. Composición de la red + solicitudes de plan */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-5)' }}>
          <section style={{ ...tarjeta, flex: '3 1 420px' }}>
            <div className="dash-cabecera">
              <h2 style={tituloTarjeta}>Composición de la red</h2>
              <span style={textoSuave}>{metrics ? `${metrics.total_gimnasios} gimnasios` : ''}</span>
            </div>
            <div className="dash-composicion" role="img" aria-label="Gimnasios por estado guardado">
              {totalComposicion > 0 &&
                composicion
                  .filter((c) => c.n > 0)
                  .map((c) => (
                    <div key={c.etiqueta} style={{ flexGrow: c.n, backgroundColor: c.color }} title={`${c.etiqueta}: ${c.n}`} />
                  ))}
            </div>
            <div className="dash-leyenda">
              {composicion
                .filter((c) => c.n > 0)
                .map((c) => (
                <div key={c.etiqueta} className="dash-leyenda-item">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, ...textoSuave }}>
                    <Punto color={c.color} />
                    {c.etiqueta}
                  </span>
                  <span className="dash-leyenda-n">{c.n}</span>
                </div>
              ))}
            </div>
            {metrics && metrics.listos_para_eliminar > 0 && (
              <p style={{ margin: '14px 0 0', ...textoSuave }}>
                {metrics.listos_para_eliminar} cancelado(s) ya cumplieron la retención y se pueden eliminar.
              </p>
            )}
          </section>

          <section style={{ ...tarjeta, flex: '2 1 360px' }}>
            <div className="dash-cabecera">
              <h2 style={tituloTarjeta}>Solicitudes de plan</h2>
              <Link to="/plan-requests" style={textoSuave}>
                {cargandoSolicitudes ? 'Cargando…' : `${solicitudes.length} pendiente(s)`}
              </Link>
            </div>
            {!cargandoSolicitudes && solicitudes.length === 0 && (
              <p style={{ margin: '8px 0 0', ...textoSuave }}>No hay solicitudes pendientes.</p>
            )}
            {solicitudes.slice(0, 3).map((s, i, arr) => (
              <div
                key={s.id}
                className="dash-solicitud"
                style={{ borderBottom: i < arr.length - 1 ? '1px solid var(--color-border)' : 'none' }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span style={{ fontSize: 14, fontWeight: 'var(--font-weight-medium)', color: 'var(--color-text-primary)' }}>
                    {s.gimnasio.nombre}
                  </span>
                  <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
                    {s.plan.nombre} · {formatCOP(s.plan.precio)}/mes · {formatFechaHora(s.created_at)}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <Button variant="secondary" size="sm" onClick={() => setRechazando(s)}>
                    Rechazar
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => setAprobando(s)}>
                    Aprobar
                  </Button>
                </div>
              </div>
            ))}
            {solicitudes.length > 3 && (
              <Link to="/plan-requests" className="dash-enlace" style={{ display: 'inline-block', marginTop: 12 }}>
                Ver las {solicitudes.length} solicitudes →
              </Link>
            )}
          </section>
        </div>

        {/* 3. Gimnasios: las pestañas de estado filtran la tabla */}
        <section style={{ ...tarjeta, padding: 0, overflow: 'hidden' }}>
          <div className="dash-gyms-cabecera">
            <h2 style={tituloTarjeta}>Gimnasios</h2>
            <div role="tablist" aria-label="Filtrar gimnasios por estado" className="dash-pestanas">
              {PESTANAS.map((p) => {
                const activa = p.id === pestana;
                const vacia = metrics !== null && p.contar(metrics) === 0;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={activa}
                    onClick={() => setPestana(p.id)}
                    className={`dash-pestana ${activa ? 'activa' : ''} ${vacia && !activa ? 'vacia' : ''}`}
                  >
                    <Punto color={activa ? 'var(--color-bg-card)' : p.color} />
                    {p.label}
                    {metrics && <span className="dash-pestana-n">{p.contar(metrics)}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <DataTable
            columns={columns}
            data={gimnasios}
            keyExtractor={(item) => item.id}
            isLoading={cargandoGyms}
            error={errorGyms}
            onRetry={() => cargarGimnasios(pestana)}
            onRowClick={(row) => navigate(`/gyms/${row.id}`)}
            style={{ border: 'none', borderRadius: 0, boxShadow: 'none', borderTop: '1px solid var(--color-border)' }}
            emptyTitle={pestana === 'todos' ? 'No hay gimnasios registrados aún' : 'Nada pendiente en este estado'}
            emptyDescription={
              pestana === 'todos'
                ? 'Da de alta el primer gimnasio con el asistente.'
                : 'Ningún gimnasio está en este estado en este momento.'
            }
            emptyAction={
              pestana === 'todos' ? (
                <Link to="/gyms/new">
                  <Button variant="primary" leftIcon={<PlusCircle size={16} />}>
                    Crear primer gimnasio
                  </Button>
                </Link>
              ) : undefined
            }
          />

          <div className="dash-gyms-pie">
            <span>
              {!cargandoGyms && totalPestana !== null
                ? `Mostrando ${gimnasios.length} de ${totalPestana}`
                : ''}
            </span>
            <Link to={enlaceVerTodos} style={{ color: 'var(--color-text-tertiary)' }}>
              Ver todos los gimnasios →
            </Link>
          </div>
        </section>
      </div>

      <ApprovePlanRequestModal
        isOpen={aprobando !== null}
        onClose={() => setAprobando(null)}
        solicitud={aprobando}
        onResuelta={alResolverSolicitud}
      />
      <RejectPlanRequestModal
        isOpen={rechazando !== null}
        onClose={() => setRechazando(null)}
        solicitud={rechazando}
        onResuelta={alResolverSolicitud}
      />

      <style>{`
        .dash-indicadores {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          background-color: var(--color-bg-card);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-lg);
        }
        .dash-indicador {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 22px 24px;
          min-width: 0;
        }
        .dash-indicador + .dash-indicador { border-left: 1px solid var(--color-border); }
        .dash-valor {
          font-size: var(--font-size-3xl);
          font-weight: var(--font-weight-light);
          letter-spacing: -0.02em;
          color: var(--color-text-primary);
          line-height: 1.15;
        }
        .dash-barra {
          height: 4px;
          border-radius: 2px;
          background-color: var(--color-bg-tertiary);
          margin-top: 4px;
          overflow: hidden;
        }
        .dash-barra > div { height: 100%; background-color: var(--color-action); border-radius: 2px; }
        .dash-cabecera {
          display: flex;
          justify-content: space-between;
          align-items: baseline;
          gap: 12px;
          margin-bottom: 16px;
        }
        .dash-composicion {
          display: flex;
          gap: 3px;
          height: 14px;
          border-radius: 7px;
          overflow: hidden;
          background-color: var(--color-bg-secondary);
        }
        .dash-leyenda {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 12px;
          margin-top: 18px;
        }
        .dash-leyenda-item { display: flex; flex-direction: column; gap: 4px; }
        .dash-leyenda-n {
          font-size: var(--font-size-2xl);
          font-weight: var(--font-weight-light);
          color: var(--color-text-primary);
        }
        .dash-solicitud {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          padding: 12px 0;
        }
        .dash-gyms-cabecera {
          display: flex;
          flex-wrap: wrap;
          justify-content: space-between;
          align-items: center;
          gap: 14px;
          padding: 20px 24px 14px;
        }
        .dash-pestanas { display: flex; flex-wrap: wrap; gap: 8px; }
        .dash-pestana {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 36px;
          padding: 0 14px;
          border-radius: var(--radius-full);
          border: 1px solid var(--color-border);
          background-color: var(--color-bg-card);
          color: var(--color-text-secondary);
          font-family: inherit;
          font-size: var(--font-size-sm);
          cursor: pointer;
          transition: background-color var(--transition-fast), color var(--transition-fast);
        }
        .dash-pestana:hover { border-color: var(--color-border-strong); color: var(--color-text-primary); }
        .dash-pestana.activa {
          background-color: var(--color-text-primary);
          border-color: var(--color-text-primary);
          color: var(--color-bg-card);
        }
        .dash-pestana-n { font-size: var(--font-size-xs); opacity: 0.75; }
        .dash-pestana.vacia { opacity: 0.5; }
        .dash-pestana.vacia:hover { opacity: 1; }
        .dash-gyms-pie {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          padding: 14px 24px 18px;
          font-size: var(--font-size-sm);
          color: var(--color-text-tertiary);
        }
        .dash-enlace {
          background: none;
          border: none;
          padding: 0;
          font: inherit;
          font-size: var(--font-size-sm);
          color: var(--color-action);
          cursor: pointer;
        }
        @media (max-width: 900px) {
          .dash-indicadores { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .dash-indicador:nth-child(3) { border-left: none; }
          .dash-indicador:nth-child(n + 3) { border-top: 1px solid var(--color-border); }
          .dash-leyenda { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 520px) {
          .dash-indicadores { grid-template-columns: minmax(0, 1fr); }
          .dash-indicador + .dash-indicador { border-left: none; border-top: 1px solid var(--color-border); }
        }
      `}</style>
    </PageContainer>
  );
};
