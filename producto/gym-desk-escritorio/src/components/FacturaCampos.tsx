import React, { useEffect, useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import type { ClienteFactura } from '../types/caja.types';

const TIPOS: ClienteFactura['tipo_documento'][] = ['CC', 'CE', 'TI', 'PAS', 'PPT', 'RC', 'NIT'];

/** Lo que se sabe del cliente de la venta, para prellenar los datos de la factura. */
export interface PrefillFactura {
  tipo_documento: string | null;
  documento: string;
  nombre: string;
}

/**
 * Datos del comprador cuando el cliente pide factura electrónica (solo entonces). Se prellenan con el cliente de la
 * venta y se pueden corregir. La validación completa la hace el núcleo al cobrar; aquí solo se exige lo básico.
 */
export function useFactura(abierto: boolean, prefill: PrefillFactura | null) {
  const [quiere, setQuiere] = useState(false);
  const [tipo, setTipo] = useState<ClienteFactura['tipo_documento']>('CC');
  const [documento, setDocumento] = useState('');
  const [dv, setDv] = useState('');
  const [nombre, setNombre] = useState('');
  const [correo, setCorreo] = useState('');
  const [telefono, setTelefono] = useState('');
  const [direccion, setDireccion] = useState('');

  useEffect(() => {
    if (!abierto) return;
    setQuiere(false);
    setDv(''); setCorreo(''); setTelefono(''); setDireccion('');
    const t = TIPOS.find((x) => x === prefill?.tipo_documento) ?? 'CC';
    setTipo(t);
    setDocumento(prefill?.documento ?? '');
    setNombre(prefill?.nombre ?? '');
    // Solo al abrir el pago: lo que escriba después no se pisa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto]);

  return useMemo(() => {
    const cliente: ClienteFactura = {
      tipo_documento: tipo,
      documento: documento.trim(),
      dv: tipo === 'NIT' && dv.trim() ? dv.trim() : undefined,
      nombre: nombre.trim(),
      correo: correo.trim() || undefined,
      telefono: telefono.trim() || undefined,
      direccion: direccion.trim() || undefined,
    };
    const problema = !quiere ? null : documento.trim().length < 3 ? 'Escribe el documento del comprador.' : nombre.trim().length < 2 ? 'Escribe el nombre del comprador.' : null;
    return {
      quiere, setQuiere, tipo, setTipo, documento, setDocumento, dv, setDv, nombre, setNombre, correo, setCorreo,
      telefono, setTelefono, direccion, setDireccion, problema,
      /** Lo que se manda al cobrar; `undefined` si el cliente no pidió factura. */
      resultado: quiere ? cliente : undefined,
    };
  }, [quiere, tipo, documento, dv, nombre, correo, telefono, direccion]);
}

export type EstadoFacturaForm = ReturnType<typeof useFactura>;

export const FacturaCampos: React.FC<{ factura: EstadoFacturaForm; disabled?: boolean }> = ({ factura: f, disabled }) => (
  <div className="gd-factura">
    <label className="gd-factura-pide">
      <input type="checkbox" checked={f.quiere} disabled={disabled} onChange={(e) => f.setQuiere(e.target.checked)} />
      <FileText size={16} /> El cliente pide factura electrónica
    </label>
    {f.quiere && (
      <div className="gd-factura-campos">
        <label>
          <span>Tipo</span>
          <select value={f.tipo} disabled={disabled} onChange={(e) => f.setTipo(e.target.value as typeof f.tipo)}>
            {TIPOS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label>
          <span>Documento</span>
          <input inputMode="text" value={f.documento} disabled={disabled} maxLength={20} onChange={(e) => f.setDocumento(e.target.value)} />
        </label>
        {f.tipo === 'NIT' && (
          <label className="dv">
            <span>DV</span>
            <input inputMode="numeric" value={f.dv} disabled={disabled} maxLength={1} onChange={(e) => f.setDv(e.target.value.replace(/\D/g, ''))} />
          </label>
        )}
        <label className="ancha">
          <span>Nombre o razón social</span>
          <input value={f.nombre} disabled={disabled} maxLength={150} onChange={(e) => f.setNombre(e.target.value)} />
        </label>
        <label className="ancha">
          <span>Correo (la factura se envía allí)</span>
          <input type="email" value={f.correo} disabled={disabled} onChange={(e) => f.setCorreo(e.target.value)} />
        </label>
        <label>
          <span>Teléfono</span>
          <input inputMode="tel" value={f.telefono} disabled={disabled} maxLength={20} onChange={(e) => f.setTelefono(e.target.value)} />
        </label>
        <label>
          <span>Dirección</span>
          <input value={f.direccion} disabled={disabled} maxLength={150} onChange={(e) => f.setDireccion(e.target.value)} />
        </label>
      </div>
    )}
    {f.problema && <p className="gd-pista">{f.problema}</p>}
  </div>
);
