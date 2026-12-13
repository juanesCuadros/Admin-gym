import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Receipt } from 'lucide-react';
import { cajaService } from '../../api/caja.service';
import { myGymService } from '../../api/myGym.service';
import { ApiError, toApiError } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useCajaTurno } from '../../contexts/CajaTurnoContext';
import { FilaMedio, PagoDividido, efectivoDeFilas, filasIniciales, mediosDeFilas, metodoAlElegirTipo, repartoCompleto, tipoMedioDe } from '../../components/ui/PagoDividido';
import { Drawer } from '../../components/ui/Drawer';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Input';
import { MensajeFijo } from '../../components/estados/Estados';
import { formatCOP } from '../../utils/formato';
import { formatFechaNegocio } from '../../utils/fechasBogota';
import type { InfoGymResponse } from '../../types/myGym.types';
import { facturacionService } from '../../api/facturacion.service';
import {
  FacturaEnRecibo,
  LlavesDelMedio,
  SolicitudFacturaForm,
  errorClienteFactura,
  facturaVacia,
  solicitudDe,
  useDatosCobro,
  type ValorFactura,
} from '../../components/caja/OpcionesCobro';
import type { PagoVenta } from '../../types/membresias.types';
import type {
  DetallesDescuentoSuperaTope,
  PagoMembresiaResponseDto,
  RegistrarPagoMembresiaRequest,
} from '../../types/caja.types';

/**
 * Qué se cobra:
 * - `membresia` / `paquete`: renovación con `POST /caja/pagos-membresia` (suma días).
 * - `venta`: vender un plan (asignar, cambio de plan o plan grupal). La membresía y su cobro se crean en un
 *   solo envío con `registrar`; el cobro no suma días porque la vigencia ya la da el plan.
 */
/** Datos del deportista para prellenar la factura electrónica, si el cliente la pide. */
export type CompradorCobro = { tipo_documento?: string | null; documento?: string | null; nombre?: string | null; correo?: string | null };

export type DestinoCobro =
  | { tipo: 'membresia'; membresiaId: string; titulo: string; detalle?: string; precioLista: number; comprador?: CompradorCobro }
  | { tipo: 'paquete'; paqueteId: string; titulo: string; detalle?: string; precioLista: number; comprador?: CompradorCobro }
  | {
      tipo: 'venta';
      comprador?: CompradorCobro;
      titulo: string;
      detalle?: string;
      precioLista: number;
      registrar: (pago: PagoVenta, idempotencyKey: string) => Promise<PagoMembresiaResponseDto>;
      /** Traduce los errores propios de la venta (p. ej. los del plan grupal); `null` usa los de cobro. */
      traducirError?: (err: ApiError) => string | null;
    };

interface CobroMembresiaModalProps {
  destino: DestinoCobro | null;
  onCerrar: () => void;
  onCobrado: (pago: PagoMembresiaResponseDto) => void;
}

function entero(valor: string): number | null {
  if (valor.trim() === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n) : null;
}


/** Mensaje claro para los errores de descuento del contrato 1.2. */
function mensajeError(err: ApiError): string {
  switch (err.codigo) {
    case 'DESCUENTOS_DESHABILITADOS':
      return 'Este gimnasio no permite descuentos. Cobra el precio de lista.';
    case 'SIN_PERMISO_DESCUENTO':
      return 'No tienes permiso para aplicar descuentos. Cobra el precio de lista o pide al Jefe que haga el cobro.';
    case 'DESCUENTO_SUPERA_TOPE': {
      const tope = (err.detalles as DetallesDescuentoSuperaTope | null)?.tope_pct;
      return tope !== undefined && tope !== null
        ? `El descuento supera el tope del gimnasio (${Number(tope)} %).`
        : 'El descuento supera el tope permitido por el gimnasio.';
    }
    case 'NO_HAY_TURNO_ABIERTO':
      return 'Necesitas la caja abierta a tu nombre para cobrar.';
    case 'PAGO_INSUFICIENTE':
      return 'El valor recibido es menor al valor a cobrar. No se aceptan abonos.';
    default:
      return err.message;
  }
}

/**
 * Cobro de una venta o de una renovación (GW-RF-15, contratos 1.2 y 1.3).
 * Precio editable: si se cobra menos que el de lista exige motivo. La `X-Idempotency-Key` se crea en el
 * primer intento y se conserva en los reintentos; cambiar lo que se cobra la renueva.
 */
