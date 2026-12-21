import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Avatar } from '@web/components/ui/Avatar';
import { Button } from '@web/components/ui/Button';
import { EstadoDeportistaBadge } from '@web/components/ui/EstadoDeportistaBadge';
import { Input, SearchInput } from '@web/components/ui/Input';
import { Modal } from '@web/components/ui/Modal';
import { formatCOP, formatDocumento, formatFecha } from '@web/utils/formato';
import { cajaService } from '../api/caja.service';
import { ingresoService } from '../api/ingreso.service';
import { aErrorGymDesk } from '../api/tauri';
import { FacturaCampos, useFactura } from '../components/FacturaCampos';
import { PanelPago, usePago } from '../components/PanelPago';
import { MensajeError } from '../components/Piezas';
import { useEnvio } from '../hooks/useEnvio';
import type { CobroMembresiaRegistrado, DatosMostrador, OpcionesMembresia } from '../types/caja.types';
import type { ClienteEvaluado } from '../types/ingreso.types';

const MOTIVO_MINIMO = 4;

/** Una fecha sin hora se ancla al mediodía de Bogotá para no pintarse el día anterior. */
const fecha = (dia: string) => formatFecha(`${dia}T12:00:00-05:00`);

function entero(valor: string): number | null {
  if (valor.trim() === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * Renovar la membresía de un cliente o venderle un plan, con red o sin ella (fase 3B). El pago entra al
 * turno abierto y el cliente puede entrar de inmediato. Cliente nuevo, paquetes y cambio de plan: en la web.
 */
export const MembresiasCaja: React.FC<{
  mostrador: DatosMostrador;
  /** Cliente que llega desde Control de ingreso con "Renovar". */
  clienteInicial?: string | null;
  onClienteInicialUsado?: () => void;
  /** Cambia cuando la cabecera pide "Asignar plan": lleva el foco a la búsqueda. */
  foco?: number;
  onCobrado: (c: CobroMembresiaRegistrado) => void;
}> = ({ mostrador, clienteInicial, onClienteInicialUsado, foco, onCobrado }) => {
  const [busqueda, setBusqueda] = useState('');
  const [sugerencias, setSugerencias] = useState<ClienteEvaluado[]>([]);
  const [opciones, setOpciones] = useState<OpcionesMembresia | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [precioCobrado, setPrecioCobrado] = useState('');
  const [motivo, setMotivo] = useState('');
  const [confirmando, setConfirmando] = useState(false);
  const envio = useEnvio();

  const limpiarCobro = () => {
    setPrecioCobrado('');
    setMotivo('');
  };

  const elegir = useCallback(async (deportistaId: string) => {
    setSugerencias([]);
    setBusqueda('');
    setErrorCarga(null);
    try {
      const o = await cajaService.opcionesMembresia(deportistaId);
      setOpciones(o);
      setPlanId(o.planes[0]?.id ?? null);
    } catch (err) {
      setOpciones(null);
      setErrorCarga(aErrorGymDesk(err).mensaje);
    }
  }, []);

  useEffect(() => {
    if (!clienteInicial) return;
    void elegir(clienteInicial);
    onClienteInicialUsado?.();
  }, [clienteInicial, elegir, onClienteInicialUsado]);

  useEffect(() => {
    if (foco) document.getElementById('caja-memb-cliente')?.focus();
  }, [foco]);

  useEffect(() => {
    if (busqueda.trim().length < 2) {
      setSugerencias([]);
      return;
    }
    const t = window.setTimeout(() => {
      ingresoService.buscar(busqueda).then(setSugerencias).catch(() => setSugerencias([]));
    }, 180);
    return () => window.clearTimeout(t);
  }, [busqueda]);

  const plan = opciones?.planes.find((p) => p.id === planId) ?? null;
  const renovar = opciones?.renovacion ?? null;
  const lista = renovar ? renovar.precio_lista : plan?.precio ?? 0;
  const venceNueva = renovar ? renovar.fecha_vencimiento_nueva : plan?.fecha_vencimiento ?? null;
  const cobradoEscrito = entero(precioCobrado);
  const total = cobradoEscrito ?? lista;
  const pago = usePago(mostrador.metodos_pago, total, confirmando);
  const factura = useFactura(confirmando, opciones ? { tipo_documento: opciones.cliente.tipo_documento, documento: opciones.cliente.documento, nombre: opciones.cliente.nombre } : null);
  const puedeCobrar = !!opciones && !opciones.aviso && (!!renovar || !!plan);

  const problema = (() => {
    if (!puedeCobrar) return 'Elige un cliente.';
    if (total <= 0) return 'El valor a cobrar debe ser mayor que cero.';
    if (cobradoEscrito !== null && cobradoEscrito < lista && motivo.trim().length < MOTIVO_MINIMO) return 'Escribe el motivo del descuento.';
    return null;
  })();
  const cobrar = () => {
    const r = pago.resultado;
    if (!opciones || !r) return;
    const conDescuento = cobradoEscrito !== null && cobradoEscrito !== lista;
    void envio.enviar(async () => {
      const c = await cajaService.cobrarMembresia({
        deportista_id: opciones.cliente.id,
        accion: renovar ? 'renovar' : 'vender',
        plan_id: renovar ? undefined : planId ?? undefined,
        precio_cobrado: conDescuento ? cobradoEscrito ?? undefined : undefined,
        motivo_descuento: conDescuento ? motivo.trim() : undefined,
        metodo: r.metodo,
        pagos: r.pagos,
        valor_recibido: r.valor_recibido,
        nota: r.nota,
        factura: factura.resultado,
      });
      setOpciones(null);
      limpiarCobro();
      setConfirmando(false);
      onCobrado(c);
    });
  };

  const c = opciones?.cliente;
  return (
    <section className="card">
      {!c ? (
        <>
          <div className="form-section-head">
            <div>
              <div className="form-section-title">Elige al deportista</div>
              <div className="form-section-desc">Búscalo por nombre o documento, o elígelo de la lista «Por cobrar».</div>
            </div>
          </div>
          <SearchInput
            id="caja-memb-cliente"
            placeholder="Buscar por nombre o número de documento"
            aria-label="Buscar cliente por nombre o documento"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
          {sugerencias.length > 0 && (
            <ul className="gd-ingreso-sugerencias" style={{ marginTop: 10, maxWidth: 360 }}>
              {sugerencias.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => void elegir(s.id)}>
                    <span className="gd-ingreso-sugerencia-nombre">{s.nombre}</span>
                    <span className="gd-ingreso-sugerencia-doc">{formatDocumento(s.tipo_documento, s.documento)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {errorCarga && <MensajeError>{errorCarga}</MensajeError>}
          <p className="form-hint" style={{ marginTop: 12 }}>
            ¿Cliente nuevo? Regístralo en Deportistas y luego véndele el plan aquí.
          </p>
        </>
      ) : (
        <>
          <div className="ficha-perfil" style={{ paddingTop: 0 }}>
            <Avatar name={c.nombre} src={c.foto} />
            <div className="ficha-perfil-text">
              <div className="ficha-nombre">{c.nombre}</div>
              <div className="ficha-doc">{formatDocumento(c.tipo_documento, c.documento)}</div>
              {opciones.membresia && (
                <div className="ficha-doc">
                  {opciones.membresia.plan_nombre} · vence el {fecha(opciones.membresia.fecha_vencimiento)}
                </div>
              )}
              <EstadoDeportistaBadge estado={c.estado} />
            </div>
            <button type="button" className="icon-btn ghost" aria-label="Cambiar cliente" onClick={() => { setOpciones(null); limpiarCobro(); }}>
              <X size={16} />
            </button>
          </div>

          {opciones.aviso ? (
            <div className="gd-aviso" role="status" style={{ marginTop: 14 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{opciones.aviso}</span>
            </div>
          ) : renovar ? (
            <div className="gd-planes" style={{ marginTop: 14 }}>
              <button type="button" className="card gd-plan-card activo">
                <span className="gd-plan-nombre">Renovar {opciones.membresia?.plan_nombre ?? 'plan'}</span>
                <span className="gd-plan-precio">{formatCOP(renovar.precio_lista)}</span>
                <span className="gd-plan-detalle">{renovar.dias} días · queda hasta el {fecha(renovar.fecha_vencimiento_nueva)}</span>
              </button>
            </div>
          ) : (
            <div className="gd-planes" role="radiogroup" aria-label="Plan a vender" style={{ marginTop: 14 }}>
              {opciones.planes.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={planId === p.id} className={`card gd-plan-card ${planId === p.id ? 'activo' : ''}`} onClick={() => setPlanId(p.id)}>
                  <span className="gd-plan-nombre">{p.nombre}</span>
                  <span className="gd-plan-precio">{formatCOP(p.precio)}</span>
                  <span className="gd-plan-detalle">{p.duracion_dias} días · hasta el {fecha(p.fecha_vencimiento)}</span>
                </button>
              ))}
            </div>
          )}

          {puedeCobrar && (
            <>
              {mostrador.puede_descontar && (
                <details className="gd-descuento" style={{ marginTop: 12 }}>
                  <summary>Descuento (hasta {mostrador.tope_descuento_pct} %)</summary>
                  <Input label="Valor cobrado (COP)" moneda value={precioCobrado} onChange={(e) => setPrecioCobrado(e.target.value)} />
                  <Input label="Motivo del descuento" value={motivo} maxLength={255} onChange={(e) => setMotivo(e.target.value)} />
                </details>
              )}
              <div className="venta-total" style={{ marginTop: 14 }}>
                <span>Total</span>
                <strong>{formatCOP(total)}</strong>
              </div>
              {problema && <p className="form-hint">{problema}</p>}
              <Button variant="primary" size="lg" className="venta-cobrar" style={{ marginTop: 10 }} disabled={problema !== null} onClick={() => setConfirmando(true)}>
                Pagar {formatCOP(total)}
              </Button>
            </>
          )}
        </>
      )}

      <Modal isOpen={confirmando} onClose={() => !envio.enviando && setConfirmando(false)} title={renovar ? 'Pago de la renovación' : 'Pago del plan'} maxWidth="560px"
        footer={<>
          <Button variant="outline" onClick={() => setConfirmando(false)} disabled={envio.enviando}>Volver</Button>
          <Button isLoading={envio.enviando} disabled={!pago.resultado || factura.problema !== null} onClick={cobrar}>{renovar ? 'Confirmar renovación' : 'Confirmar venta'}</Button>
        </>}>
        <PanelPago metodos={mostrador.metodos_pago} llaves={mostrador.llaves_pago} total={total} pago={pago} disabled={envio.enviando}
          detalle={`${c?.nombre ?? ''} · ${renovar ? `Renovar ${opciones?.membresia?.plan_nombre ?? 'plan'}` : plan?.nombre ?? ''}${venceNueva ? ` · hasta el ${fecha(venceNueva)}` : ''}`} />
        {mostrador.facturacion_activa && <FacturaCampos factura={factura} disabled={envio.enviando} />}
        {envio.error && <MensajeError>{envio.error}</MensajeError>}
      </Modal>
    </section>
  );
};
