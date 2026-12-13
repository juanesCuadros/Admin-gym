import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Printer } from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import { Modal } from '@web/components/ui/Modal';
import { formatCOP, formatFecha, formatFechaHora } from '@web/utils/formato';
import QRCode from 'qrcode';
import { cajaService } from '../api/caja.service';
import type { CobroMembresiaRegistrado, EstadoFactura, LlavePago, VentaRegistrada } from '../types/caja.types';
import { etiquetaLlave } from './llaves';

export interface DatosRecibo {
  /** Id del cobro (venta o pago de membresía): con él se consulta su factura electrónica. */
  cobroId: string;
  titulo: string;
  numero: string;
  fecha: string;
  cliente: string | null;
  lineas: { descripcion: string; cantidad: number; valor: number }[];
  total: number;
  medios: { metodo: string; monto: number }[];
  recibido: number | null;
  cambio: number | null;
  nota: string | null;
  /** Llaves de pago del gimnasio: salen en todos los recibos. */
  llaves: LlavePago[];
}

const corto = (id: string) => id.replace(/-/g, '').slice(0, 8).toUpperCase();
const dia = (d: string) => formatFecha(`${d}T12:00:00-05:00`);

export function reciboDeVenta(v: VentaRegistrada, llaves: LlavePago[] = []): DatosRecibo {
  return {
    cobroId: v.id,
    titulo: 'Recibo de venta',
    numero: corto(v.id),
    fecha: v.ocurrida_en,
    cliente: v.deportista_nombre,
    lineas: v.items.map((i) => ({ descripcion: i.descripcion, cantidad: i.cantidad, valor: i.subtotal })),
    total: v.total,
    medios: v.tipo_medio === 'mixto' ? v.pagos.map((p) => ({ metodo: p.metodo, monto: p.monto })) : [{ metodo: v.metodo, monto: v.total }],
    recibido: v.valor_recibido,
    cambio: v.cambio,
    nota: null,
    llaves,
  };
}

export function reciboDeMembresia(c: CobroMembresiaRegistrado, llaves: LlavePago[] = []): DatosRecibo {
  return {
    cobroId: c.id,
    titulo: c.tipo === 'renovacion' ? 'Recibo de renovación' : 'Recibo de membresía',
    numero: corto(c.id),
    fecha: c.ocurrida_en,
    cliente: c.deportista_nombre,
    lineas: [{ descripcion: `${c.tipo === 'renovacion' ? 'Renovación' : 'Plan'} ${c.plan_nombre}`, cantidad: 1, valor: c.precio_cobrado }],
    total: c.precio_cobrado,
    medios: c.tipo_medio === 'mixto' ? c.pagos.map((p) => ({ metodo: p.metodo, monto: p.monto })) : [{ metodo: c.metodo, monto: c.precio_cobrado }],
    recibido: c.valor_recibido,
    cambio: c.cambio,
    nota: `Vigente hasta el ${dia(c.fecha_vencimiento_nueva)}`,
    llaves,
  };
}

/** El recibo en sí: se ve en pantalla y es lo único que sale al imprimir (80 mm o carta). */
/** Dibuja el QR de la DIAN a partir de su texto. */
const QrFactura: React.FC<{ texto: string }> = ({ texto }) => {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    QRCode.toDataURL(texto, { margin: 1, width: 240 }).then((u) => vivo && setSrc(u)).catch(() => vivo && setSrc(null));
    return () => { vivo = false; };
  }, [texto]);
  return src ? <img src={src} alt="QR de la factura electrónica" /> : null;
};

/** Lo que dice el recibo de la factura electrónica, según su estado (contrato de la web, §5.1). */
const BloqueFactura: React.FC<{ f: EstadoFactura | 'cargando' }> = ({ f }) => {
  if (f === 'cargando') return <div className="gd-recibo-centro"><span>Emitiendo factura electrónica…</span></div>;
  if (f.estado === 'aceptada') {
    return (
      <div className="gd-recibo-factura">
        <strong>Factura electrónica No. {f.numero}</strong>
        {f.comprador && <span>Comprador: {f.comprador}</span>}
        {f.qr_url && <QrFactura texto={f.qr_url} />}
        {f.cufe && <span className="cufe">CUFE: {f.cufe}</span>}
      </div>
    );
  }
  const texto = f.estado === 'rechazada' || f.estado === 'no_emitida' || f.estado === 'cancelada'
    ? 'Factura electrónica no emitida: la revisa el administrador'
    : 'Factura electrónica en trámite';
  return <div className="gd-recibo-centro"><strong>{texto}</strong>{f.comprador && <span>Comprador: {f.comprador}</span>}</div>;
};

