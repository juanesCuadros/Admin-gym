import React, { useState } from 'react';
import { PageContainer } from '@/components/layout/PageContainer';
import { PageHeader } from '@/components/layout/PageHeader';
import { FilterBar } from '@/components/forms/FilterBar';
import { SearchInput } from '@/components/forms/SearchInput';
import { Select } from '@/components/forms/Select';
import { DataTable, ColumnDef } from '@/components/data/DataTable';
import { Pagination } from '@/components/navigation/Pagination';
import { Modal } from '@/components/feedback/Modal';
import { Button } from '@/components/actions/Button';
import { AuditChainBadge } from '@/components/business/AuditChainBadge';
import { useAudit } from '@/hooks/useAudit';
import { AuditLog } from '@/types/audit.types';
import { etiquetaAccion, etiquetaEntidad, ACCIONES_FILTRO } from '@/utils/auditoria';
import { formatFechaHora } from '@/utils/format';

export const AuditPage: React.FC = () => {
  const {
    logs,
    verification,
    isLoading,
    isVerifying,
    error,
    accion,
    setAccion,
    limit,
    offset,
    setOffset,
    refetch,
    verifyChain,
  } = useAudit();

  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);

  const columns: ColumnDef<AuditLog>[] = [
    {
      id: 'id',
      header: '#',
      width: '64px',
      render: (row) => <span style={{ color: 'var(--color-text-tertiary)' }}>{row.id}</span>,
    },
    {
      id: 'fecha',
      header: 'Fecha y hora',
      render: (row) => <span>{formatFechaHora(row.created_at)}</span>,
    },
    {
      id: 'actor',
      header: 'Responsable',
      render: (row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <span>{row.actor_nombre}</span>
          {row.impersonando && (
            <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-warning)' }}>Como soporte</span>
          )}
        </div>
      ),
    },
    {
      id: 'accion',
      header: 'Acción',
      render: (row) => <span title={row.accion}>{etiquetaAccion(row.accion)}</span>,
    },
    {
      id: 'entidad',
      header: 'Sobre',
      render: (row) => (
        <span style={{ color: 'var(--color-text-secondary)' }} title={row.entidad_id || undefined}>
          {etiquetaEntidad(row.entidad)}
        </span>
      ),
    },
    {
      id: 'hash_actual',
      header: 'Hash',
      render: (row) => (
        <span
          title={row.hash_actual}
          style={{ fontFamily: 'var(--font-code)', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}
        >
          {row.hash_actual.substring(0, 8)}…
        </span>
      ),
    },
    {
      id: 'acciones',
      header: '',
      align: 'right',
      render: (row) => (
        <Button variant="ghost" size="sm" onClick={() => setSelectedLog(row)}>
          Ver detalle
        </Button>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Auditoría"
        subtitle="Cada cambio queda registrado y encadenado; ningún registro se puede editar ni borrar."
        actions={
          <AuditChainBadge
            verification={verification}
            isVerifying={isVerifying}
            onReverify={verifyChain}
          />
        }
      />

      {/* Filter Bar */}
      <FilterBar>
        <div style={{ width: '240px' }}>
          <Select
            value={accion}
            onChange={(e) => setAccion(e.target.value)}
            aria-label="Acción"
            options={[
              { value: '', label: 'Todas las acciones' },
              ...ACCIONES_FILTRO.map((a) => ({ value: a, label: etiquetaAccion(a) })),
            ]}
          />
        </div>
      </FilterBar>

      {/* Audit DataTable */}
      <DataTable
        columns={columns}
        data={logs}
        keyExtractor={(item) => item.id}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        onRowClick={(row) => setSelectedLog(row)}
        emptyTitle="Sin registros"
        emptyDescription="Las acciones del equipo quedan registradas aquí al instante."
      />

      {/* Pagination */}
      {logs.length > 0 && (
        <Pagination
          limit={limit}
          offset={offset}
          totalCount={logs.length >= limit ? offset + limit + 1 : offset + logs.length}
          onPageChange={setOffset}
        />
      )}

      {/* Detail JSON Modal */}
      {selectedLog && (
        <Modal
          isOpen={!!selectedLog}
          onClose={() => setSelectedLog(null)}
          title={`Registro #${selectedLog.id}`}
          description={`${etiquetaAccion(selectedLog.accion)} · ${selectedLog.actor_nombre} · ${formatFechaHora(selectedLog.created_at)}`}
          maxWidth="640px"
          footer={
            <Button variant="primary" onClick={() => setSelectedLog(null)}>
              Cerrar
            </Button>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div
              style={{
                backgroundColor: 'var(--color-bg-subtle)',
                padding: '14px',
                borderRadius: 'var(--radius-md)',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '12px',
                fontSize: 'var(--font-size-xs)',
              }}
            >
              <div>
                <span style={{ color: 'var(--color-text-tertiary)' }}>Responsable: </span>
                <span>{selectedLog.actor_nombre}</span>
              </div>
              <div>
                <span style={{ color: 'var(--color-text-tertiary)' }}>Acción: </span>
                <span style={{ fontFamily: 'var(--font-code)' }}>{selectedLog.accion}</span>
              </div>
              <div>
                <span style={{ color: 'var(--color-text-tertiary)' }}>Sobre: </span>
                <span>{etiquetaEntidad(selectedLog.entidad)}</span>
              </div>
              <div>
                <span style={{ color: 'var(--color-text-tertiary)' }}>ID: </span>
                <span style={{ fontFamily: 'var(--font-code)' }}>{selectedLog.entidad_id || '—'}</span>
              </div>
            </div>

            {/* Cryptographic Hashes */}
            <div>
              <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-medium)', marginBottom: '4px' }}>
                Hash anterior
              </div>
              <div
                style={{
                  fontFamily: 'var(--font-code)',
                  fontSize: 'var(--font-size-xs)',
                  padding: '8px 12px',
                  backgroundColor: 'var(--color-bg-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  wordBreak: 'break-all',
                  color: 'var(--color-text-secondary)',
                }}
              >
                {selectedLog.hash_previo || '0000000000000000000000000000000000000000000000000000000000000000 (primer registro)'}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-medium)', marginBottom: '4px' }}>
                Hash de este registro (SHA-256)
              </div>
              <div
                style={{
                  fontFamily: 'var(--font-code)',
                  fontSize: 'var(--font-size-xs)',
                  padding: '8px 12px',
                  backgroundColor: 'var(--color-success-light)',
                  color: 'var(--color-success)',
                  borderRadius: 'var(--radius-sm)',
                  wordBreak: 'break-all',
                  fontWeight: 'var(--font-weight-semibold)',
                }}
              >
                {selectedLog.hash_actual}
              </div>
            </div>

            {/* JSON Payload Detail */}
            <div>
              <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-medium)', marginBottom: '4px' }}>
                Detalle
              </div>
              <pre
                style={{
                  fontFamily: 'var(--font-code)',
                  fontSize: 'var(--font-size-xs)',
                  padding: '12px',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-bg-card)',
                  border: '1px solid var(--color-border)',
                  overflowX: 'auto',
                  maxHeight: '200px',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {typeof selectedLog.detalle === 'object' && selectedLog.detalle !== null
                  ? JSON.stringify(selectedLog.detalle, null, 2)
                  : (selectedLog.detalle || 'Sin detalle adicional')}
              </pre>
            </div>
          </div>
        </Modal>
      )}
    </PageContainer>
  );
};
