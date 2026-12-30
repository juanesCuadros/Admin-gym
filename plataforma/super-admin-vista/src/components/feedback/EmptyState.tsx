import React from 'react';
import { Inbox } from 'lucide-react';

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  style?: React.CSSProperties;
}

/** Estado vacío discreto: ícono pequeño, una línea de título, ayuda corta y una sola acción. */
export const EmptyState: React.FC<EmptyStateProps> = ({ title, description, icon, action, style }) => {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '6px',
        padding: '36px 24px',
        textAlign: 'center',
        ...style,
      }}
    >
      <div style={{ color: 'var(--color-text-quaternary)', marginBottom: '6px', display: 'flex' }}>
        {icon || <Inbox size={24} strokeWidth={1.4} />}
      </div>

      <div
        style={{
          fontSize: 'var(--font-size-md)',
          fontWeight: 'var(--font-weight-medium)',
          color: 'var(--color-text-primary)',
          whiteSpace: 'normal',
        }}
      >
        {title}
      </div>

      {description && (
        <p
          style={{
            margin: 0,
            fontSize: 'var(--font-size-sm)',
            color: 'var(--color-text-tertiary)',
            maxWidth: '380px',
            lineHeight: 1.5,
            whiteSpace: 'normal',
          }}
        >
          {description}
        </p>
      )}

      {action && <div style={{ marginTop: '12px' }}>{action}</div>}
    </div>
  );
};
