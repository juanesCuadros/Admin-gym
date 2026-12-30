import React from 'react';
import { ShieldCheck, ShieldAlert, RefreshCw } from 'lucide-react';
import { AuditChainVerification } from '@/types/audit.types';

export interface AuditChainBadgeProps {
  verification: AuditChainVerification | null;
  isVerifying?: boolean;
  onReverify?: () => void;
  style?: React.CSSProperties;
}

/** Estado de la cadena de auditoría: una línea con ícono, texto y el enlace para volver a verificar. */
export const AuditChainBadge: React.FC<AuditChainBadgeProps> = ({
  verification,
  isVerifying = false,
  onReverify,
  style,
}) => {
  const base: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '10px',
    fontSize: 'var(--font-size-sm)',
    color: 'var(--color-text-secondary)',
    ...style,
  };

  if (!verification || isVerifying) {
    return (
      <div style={base}>
        <RefreshCw size={15} strokeWidth={1.6} className="spinner" />
        <span>Verificando la cadena…</span>
      </div>
    );
  }

  const integra = verification.cadena_integra;
  const color = integra ? 'var(--color-success)' : 'var(--color-error)';

  return (
    <div style={base}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color }}>
        {integra ? <ShieldCheck size={16} strokeWidth={1.6} /> : <ShieldAlert size={16} strokeWidth={1.6} />}
        {integra
          ? `Cadena íntegra · ${verification.total_registros_verificados} registros`
          : `Alteración detectada en el registro #${verification.primer_registro_corrupto_id}`}
      </span>
      {onReverify && (
        <button
          type="button"
          onClick={onReverify}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            font: 'inherit',
            fontSize: 'var(--font-size-sm)',
            color: 'var(--color-action)',
            cursor: 'pointer',
          }}
        >
          Verificar
        </button>
      )}
    </div>
  );
};
