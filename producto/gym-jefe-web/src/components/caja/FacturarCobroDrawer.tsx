import React, { useEffect, useState } from 'react';
import { facturacionService } from '../../api/facturacion.service';
import { ApiError, toApiError } from '../../api/client';
import { useToast } from '../../contexts/ToastContext';
import { Drawer } from '../ui/Drawer';
import { Button } from '../ui/Button';
import { MensajeFijo } from '../estados/Estados';
import { CamposComprador, errorClienteFactura, facturaVacia, solicitudDe } from './OpcionesCobro';
import { formatCOP } from '../../utils/formato';
import type { ClienteFactura } from '../../types/facturacion.types';

export interface CobroAFacturar {
  ventaId?: string;
  pagoMembresiaId?: string;
  concepto: string;
  monto: number;
}

/** Facturar un cobro ya hecho, el mismo día (decisión 5). Exige el permiso `facturacion:crear`. */
export const FacturarCobroDrawer: React.FC<{ cobro: CobroAFacturar | null; onCerrar: () => void }> = ({ cobro, onCerrar }) => {
  const { showToast } = useToast();
  const [cliente, setCliente] = useState<ClienteFactura>(facturaVacia().cliente);
  const [clave, setClave] = useState(() => crypto.randomUUID());
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    setCliente(facturaVacia().cliente);
    setClave(crypto.randomUUID());
    setError(null);
  }, [cobro]);

  const emitir = async () => {
    if (!cobro || enviando) return;
    const sol = solicitudDe({ pedir: true, cliente });
    if (!sol?.cliente) return;
    setEnviando(true);
    setError(null);
    try {
      const f = await facturacionService.facturarDespues(
        { venta_id: cobro.ventaId, pago_membresia_id: cobro.pagoMembresiaId, cliente: sol.cliente },
        clave
      );
      const enviada = await facturacionService.transmitir(f.id);
      if (enviada.estado === 'aceptada') showToast('success', `Factura ${enviada.numero ?? ''} emitida`);
      else showToast('warning', 'Factura en trámite', enviada.motivo ?? 'Se enviará a la DIAN en unos minutos.');
      onCerrar();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Drawer
      isOpen={!!cobro}
      onClose={() => !enviando && onCerrar()}
      title="Factura electrónica de un cobro"
      subtitle={cobro ? `${cobro.concepto} · ${formatCOP(cobro.monto)}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onCerrar} disabled={enviando}>Cancelar</Button>
          <Button variant="primary" onClick={emitir} isLoading={enviando} disabled={!!errorClienteFactura(cliente)}>
            Emitir factura
          </Button>
        </>
      }
    >
      <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>
        Solo se factura un cobro del mismo día, y solo una vez.
      </p>
      <CamposComprador cliente={cliente} onChange={setCliente} disabled={enviando} />
      {error && <MensajeFijo tono="error" titulo="No se emitió la factura" style={{ marginTop: 12 }}>{error.message}</MensajeFijo>}
    </Drawer>
  );
};
