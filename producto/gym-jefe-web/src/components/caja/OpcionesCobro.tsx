import React, { useEffect, useState } from 'react';
import { FileCheck2, QrCode } from 'lucide-react';
import { facturacionService, llavesPagoService } from '../../api/facturacion.service';
import { urlDeImagen } from '../../api/client';
import { MensajeFijo } from '../estados/Estados';
import type {
  ClienteFactura,
  EstadoFacturacion,
  FacturaResumen,
  LlavePago,
  TipoDocumentoFactura,
  TipoItemFactura,
} from '../../types/facturacion.types';

/**
 * Lo que caja muestra al cobrar (docs/PLAN-LINEA-WEB-2026-12.md):
 * - Llaves de pago del gimnasio cuando el medio elegido es el suyo (decisión 8). No es un enlace de pago: el
 *   personal confirma que el dinero entró y registra el cobro con ese medio.
 * - "Factura electrónica" solo cuando el cliente la pide (decisión 1), con su documento y datos.
 */

export const NOMBRE_LLAVE: Record<string, string> = { nequi: 'Nequi', daviplata: 'Daviplata', breb: 'Bre-B', llave: 'Llave' };
const NOMBRE_TIPO: Record<TipoItemFactura, string> = { membresia: 'membresías', pase: 'pases', producto: 'productos' };
const TIPOS_DOC: { value: TipoDocumentoFactura; label: string }[] = [
  { value: 'CC', label: 'Cédula de ciudadanía' },
  { value: 'CE', label: 'Cédula de extranjería' },
  { value: 'TI', label: 'Tarjeta de identidad' },
  { value: 'PAS', label: 'Pasaporte' },
  { value: 'PPT', label: 'Permiso por protección temporal' },
  { value: 'NIT', label: 'NIT (empresa)' },
];

/** Estado de la facturación y llaves del gimnasio. Un fallo aquí no bloquea el cobro: solo no se ofrecen. */
export function useDatosCobro() {
  const [estado, setEstado] = useState<EstadoFacturacion | null>(null);
  const [llaves, setLlaves] = useState<LlavePago[]>([]);
  useEffect(() => {
    let vivo = true;
    facturacionService.estado().then((e) => vivo && setEstado(e)).catch(() => undefined);
    llavesPagoService.listar().then((l) => vivo && setLlaves(l.filter((x) => x.activa))).catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, []);
  return { estado, llaves };
}

export const LlavesDelMedio: React.FC<{ llaves: LlavePago[]; metodos: string[]; total?: number }> = ({ llaves, metodos }) => {
  const elegidos = metodos.map((m) => m.trim().toLowerCase());
  const visibles = llaves.filter((l) => elegidos.includes(l.metodo.toLowerCase()));
  if (!visibles.length) return null;
  return (
    <div className="llaves-cobro" aria-label="Llaves de pago del gimnasio">
      {visibles.map((l) => (
        <div key={l.id} className="llave-cobro">
          {l.qr_url ? (
            <img src={urlDeImagen(l.qr_url)} alt={`QR ${NOMBRE_LLAVE[l.tipo]}`} className="llave-cobro-qr" />
          ) : (
            <QrCode size={28} aria-hidden />
          )}
          <div>
            <div className="llave-cobro-tipo">Paga por {NOMBRE_LLAVE[l.tipo]}</div>
            <div className="llave-cobro-valor">{l.valor}</div>
            {l.titular && <div className="llave-cobro-titular">A nombre de {l.titular}</div>}
          </div>
        </div>
      ))}
      <p className="llave-cobro-nota">Confirma que el dinero llegó antes de registrar el cobro.</p>
    </div>
  );
};

export interface ValorFactura {
  pedir: boolean;
  cliente: ClienteFactura;
}

type DatosComprador = { tipo_documento?: string | null; documento?: string | null; nombre?: string | null; correo?: string | null };

export function facturaVacia(prefill?: DatosComprador | null): ValorFactura {
  return {
    pedir: false,
    cliente: {
      tipo_documento: TIPOS_DOC.some((t) => t.value === prefill?.tipo_documento)
        ? (prefill?.tipo_documento as TipoDocumentoFactura)
        : 'CC',
      documento: prefill?.documento ?? '',
      nombre: prefill?.nombre ?? '',
      correo: prefill?.correo ?? '',
      dv: '',
    },
  };
}

/** Error del comprador o null si está bien (las mismas reglas del servidor). */
export function errorClienteFactura(c: ClienteFactura): string | null {
  const doc = c.documento.replace(/[.\s]/g, '');
  if (doc.length < 3) return 'Escribe el número de documento.';
  if (['CC', 'TI', 'NIT', 'RC'].includes(c.tipo_documento) && !/^\d+$/.test(doc)) return 'Ese tipo de documento solo admite números.';
  if (!/^[A-Za-z0-9]+$/.test(doc)) return 'El documento solo puede tener letras y números.';
  if (c.nombre.trim().length < 2) return 'Escribe el nombre o la razón social.';
  if (c.dv && !/^\d$/.test(c.dv)) return 'El dígito de verificación es un número.';
  if (c.correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.correo)) return 'El correo no es válido.';
  return null;
}

/** Cuerpo `factura` para el cobro, o undefined si no se pidió. */
export function solicitudDe(v: ValorFactura) {
  if (!v.pedir) return undefined;
  const c = v.cliente;
  return {
    cliente: {
      tipo_documento: c.tipo_documento,
      documento: c.documento.replace(/[.\s]/g, ''),
      dv: c.tipo_documento === 'NIT' && c.dv ? c.dv : null,
      nombre: c.nombre.trim(),
      correo: c.correo?.trim() || null,
    },
  };
}