const Papel: React.FC<{ r: DatosRecibo; gimnasio: string; atendio: string; factura: EstadoFactura | 'cargando' | null }> = ({ r, gimnasio, atendio, factura }) => (
  <div className="gd-recibo">
    <div className="gd-recibo-centro">
      <strong className="gd-recibo-gym">{gimnasio}</strong>
      <span>{r.titulo}</span>
      <span>N.º {r.numero}</span>
      <span>{formatFechaHora(r.fecha)}</span>
    </div>
    {r.cliente && <div className="gd-recibo-fila"><span>Cliente</span><span>{r.cliente}</span></div>}
    <div className="gd-recibo-sep" />
    {r.lineas.map((l, i) => (
      <div key={i} className="gd-recibo-fila">
        <span>{l.cantidad > 1 ? `${l.cantidad} × ` : ''}{l.descripcion}</span>
        <span>{formatCOP(l.valor)}</span>
      </div>
    ))}
    <div className="gd-recibo-sep" />
    <div className="gd-recibo-fila gd-recibo-total"><span>TOTAL</span><span>{formatCOP(r.total)}</span></div>
    {r.medios.map((m) => (
      <div key={m.metodo} className="gd-recibo-fila"><span>{m.metodo}</span><span>{formatCOP(m.monto)}</span></div>
    ))}
    {r.recibido !== null && <div className="gd-recibo-fila"><span>Recibido</span><span>{formatCOP(r.recibido)}</span></div>}
    {r.cambio !== null && r.cambio > 0 && <div className="gd-recibo-fila"><span>Cambio</span><span>{formatCOP(r.cambio)}</span></div>}
    {r.llaves.length > 0 && (
      <>
        <div className="gd-recibo-sep" />
        {r.llaves.map((l) => (
          <div key={l.id} className="gd-recibo-fila"><span>{etiquetaLlave(l.tipo)}</span><span>{l.valor}</span></div>
        ))}
      </>
    )}
    {factura && <><div className="gd-recibo-sep" /><BloqueFactura f={factura} /></>}
    {r.nota && <><div className="gd-recibo-sep" /><div className="gd-recibo-centro"><strong>{r.nota}</strong></div></>}
    <div className="gd-recibo-sep" />
    <div className="gd-recibo-centro gd-recibo-pie">
      <span>Atendió: {atendio}</span>
      <span>¡Gracias por entrenar con nosotros!</span>
    </div>
  </div>
);

/** Después de cobrar: confirmación con la vista previa del recibo y el botón para imprimirlo. */
export const ReciboModal: React.FC<{ recibo: DatosRecibo | null; gimnasio: string; atendio: string; onCerrar: () => void }> = ({
  recibo,
  gimnasio,
  atendio,
  onCerrar,
}) => {
  // Si el cobro pidió factura: se muestra "en trámite" de inmediato y, con red, se sube lo pendiente y se pide emitirla.
  const [factura, setFactura] = useState<EstadoFactura | 'cargando' | null>(null);
  const cobroId = recibo?.cobroId;
  useEffect(() => {
    setFactura(null);
    if (!cobroId) return;
    let vivo = true;
    (async () => {
      try {
        const inicial = await cajaService.facturaDeCobro(cobroId, false);
        if (!vivo || inicial.estado === 'ninguna') return;
        setFactura('cargando');
        const final = await cajaService.facturaDeCobro(cobroId, true);
        if (vivo) setFactura(final);
      } catch {
        // Sin poder consultar, el cobro sigue bien: el recibo dice "en trámite".
        if (vivo) setFactura((f) => (f === 'cargando' ? { estado: 'solicitada', numero: null, cufe: null, qr_url: null, public_url: null, motivo: null, comprador: null } : f));
      }
    })();
    return () => { vivo = false; };
  }, [cobroId]);
  return (
  <>
    <Modal
      isOpen={recibo !== null}
      onClose={onCerrar}
      title="Cobro registrado"
      maxWidth="460px"
      footer={
        <>
          <Button variant="outline" onClick={onCerrar}>Listo</Button>
          <Button leftIcon={<Printer size={16} />} onClick={() => window.print()}>Imprimir recibo</Button>
        </>
      }
    >
      <div className="gd-recibo-ok"><CheckCircle2 size={20} /> Quedó registrado en la caja del turno.</div>
      {recibo && <Papel r={recibo} gimnasio={gimnasio} atendio={atendio} factura={factura} />}
    </Modal>
    {recibo && createPortal(<div id="gd-recibo-imprimir"><Papel r={recibo} gimnasio={gimnasio} atendio={atendio} factura={factura} /></div>, document.body)}
  </>
  );
};
