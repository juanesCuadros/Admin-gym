import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Mail, RefreshCw, UserCog } from 'lucide-react';
import { facturacionService } from '../../api/facturacion.service';
import { ApiError, toApiError } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Table } from '../../components/ui/Table';
import { Drawer } from '../../components/ui/Drawer';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Input, Select } from '../../components/ui/Input';
import { ErrorCarga, MensajeFijo } from '../../components/estados/Estados';
import { CamposComprador, errorClienteFactura, facturaVacia, solicitudDe } from '../../components/caja/OpcionesCobro';
import { FILAS_POR_PAGINA, formatCOP, formatFechaHora } from '../../utils/formato';
import type { ClienteFactura, EstadoFactura, FacturaDetalle, FacturaListaItem } from '../../types/facturacion.types';

const ESTADOS: Record<EstadoFactura, { texto: string; variante: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }> = {
  aceptada: { texto: 'Aceptada', variante: 'success' },
  pendiente: { texto: 'En trámite', variante: 'warning' },
  en_transmision: { texto: 'Enviando', variante: 'info' },
  rechazada: { texto: 'Rechazada', variante: 'danger' },
  cancelada: { texto: 'Cancelada', variante: 'neutral' },
};

/** Caja → Facturas: lo emitido, lo pendiente y lo rechazado. Reintentar, corregir el comprador y reenviar el correo. */
export const FacturasPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const puedeCrear = hasPermission('facturacion', 'crear');
  const puedeEditar = hasPermission('facturacion', 'editar');

  const [estado, setEstado] = useState<EstadoFactura | ''>('');
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState<{ items: FacturaListaItem[]; total: number } | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [detalle, setDetalle] = useState<FacturaDetalle | null>(null);
  const [accion, setAccion] = useState<'' | 'reintentar' | 'correo' | 'nota'>('');
  const [errorAccion, setErrorAccion] = useState<ApiError | null>(null);
  const [corrigiendo, setCorrigiendo] = useState<ClienteFactura | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setDatos(
        await facturacionService.listar({
          estado: estado || undefined,
          q: q.trim() || undefined,
          limit: FILAS_POR_PAGINA,
          offset: (pagina - 1) * FILAS_POR_PAGINA,
        })
      );
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }, [estado, q, pagina]);

  useEffect(() => {
    const t = setTimeout(cargar, 250);
    return () => clearTimeout(t);
  }, [cargar]);

  const abrir = async (id: string) => {
    setErrorAccion(null);
    setCorrigiendo(null);
    try {
      setDetalle(await facturacionService.detalle(id));
    } catch (e) {
      showToast('error', 'No se pudo abrir la factura', toApiError(e).message);
    }
  };

  const ejecutar = async (tipo: 'reintentar' | 'correo' | 'nota', fn: () => Promise<unknown>, exito: string) => {
    if (!detalle || accion) return;
    setAccion(tipo);
    setErrorAccion(null);
    try {
      await fn();
      showToast('success', exito);
      setDetalle(await facturacionService.detalle(detalle.id));
      cargar();
    } catch (e) {
      setErrorAccion(toApiError(e));
    } finally {
      setAccion('');
    }
  };

  const guardarCliente = async () => {
    if (!detalle || !corrigiendo) return;
    const sol = solicitudDe({ cliente: corrigiendo, pedir: true });
    if (!sol?.cliente) return;
    await ejecutar('reintentar', async () => {
      await facturacionService.corregirCliente(detalle.id, sol.cliente);
      await facturacionService.transmitir(detalle.id);
    }, 'Comprador corregido y factura reenviada');
    setCorrigiendo(null);
  };

  const totalPaginas = Math.max(1, Math.ceil((datos?.total ?? 0) / FILAS_POR_PAGINA));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Facturas electrónicas</h1>
          <p className="page-subtitle">Facturas de venta enviadas a la DIAN por Factus</p>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <Input
          placeholder="Documento, nombre o número"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPagina(1);
          }}
          style={{ minWidth: 240 }}
        />
        <Select
          value={estado}
          onChange={(e) => {
            setEstado(e.target.value as EstadoFactura | '');
            setPagina(1);
          }}
          options={[{ value: '', label: 'Todos los estados' }, ...Object.entries(ESTADOS).map(([v, e]) => ({ value: v, label: e.texto }))]}
        />
      </div>

      {error ? (
        <ErrorCarga error={error} onReintentar={cargar} />
      ) : (
        <Table<FacturaListaItem>
          isLoading={cargando && !datos}
          data={datos?.items ?? []}
          keyExtractor={(f) => f.id}
          onRowClick={(f) => abrir(f.id)}
          emptyMessage={estado || q ? 'Ninguna factura coincide con el filtro' : 'Todavía no hay facturas electrónicas'}
          columns={[
            { header: 'Fecha', render: (f) => formatFechaHora(f.created_at) },
            { header: 'Número', render: (f) => f.numero ?? '—' },
            { header: 'Cliente', render: (f) => `${f.cliente_nombre} · ${f.cliente_documento}` },
            { header: 'Total', align: 'right', render: (f) => formatCOP(f.total) },
            {
              header: 'Estado',
              render: (f) => (
                <>
                  <Badge variant={ESTADOS[f.estado].variante}>{ESTADOS[f.estado].texto}</Badge>
                  {f.nota_credito_estado && <Badge variant="neutral" style={{ marginLeft: 6 }}>Nota crédito</Badge>}
                </>
              ),
            },
          ]}
          pagination={totalPaginas > 1 ? { currentPage: pagina, totalPages: totalPaginas, onPageChange: setPagina } : undefined}
        />
      )}

      <Drawer
        isOpen={!!detalle}
        onClose={() => !accion && setDetalle(null)}
        title={detalle?.numero ? `Factura ${detalle.numero}` : 'Factura electrónica'}
        subtitle={detalle ? `${formatCOP(detalle.total)} · ${formatFechaHora(detalle.created_at)}` : undefined}
      >
        {detalle && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <Badge variant={ESTADOS[detalle.estado].variante}>{ESTADOS[detalle.estado].texto}</Badge>
              <span style={{ marginLeft: 8, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
                {detalle.origen === 'estacion' ? 'Desde una estación' : 'Desde la web'}
                {detalle.solicitada_por_nombre ? ` · ${detalle.solicitada_por_nombre}` : ''} · {detalle.intentos} intento(s)
              </span>
            </div>
            <dl className="datos-lista">
              <dt>Comprador</dt>
              <dd>{detalle.cliente.nombre} · {detalle.cliente.tipo_documento} {detalle.cliente.documento}</dd>
              {detalle.cliente.correo && (<><dt>Correo</dt><dd>{detalle.cliente.correo}</dd></>)}
              {detalle.cufe && (<><dt>CUFE</dt><dd style={{ wordBreak: 'break-all' }}>{detalle.cufe}</dd></>)}
              <dt>Ítems</dt>
              <dd>{detalle.items.map((it) => `${Number(it.quantity)} × ${it.name}`).join(' · ')}</dd>
            </dl>
            {detalle.motivo && <MensajeFijo tono={detalle.estado === 'rechazada' ? 'error' : 'advertencia'}>{detalle.motivo}</MensajeFijo>}
            {detalle.observaciones_dian && <MensajeFijo tono="info" titulo="Observaciones de la DIAN">{detalle.observaciones_dian}</MensajeFijo>}
            {detalle.nota_credito && (
              <MensajeFijo tono={detalle.nota_credito.estado === 'aceptada' ? 'info' : 'advertencia'} titulo={`Nota crédito ${detalle.nota_credito.numero ?? ''}`}>
                {detalle.nota_credito.estado === 'aceptada' ? 'Aceptada por la DIAN.' : `En trámite (${detalle.nota_credito.intentos} intento(s)).`}{' '}
                Motivo: {detalle.nota_credito.motivo_anulacion}
                {detalle.nota_credito.motivo && <div>{detalle.nota_credito.motivo}</div>}
                {puedeCrear && detalle.nota_credito.estado !== 'aceptada' && (
                  <div style={{ marginTop: 8 }}>
                    <Button size="sm" variant="secondary" isLoading={accion === 'nota'}
                      onClick={() => ejecutar('nota', () => facturacionService.transmitirNota(detalle.nota_credito!.id), 'Nota crédito enviada')}>
                      Reintentar nota crédito
                    </Button>
                  </div>
                )}
              </MensajeFijo>
            )}
            {errorAccion && <MensajeFijo tono="error">{errorAccion.message}</MensajeFijo>}

            {corrigiendo ? (
              <>
                <CamposComprador cliente={corrigiendo} onChange={setCorrigiendo} disabled={!!accion} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button variant="secondary" onClick={() => setCorrigiendo(null)} disabled={!!accion}>Cancelar</Button>
                  <Button variant="primary" onClick={guardarCliente} isLoading={accion === 'reintentar'}
                    disabled={!!errorClienteFactura(corrigiendo)}>
                    Guardar y reenviar
                  </Button>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {puedeCrear && ['pendiente', 'rechazada'].includes(detalle.estado) && (
                  <Button variant="primary" leftIcon={<RefreshCw size={16} />} isLoading={accion === 'reintentar'}
                    onClick={() => ejecutar('reintentar', () => facturacionService.transmitir(detalle.id), 'Factura enviada a la DIAN')}>
                    Reintentar
                  </Button>
                )}
                {puedeEditar && ['pendiente', 'rechazada'].includes(detalle.estado) && (
                  <Button variant="secondary" leftIcon={<UserCog size={16} />}
                    onClick={() => setCorrigiendo({ ...facturaVacia(detalle.cliente).cliente, dv: detalle.cliente.dv ?? '' })}>
                    Corregir comprador
                  </Button>
                )}
                {puedeCrear && detalle.estado === 'aceptada' && (
                  <Button variant="secondary" leftIcon={<Mail size={16} />} isLoading={accion === 'correo'}
                    onClick={() => ejecutar('correo', () => facturacionService.enviarCorreo(detalle.id), 'Factura reenviada por correo')}>
                    Reenviar al correo
                  </Button>
                )}
                {detalle.public_url && (
                  <a className="btn btn-secondary" href={detalle.public_url} target="_blank" rel="noreferrer">
                    <ExternalLink size={16} /> Ver en Factus
                  </a>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>

    </div>
  );
};
