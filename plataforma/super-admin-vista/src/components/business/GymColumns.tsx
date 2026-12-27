import React from 'react';
import { ColumnDef } from '@/components/data/DataTable';
import { StatusBadge } from '@/components/data/StatusBadge';
import { GymListItem } from '@/types/gym.types';
import { formatCOP, formatFecha, textoDiasRestantes } from '@/utils/format';
import { ETIQUETA_ESTADO, etiquetaEstadoCalculado } from '@/utils/estados';

/** Columnas del listado de gimnasios (SA-RF-03, contrato 3.3). Se pueden reutilizar en otras tablas de gimnasios. */

const textoSecundario: React.CSSProperties = {
  fontSize: 'var(--font-size-xs)',
  color: 'var(--color-text-tertiary)',
};

export const columnaGimnasio: ColumnDef<GymListItem> = {
  id: 'nombre',
  header: 'Gimnasio',
  render: (row) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <span style={{ color: 'var(--color-text-primary)' }}>{row.nombre}</span>
      <span style={textoSecundario}>
        {row.subdominio}
        {row.ciudad ? ` · ${row.ciudad}` : ''}
      </span>
    </div>
  ),
};

/**
 * Un solo estado visible por fila. Si el estado calculado pide atención (por vencer, en gracia,
 * bloqueado) va primero, y el estado guardado queda como texto gris debajo; si está al día,
 * se muestra el estado guardado (Activo, En prueba…).
 */
export const columnaEstados: ColumnDef<GymListItem> = {
  id: 'estado',
  header: 'Estado',
  render: (row) => {
    const calculado = row.estado_calculado;
    const atencion = row.estado !== 'cancelado' && calculado && calculado !== 'al_dia';
    return (
      <div
        style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }}
        title={row.motivo_bloqueo || undefined}
      >
        {atencion ? (
          <>
            <StatusBadge status={calculado} label={etiquetaEstadoCalculado(calculado)} size="sm" />
            <span style={{ ...textoSecundario, paddingLeft: '13px' }}>{ETIQUETA_ESTADO[row.estado]}</span>
          </>
        ) : (
          <StatusBadge status={row.estado} label={ETIQUETA_ESTADO[row.estado]} size="sm" />
        )}
      </div>
    );
  },
};

export const columnaCorte: ColumnDef<GymListItem> = {
  id: 'fecha_corte',
  header: 'Corte',
  render: (row) => {
    const dias = row.dias_restantes;
    const color =
      dias !== null && dias !== undefined && dias < 0
        ? 'var(--color-error)'
        : dias !== null && dias !== undefined && dias <= 5
        ? 'var(--color-warning)'
        : 'var(--color-text-tertiary)';
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <span>{row.fecha_corte ? formatFecha(row.fecha_corte) : 'Sin fecha'}</span>
        {row.estado !== 'cancelado' && (
          <span style={{ fontSize: 'var(--font-size-xs)', color }}>{textoDiasRestantes(dias)}</span>
        )}
      </div>
    );
  },
};

export const columnaPlan: ColumnDef<GymListItem> = {
  id: 'plan',
  header: 'Plan',
  render: (row) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <span>{row.plan_nombre || 'Sin plan'}</span>
      <span style={textoSecundario}>
        {row.valor_mensual !== null && row.valor_mensual !== undefined ? `${formatCOP(row.valor_mensual)}/mes` : '—'}
      </span>
    </div>
  ),
};

export const columnaJefe: ColumnDef<GymListItem> = {
  id: 'jefe',
  header: 'Jefe',
  render: (row) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <span>{row.jefe_nombre || '—'}</span>
      <span style={textoSecundario}>{row.jefe_correo || row.telefono || ''}</span>
    </div>
  ),
};
