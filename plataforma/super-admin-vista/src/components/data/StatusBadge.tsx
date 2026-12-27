import React from 'react';

export type BadgeStatusType =
  | 'activo'
  | 'prueba'
  | 'suspendido'
  | 'cancelado'
  | 'anulado'
  | 'vigente'
  | 'vencido'
  | 'por_vencer'
  | 'superadmin'
  | 'operador'
  | string;

export interface StatusBadgeProps {
  status: BadgeStatusType;
  label?: string;
  size?: 'sm' | 'md';
  style?: React.CSSProperties;
}

/** Color y texto de cada estado. Un solo estilo en toda la app: punto de color + texto. */
function configurar(normalized: string, status: string, label?: string): { color: string; text: string } {
  switch (normalized) {
    case 'activo':
    case 'active':
    case 'vigente':
      return { color: 'var(--color-success)', text: label || 'Activo' };
    case 'al_dia':
      return { color: 'var(--color-success)', text: label || 'Al día' };
    case 'prueba':
    case 'trial':
      return { color: 'var(--color-action)', text: label || 'En prueba' };
    case 'por_vencer':
      return { color: 'var(--color-warning)', text: label || 'Por vencer' };
    case 'prueba_por_vencer':
      return { color: 'var(--color-warning)', text: label || 'Prueba por vencer' };
    case 'en_gracia':
      return { color: 'var(--color-warning)', text: label || 'En gracia' };
    case 'suspendido':
    case 'suspended':
      return { color: 'var(--color-warning)', text: label || 'Suspendido' };
    case 'bloqueado':
      return { color: 'var(--color-error)', text: label || 'Bloqueado' };
    case 'vencido':
      return { color: 'var(--color-error)', text: label || 'Vencido' };
    case 'anulado':
    case 'voided':
      return { color: 'var(--color-error)', text: label || 'Anulado' };
    case 'cancelado':
    case 'cancelled':
      return { color: 'var(--color-text-tertiary)', text: label || 'Cancelado' };
    case 'superadmin':
      return { color: 'var(--color-action)', text: label || 'Super Admin' };
    case 'operador':
      return { color: 'var(--color-text-secondary)', text: label || 'Operador' };
    default:
      return { color: 'var(--color-text-tertiary)', text: label || status };
  }
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, label, size = 'md', style }) => {
  const normalized = (status || '').toLowerCase();
  const config = configurar(normalized, status, label);
  const isSmall = size === 'sm';

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '7px',
        color: config.color,
        fontSize: isSmall ? 'var(--font-size-xs)' : 'var(--font-size-sm)',
        fontWeight: 'var(--font-weight-regular)',
        lineHeight: 1.3,
        whiteSpace: 'nowrap',
        userSelect: 'none',
        ...style,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: '6px',
          height: '6px',
          borderRadius: '3px',
          backgroundColor: config.color,
          flexShrink: 0,
        }}
      />
      <span>{config.text}</span>
    </span>
  );
};