export const SolicitudFacturaForm: React.FC<{
  estado: EstadoFacturacion | null;
  tipos: TipoItemFactura[];
  valor: ValorFactura;
  onChange: (v: ValorFactura) => void;
  disabled?: boolean;
}> = ({ estado, tipos, valor, onChange, disabled }) => {
  if (!estado || !estado.habilitada) return null;
  const sinIva = tipos.filter((t) => estado.impuestos[t] === null);
  const motivo = !estado.activa
    ? estado.faltantes[0]?.mensaje ?? 'La facturación electrónica no está activa.'
    : sinIva.length
      ? `El IVA de ${sinIva.map((t) => NOMBRE_TIPO[t]).join(' y ')} no está configurado. El Jefe lo configura en Configuración → Facturación.`
      : null;
  const c = valor.cliente;
  return (
    <div className="factura-cobro">
      <label className="checkbox-linea">
        <input
          type="checkbox"
          checked={valor.pedir}
          disabled={disabled || !!motivo}
          onChange={(e) => onChange({ ...valor, pedir: e.target.checked })}
        />
        <FileCheck2 size={16} aria-hidden /> El cliente pide factura electrónica
      </label>
      {motivo && (
        <MensajeFijo tono="info" style={{ marginTop: 8 }}>
          No se puede emitir factura electrónica: {motivo}
        </MensajeFijo>
      )}
      {valor.pedir && !motivo && <CamposComprador cliente={c} onChange={(cliente) => onChange({ ...valor, cliente })} disabled={disabled} />}
    </div>
  );
};

/** Documento, nombre y correo de quien pide la factura. */
export const CamposComprador: React.FC<{ cliente: ClienteFactura; onChange: (c: ClienteFactura) => void; disabled?: boolean }> = ({
  cliente: c,
  onChange,
  disabled,
}) => {
  const set = (cambios: Partial<ClienteFactura>) => onChange({ ...c, ...cambios });
  const error = errorClienteFactura(c);
  return (
        <div className="factura-cobro-campos">
          <div className="form-group">
            <label className="form-label" htmlFor="fe-tipo">Tipo de documento</label>
            <select id="fe-tipo" className="form-input" value={c.tipo_documento} disabled={disabled}
              onChange={(e) => set({ tipo_documento: e.target.value as TipoDocumentoFactura })}>
              {TIPOS_DOC.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="fe-doc">Número</label>
            <input id="fe-doc" className="form-input" value={c.documento} disabled={disabled} inputMode="numeric"
              onChange={(e) => set({ documento: e.target.value })} />
          </div>
          {c.tipo_documento === 'NIT' && (
            <div className="form-group">
              <label className="form-label" htmlFor="fe-dv">DV</label>
              <input id="fe-dv" className="form-input" value={c.dv ?? ''} maxLength={1} disabled={disabled}
                onChange={(e) => set({ dv: e.target.value })} />
            </div>
          )}
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label" htmlFor="fe-nombre">{c.tipo_documento === 'NIT' ? 'Razón social' : 'Nombre completo'}</label>
            <input id="fe-nombre" className="form-input" value={c.nombre} disabled={disabled}
              onChange={(e) => set({ nombre: e.target.value })} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label" htmlFor="fe-correo">Correo (opcional: ahí le llega la factura)</label>
            <input id="fe-correo" type="email" className="form-input" value={c.correo ?? ''} disabled={disabled}
              onChange={(e) => set({ correo: e.target.value })} />
          </div>
          {error && <p className="form-error-msg" style={{ gridColumn: '1 / -1' }}>{error}</p>}
        </div>
  );
};

/** La factura del cobro, en la pantalla del recibo. */
export const FacturaEnRecibo: React.FC<{ factura: FacturaResumen | null | undefined; transmitiendo?: boolean }> = ({
  factura,
  transmitiendo,
}) => {
  if (!factura) return null;
  if (factura.estado === 'aceptada') {
    return (
      <MensajeFijo tono="info" titulo={`Factura electrónica ${factura.numero ?? ''}`} style={{ marginTop: 12 }}>
        La DIAN la aceptó. CUFE: <span style={{ wordBreak: 'break-all' }}>{factura.cufe}</span>
        {factura.public_url && (
          <>
            {' · '}
            <a href={factura.public_url} target="_blank" rel="noreferrer">Ver factura</a>
          </>
        )}
        {factura.observaciones_dian && <div style={{ marginTop: 6 }}>Observaciones de la DIAN: {factura.observaciones_dian}</div>}
      </MensajeFijo>
    );
  }
  if (factura.estado === 'rechazada') {
    return (
      <MensajeFijo tono="error" titulo="Factura electrónica no emitida" style={{ marginTop: 12 }}>
        {factura.motivo ?? 'Factus la rechazó.'} La revisa el administrador en Caja → Facturas.
      </MensajeFijo>
    );
  }
  return (
    <MensajeFijo tono="advertencia" titulo="Factura electrónica en trámite" style={{ marginTop: 12 }}>
      {transmitiendo ? 'Enviando a la DIAN…' : 'Se enviará a la DIAN en unos minutos. El cobro ya quedó registrado.'}
      {factura.motivo && !transmitiendo && <div style={{ marginTop: 6 }}>{factura.motivo}</div>}
    </MensajeFijo>
  );
};