export const CobroMembresiaModal: React.FC<CobroMembresiaModalProps> = ({ destino, onCerrar, onCobrado }) => {
  const { hasPermission } = useAuth();
  const { turnoPropio, turno, refrescar: refrescarTurno } = useCajaTurno();
  const puedeCobrar = hasPermission('caja', 'crear');
  const puedeVerConfig = hasPermission('configuracion', 'leer');

  const [info, setInfo] = useState<InfoGymResponse | null>(null);
  const [precioCobrado, setPrecioCobrado] = useState('');
  const [motivo, setMotivo] = useState('');
  const [metodo, setMetodo] = useState('efectivo');
  const [tipoMedioManual, setTipoMedioManual] = useState<'efectivo' | 'otro'>('efectivo');
  const [valorRecibido, setValorRecibido] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [errorMotivo, setErrorMotivo] = useState<string | null>(null);
  const [recibo, setRecibo] = useState<PagoMembresiaResponseDto | null>(null);
  // Pago mixto: `null` = un solo medio.
  const [filasMedio, setFilasMedio] = useState<FilaMedio[] | null>(null);
  const { estado: estadoFacturacion, llaves } = useDatosCobro();
  const [factura, setFactura] = useState<ValorFactura>(facturaVacia());
  const [transmitiendo, setTransmitiendo] = useState(false);
  useEffect(() => {
    setFactura(facturaVacia(destino?.comprador));
  }, [destino]);

  // Configuración del gimnasio (métodos de pago y regla de descuentos). Sin permiso, decide el backend.
  useEffect(() => {
    if (!destino || !puedeVerConfig) return;
    myGymService
      .getInfo()
      .then((i) => {
        setInfo(i);
        if (i.metodos_pago?.length) setMetodo(i.metodos_pago.find((m) => m.toLowerCase() === 'efectivo') ?? i.metodos_pago[0]);
      })
      .catch(() => setInfo(null));
  }, [destino, puedeVerConfig]);

  useEffect(() => {
    if (!destino) return;
    setPrecioCobrado(String(destino.precioLista));
    setMotivo('');
    setValorRecibido('');
    setFilasMedio(null);
    setIdempotencyKey(null);
    setError(null);
    setErrorMotivo(null);
    setRecibo(null);
  }, [destino]);

  // Cualquier cambio en lo que se cobra es otra operación: la clave anterior deja de servir.
  useEffect(() => {
    setIdempotencyKey(null);
  }, [precioCobrado, motivo, metodo, tipoMedioManual, valorRecibido, filasMedio]);

  if (!destino) return null;

  const metodosConfigurados = info?.metodos_pago?.length ? info.metodos_pago : null;
  const tipoMedio = metodosConfigurados ? tipoMedioDe(metodo) : tipoMedioManual;
  const descuentosApagados = info?.permitir_descuentos === false;
  const tope = info?.tope_descuento_pct;

  const lista = destino.precioLista;
  const cobrado = entero(precioCobrado);
  const hayDescuento = cobrado !== null && cobrado < lista;
  const pct = hayDescuento && lista > 0 ? ((lista - (cobrado as number)) / lista) * 100 : 0;
  const recibido = entero(valorRecibido);

  let errorPrecio: string | null = null;
  if (cobrado === null || cobrado <= 0) errorPrecio = 'Escribe el valor a cobrar.';
  else if (cobrado > lista) errorPrecio = 'El valor cobrado no puede superar el precio de lista.';
  else if (hayDescuento && descuentosApagados) errorPrecio = 'Este gimnasio no permite descuentos.';
  else if (hayDescuento && tope !== undefined && pct > tope) errorPrecio = `El descuento supera el tope del gimnasio (${tope} %).`;
  const motivoFaltante = hayDescuento && !motivo.trim();
  // Lo que debe entregarse en efectivo: todo, o solo la parte en efectivo de un pago mixto.
  const aCobrarEnEfectivo = filasMedio ? efectivoDeFilas(filasMedio) : tipoMedio === 'efectivo' ? cobrado ?? 0 : 0;
  const errorRecibido =
    aCobrarEnEfectivo > 0 && recibido !== null && recibido < aCobrarEnEfectivo
      ? filasMedio
        ? 'El efectivo recibido es menor a la parte en efectivo.'
        : 'El valor recibido es menor al valor a cobrar. No se aceptan abonos.'
      : null;
  const cambio = aCobrarEnEfectivo > 0 && recibido !== null ? recibido - aCobrarEnEfectivo : null;
  const repartoIncompleto = !!filasMedio && !repartoCompleto(filasMedio, cobrado ?? 0);

  const errorFactura = factura.pedir ? errorClienteFactura(factura.cliente) : null;
  const listo =
    puedeCobrar && turnoPropio && !errorPrecio && !errorRecibido && (!!filasMedio || !!metodo.trim()) && !repartoIncompleto && !errorFactura && !enviando;

  const cobrar = async () => {
    if (motivoFaltante) {
      setErrorMotivo('El descuento exige un motivo.');
      return;
    }
    if (!listo || cobrado === null) return;
    const clave = idempotencyKey ?? crypto.randomUUID();
    setIdempotencyKey(clave);
    setEnviando(true);
    setError(null);
    setErrorMotivo(null);

    const pagoBase: PagoVenta = {
      monto: cobrado,
      metodo: filasMedio ? 'mixto' : metodo.trim(),
      tipo_medio: filasMedio ? 'mixto' : tipoMedio,
      pagos: filasMedio ? mediosDeFilas(filasMedio) : undefined,
      valor_recibido: aCobrarEnEfectivo > 0 && recibido !== null ? recibido : undefined,
      factura: solicitudDe(factura),
    };
    if (hayDescuento) {
      pagoBase.precio_cobrado = cobrado;
      pagoBase.motivo_descuento = motivo.trim();
    }

    try {
      let pago: PagoMembresiaResponseDto;
      if (destino.tipo === 'venta') {
        pago = await destino.registrar(pagoBase, clave);
      } else {
        const data: RegistrarPagoMembresiaRequest = { ...pagoBase, dias_agregados: 0 };
        if (destino.tipo === 'membresia') data.membresia_id = destino.membresiaId;
        else data.paquete_id = destino.paqueteId;
        pago = await cajaService.registrarPagoMembresia(data, clave);
      }
      setRecibo(pago);
      setIdempotencyKey(null);
      if (pago.factura && pago.factura.estado === 'pendiente') {
        setTransmitiendo(true);
        facturacionService
          .transmitir(pago.factura.id)
          .then((f) => setRecibo((r) => (r && r.id === pago.id ? { ...r, factura: f } : r)))
          .catch(() => undefined)
          .finally(() => setTransmitiendo(false));
      }
      refrescarTurno();
      onCobrado(pago);
    } catch (e) {
      // La clave se conserva: reintentar sin cambiar nada no cobra dos veces.
      const err = toApiError(e);
      if (err.codigo === 'MOTIVO_DESCUENTO_REQUERIDO') setErrorMotivo(err.message);
      else setError(err);
      if (err.codigo === 'NO_HAY_TURNO_ABIERTO') refrescarTurno();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Drawer
      isOpen={!!destino}
      onClose={() => !enviando && onCerrar()}
      title={destino.tipo === 'venta' ? 'Cobrar y registrar la venta' : destino.tipo === 'paquete' ? 'Renovar plan grupal' : 'Renovar membresía'}

      footer={
        recibo ? (
          <Button variant="primary" onClick={onCerrar}>
            Listo
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={onCerrar} disabled={enviando}>
              Cancelar
            </Button>
            <Button variant="primary" leftIcon={<Receipt size={16} />} onClick={cobrar} isLoading={enviando} disabled={!listo}>
              Cobrar {cobrado !== null && cobrado > 0 ? formatCOP(cobrado) : ''}
            </Button>
          </>
        )
      }
    >
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontWeight: 500 }}>{destino.titulo}</div>
        {destino.detalle && <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{destino.detalle}</div>}
      </div>

      {recibo ? (
        <MensajeFijo tono="info" titulo={`Pago registrado · ${formatCOP(recibo.monto)}`}>
          <div>
            Precio de lista {formatCOP(recibo.precio_lista ?? lista)} · cobrado {formatCOP(recibo.precio_cobrado ?? recibo.monto)}
            {Number(recibo.descuento_pct ?? 0) > 0 && <> · descuento {Number(recibo.descuento_pct)} %</>}
          </div>
          {recibo.nueva_fecha_vencimiento && <div>Nuevo vencimiento: {formatFechaNegocio(recibo.nueva_fecha_vencimiento)}</div>}
          {recibo.cambio_devuelto !== null && recibo.cambio_devuelto !== undefined && Number(recibo.cambio_devuelto) > 0 && (
            <div>
              Cambio: <strong>{formatCOP(recibo.cambio_devuelto)}</strong>
            </div>
          )}
          {recibo.idempotente_reintento && <div>Este pago ya estaba registrado: no se cobró dos veces.</div>}
        </MensajeFijo>
      ) : null}
      {recibo ? (
        <FacturaEnRecibo factura={recibo.factura} transmitiendo={transmitiendo} />
      ) : (
        <>
          {!puedeCobrar && (
            <MensajeFijo tono="info" style={{ marginBottom: 12 }}>
              No tienes permiso para cobrar en caja.
            </MensajeFijo>
          )}
          {puedeCobrar && !turnoPropio && (
            <MensajeFijo
              tono="advertencia"
              titulo={turno ? `La caja está abierta por ${turno.abierto_por_nombre ?? turno.staff_nombre}` : 'No tienes un turno de caja abierto'}
              accion={
                <Link to="/caja" className="btn btn-primary btn-sm">
                  Ir a caja
                </Link>
              }
              style={{ marginBottom: 12 }}
            >
              Para cobrar necesitas la caja abierta a tu nombre.
            </MensajeFijo>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-surface-elevated)',
              marginBottom: 12,
            }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>Precio de lista</span>
            <strong>{formatCOP(lista)}</strong>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12 }}>
            <Input
              id="cobro-precio-cobrado"
              label="Valor a cobrar (COP)"
              moneda
              value={precioCobrado}
              disabled={descuentosApagados || enviando}
              onChange={(e) => setPrecioCobrado(e.target.value)}
              error={errorPrecio ?? undefined}
            />
            <Input
              id="cobro-motivo-descuento"
              label={hayDescuento ? 'Motivo del descuento *' : 'Motivo del descuento'}
              value={motivo}
              maxLength={255}
              disabled={!hayDescuento || enviando}
              onChange={(e) => {
                setMotivo(e.target.value);
                setErrorMotivo(null);
              }}
              error={errorMotivo ?? (motivoFaltante && motivo !== '' ? 'El descuento exige un motivo.' : undefined)}
            />
          </div>
          {descuentosApagados && (
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: -6 }}>
              Este gimnasio no permite descuentos: se cobra el precio de lista.
            </p>
          )}
          {hayDescuento && !errorPrecio && (
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: -6 }}>
              Descuento de {formatCOP(lista - (cobrado as number))} ({Math.round(pct * 100) / 100} %)
              {tope !== undefined ? ` · tope del gimnasio ${tope} %` : ''}
            </p>
          )}

          <Button
            variant="ghost"
            size="sm"
            disabled={enviando}
            onClick={() => setFilasMedio(filasMedio ? null : filasIniciales(metodosConfigurados))}
          >
            {filasMedio ? 'Pagar con un solo medio' : 'Dividir el pago entre varios medios'}
          </Button>

          {filasMedio && (
            <PagoDividido
              metodos={metodosConfigurados}
              total={cobrado ?? 0}
              filas={filasMedio}
              onChange={setFilasMedio}
              disabled={enviando}
            />
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {filasMedio ? null : metodosConfigurados ? (
              <Select
                id="cobro-metodo"
                label="Método de pago"
                value={metodo}
                onChange={(e) => setMetodo(e.target.value)}
                options={metodosConfigurados.map((m) => ({ value: m, label: m }))}
              />
            ) : (
              <>
                <Input
                  id="cobro-metodo"
                  label="Método de pago"
                  value={metodo}
                  maxLength={50}
                  placeholder="Ej. Nequi, tarjeta"
                  onChange={(e) => {
                    setMetodo(e.target.value);
                    if (e.target.value.trim()) setTipoMedioManual(tipoMedioDe(e.target.value));
                  }}
                  error={!metodo.trim() ? 'Escribe el método de pago.' : undefined}
                />
                <Select
                  id="cobro-tipo-medio"
                  label="Tipo de medio"
                  value={tipoMedioManual}
                  onChange={(e) => {
                    const tipo = e.target.value as 'efectivo' | 'otro';
                    setTipoMedioManual(tipo);
                    setMetodo((actual) => metodoAlElegirTipo(actual, tipo));
                  }}
                  options={[
                    { value: 'efectivo', label: 'Efectivo' },
                    { value: 'otro', label: 'Otro medio' },
                  ]}
                />
              </>
            )}
            {tipoMedio === 'efectivo' && (
              <Input
                id="cobro-valor-recibido"
                label="Valor recibido (opcional)"
                moneda
                value={valorRecibido}
                onChange={(e) => setValorRecibido(e.target.value)}
                error={errorRecibido ?? undefined}
              />
            )}
          </div>
          {cambio !== null && cambio >= 0 && (
            <div style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>
              Cambio: <strong>{formatCOP(cambio)}</strong>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
            <LlavesDelMedio llaves={llaves} metodos={filasMedio ? filasMedio.map((f) => f.metodo) : [metodo]} />
            <SolicitudFacturaForm
              estado={estadoFacturacion}
              tipos={['membresia']}
              valor={factura}
              onChange={setFactura}
              disabled={enviando}
            />
          </div>

          {error && (
            <MensajeFijo
              tono="error"
              titulo={destino.tipo === 'venta' ? 'No se registró la venta' : 'No se registró el pago'}
              style={{ marginTop: 12 }}
            >
              {(destino.tipo === 'venta' && destino.traducirError?.(error)) || mensajeError(error)}
              {idempotencyKey && error.tipo === 'red' && (
                <div style={{ marginTop: 4 }}>Puedes reintentar: si el pago sí quedó registrado, no se cobrará dos veces.</div>
              )}
            </MensajeFijo>
          )}
        </>
      )}
    </Drawer>
  );
};
