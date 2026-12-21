import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CreditCard,
  DollarSign,
  Lock,
  Minus,
  MinusCircle,
  Package,
  PackageSearch,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Ticket,
  Trash2,
  TrendingUp,
  UserRound,
  X,
} from 'lucide-react';
import { Badge } from '@web/components/ui/Badge';
import { Button } from '@web/components/ui/Button';
import { Card, KpiCard } from '@web/components/ui/Card';
import { Input } from '@web/components/ui/Input';
import { Modal } from '@web/components/ui/Modal';
import { Table } from '@web/components/ui/Table';
import { useToast } from '@web/contexts/ToastContext';
import { formatCOP, formatDocumento, formatFechaHora, formatHora, formatMiles } from '@web/utils/formato';
import { cajaService } from '../api/caja.service';
import { ingresoService } from '../api/ingreso.service';
import { aErrorGymDesk } from '../api/tauri';
import { FacturaCampos, useFactura } from '../components/FacturaCampos';
import { PanelPago, usePago } from '../components/PanelPago';
import { MensajeError } from '../components/Piezas';
import { useEnvio } from '../hooks/useEnvio';
import type { EstadoCaja, MovimientoCaja, NuevoItem, ProductoVenta, ResumenTurno, TipoLinea, VentaRegistrada } from '../types/caja.types';
import type { ClienteEvaluado } from '../types/ingreso.types';
import { CierreDiarioPanel } from './CierreDiarioPanel';
import { CuadreMensualPanel } from './CuadreMensualPanel';

const MOTIVO_MINIMO = 4;

function entero(valor: string): number | null {
  if (valor.trim() === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n) : null;
}

interface Linea {
  clave: string;
  tipo: TipoLinea;
  producto?: ProductoVenta;
  descripcion: string;
  cantidad: number;
  /** Precio de lista; null = pase sin precio configurado, se escribe al cobrar. */
  precioLista: number | null;
  precioEscrito: string;
  precioCobrado: string;
  motivo: string;
}

const ENVIO: Record<string, { texto: string; tono: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  aplicada: { texto: 'En el servidor', tono: 'success' },
  pendiente: { texto: 'Por subir', tono: 'neutral' },
  enviando: { texto: 'Subiendo', tono: 'neutral' },
  retenida: { texto: 'En espera', tono: 'warning' },
  pendiente_revision: { texto: 'Por revisar', tono: 'warning' },
  error: { texto: 'Con error', tono: 'danger' },
};

const precioDe = (l: Linea) => l.precioLista ?? entero(l.precioEscrito) ?? 0;
const cobradoDe = (l: Linea) => entero(l.precioCobrado) ?? precioDe(l);

/** Estado de la caja de la estación, recargado cada 15 s (el envío de cada movimiento cambia al sincronizar). */
export function useCaja() {
  const [estado, setEstado] = useState<EstadoCaja | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [movimientos, setMovimientos] = useState<MovimientoCaja[]>([]);
  const cargar = useCallback(async () => {
    try {
      const e = await cajaService.estado();
      setEstado(e);
      setMovimientos(e.turno ? await cajaService.movimientos() : []);
      setErrorCarga(null);
    } catch (err) {
      setErrorCarga(aErrorGymDesk(err).mensaje);
    }
  }, []);
  useEffect(() => {
    void cargar();
    const t = window.setInterval(() => void cargar(), 15_000);
    return () => window.clearInterval(t);
  }, [cargar]);
  return { estado, errorCarga, movimientos, cargar };
}

/** Sin turno disponible: no hay permiso de caja o la estación aún no lo pudo preparar. */
export const CajaSinTurno: React.FC<{ estado: EstadoCaja; onReintentar?: () => void }> = ({ estado, onReintentar }) => (
  <section className="card" style={{ textAlign: 'center', padding: '40px 20px', marginBottom: 28, maxWidth: 720 }}>
    <Lock size={48} color="var(--text-muted)" style={{ marginBottom: 12 }} />
    <h3 style={{ fontSize: '1.25rem', fontWeight: 500, color: 'var(--text-primary)' }}>No hay turno de caja abierto</h3>
    <p style={{ color: 'var(--text-secondary)', maxWidth: 450, margin: '8px auto 20px auto' }}>
      {estado.mostrador.puede_operar
        ? 'La caja de hoy todavía no está lista. Se abre sola al comenzar el día; vuelve a intentar en un momento.'
        : 'No tienes permiso de caja en este gimnasio. Pídeselo al Jefe.'}
    </p>
    {estado.mostrador.puede_operar && onReintentar && (
      <Button variant="primary" leftIcon={<RefreshCw size={16} />} onClick={onReintentar}>
        Reintentar
      </Button>
    )}
  </section>
);

/** Módulo Caja: la caja de hoy (egresos, movimientos) y el cierre diario. */
export const CajaPanel: React.FC<{ onIrVentas?: () => void }> = ({ onIrVentas }) => {
  const { showToast } = useToast();
  const { estado, errorCarga, movimientos, cargar } = useCaja();
  const [vista, setVista] = useState<'turno' | 'cierre' | 'mes'>('turno');
  const [egresoAbierto, setEgresoAbierto] = useState(false);

  if (errorCarga) return <MensajeError>{errorCarga}</MensajeError>;
  if (!estado) return <div className="skeleton" style={{ height: 220, borderRadius: 16, maxWidth: 980 }} />;

  const conTurno = !!estado.turno;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Caja</h1>
          <p className="page-subtitle">Apertura, egresos y cierre del turno</p>
        </div>

        {vista === 'turno' && conTurno && (
          <div className="page-actions">
            <Button variant="primary" leftIcon={<ShoppingCart size={16} />} onClick={() => onIrVentas?.()}>
              Punto de venta
            </Button>
            <Button variant="outline" leftIcon={<MinusCircle size={16} />} onClick={() => setEgresoAbierto(true)}>
              Registrar egreso
            </Button>
          </div>
        )}
      </div>

      <div className="tabs-nav" role="tablist" aria-label="Caja">
        <button type="button" role="tab" aria-selected={vista === 'turno'} className={`tab-btn ${vista === 'turno' ? 'active' : ''}`} onClick={() => setVista('turno')}>
          Caja de hoy
        </button>
        <button type="button" role="tab" aria-selected={vista === 'cierre'} className={`tab-btn ${vista === 'cierre' ? 'active' : ''}`} onClick={() => setVista('cierre')}>
          Cierre diario
        </button>
        <button type="button" role="tab" aria-selected={vista === 'mes'} className={`tab-btn ${vista === 'mes' ? 'active' : ''}`} onClick={() => setVista('mes')}>
          Cuadre del mes
        </button>
      </div>

      {vista === 'mes' ? (
        <CuadreMensualPanel />
      ) : vista === 'cierre' ? (
        <CierreDiarioPanel />
      ) : estado.turno ? (
        <TurnoAbierto turno={estado.turno} movimientos={movimientos} />
      ) : (
        <CajaSinTurno estado={estado} onReintentar={() => void cargar()} />
      )}

      <EgresoModal
        abierto={egresoAbierto}
        onCerrar={() => setEgresoAbierto(false)}
        onListo={(monto) => {
          setEgresoAbierto(false);
          showToast('success', 'Egreso registrado', formatCOP(monto));
          void cargar();
        }}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Caja de hoy
// ---------------------------------------------------------------------------
const TurnoAbierto: React.FC<{
  turno: ResumenTurno;
  movimientos: MovimientoCaja[];
}> = ({ turno, movimientos }) => {
  const t = turno.totales;

  return (
    <>
      <div className="kpi-grid">
        <KpiCard
          label="Base inicial"
          value={formatCOP(t.base_inicial)}
          icon={<DollarSign size={20} />}
          subtext={`Abierto el ${formatFechaHora(turno.turno.abierto_en)}`}
        />
        <KpiCard
          label="Ventas en efectivo"
          value={formatCOP(t.ventas_efectivo)}
          icon={<TrendingUp size={20} />}
          subtext={`+${formatCOP(t.membresias_efectivo)} en membresías`}
        />
        <KpiCard
          label="Egresos"
          value={formatCOP(t.egresos_efectivo)}
          icon={<MinusCircle size={20} />}
          subtext="Salidas de efectivo del turno"
        />
        <KpiCard
          label="Efectivo esperado"
          value={formatCOP(t.total_esperado_efectivo)}
          icon={<CreditCard size={20} />}
          subtext="Al cierre del turno"
        />
      </div>

      <Card title="Movimientos del turno">
        <Table<MovimientoCaja>
          columns={[
            { header: 'Hora', accessor: (m) => formatHora(m.ocurrido_en), width: '80px' },
            {
              header: 'Tipo',
              render: (m) => (
                <Badge variant={m.tipo === 'egreso' ? 'danger' : 'success'}>
                  {m.tipo === 'venta' ? 'Venta' : m.tipo === 'membresia' ? 'Membresía' : 'Egreso'}
                </Badge>
              ),
              width: '130px',
            },
            { header: 'Concepto', accessor: 'concepto' },
            { header: 'Método', accessor: (m) => m.metodo || '—' },
            {
              header: 'Monto',
              align: 'right',
              render: (m) => (
                <span style={{ fontWeight: 500, color: m.monto < 0 ? 'var(--danger)' : 'var(--text-primary)' }}>
                  {m.monto < 0 ? '−' : '+'}
                  {formatCOP(Math.abs(m.monto))}
                </span>
              ),
            },
            {
              header: 'Envío',
              width: '130px',
              render: (m) => {
                const e = ENVIO[m.envio];
                return <Badge variant={e?.tono ?? 'neutral'}>{e?.texto ?? m.envio}</Badge>;
              },
            },
          ]}
          data={movimientos}
          keyExtractor={(m) => m.id}
          emptyMessage="Aún no hay movimientos en este turno."
        />
      </Card>
    </>
  );
};

// ---------------------------------------------------------------------------
// Mostrador
// ---------------------------------------------------------------------------
export const Mostrador: React.FC<{
  mostrador: EstadoCaja['mostrador'];
  onVendida: (v: VentaRegistrada) => void;
  /** Cliente elegido desde su ficha (Clientes → Vender producto o pase). */
  clienteInicial?: ClienteEvaluado | null;
}> = ({ mostrador, onVendida, clienteInicial }) => {
  const [busqueda, setBusqueda] = useState('');
  const [productos, setProductos] = useState<ProductoVenta[]>([]);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [cliente, setCliente] = useState<ClienteEvaluado | null>(clienteInicial ?? null);
  useEffect(() => {
    if (clienteInicial) setCliente(clienteInicial);
  }, [clienteInicial]);
  const [buscaCliente, setBuscaCliente] = useState('');
  const [sugerencias, setSugerencias] = useState<ClienteEvaluado[]>([]);
  const [pagando, setPagando] = useState(false);
  const [ventaAbierta, setVentaAbierta] = useState(false);
  const envio = useEnvio();

  const cargarProductos = useCallback(async (texto: string) => {
    try {
      setProductos(await cajaService.productos(texto));
    } catch {
      setProductos([]);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void cargarProductos(busqueda), 180);
    return () => window.clearTimeout(t);
  }, [busqueda, cargarProductos]);

  useEffect(() => {
    if (buscaCliente.trim().length < 2) {
      setSugerencias([]);
      return;
    }
    const t = window.setTimeout(() => {
      ingresoService.buscar(buscaCliente).then(setSugerencias).catch(() => setSugerencias([]));
    }, 180);
    return () => window.clearTimeout(t);
  }, [buscaCliente]);

  const agregarProducto = (p: ProductoVenta) =>
    setLineas((ls) => {
      const ya = ls.find((l) => l.producto?.id === p.id);
      if (ya) return ls.map((l) => (l === ya ? { ...l, cantidad: l.cantidad + 1 } : l));
      return [...ls, { clave: crypto.randomUUID(), tipo: 'producto', producto: p, descripcion: p.nombre, cantidad: 1, precioLista: p.precio, precioEscrito: '', precioCobrado: '', motivo: '' }];
    });

  const agregarPase = (tipo: 'pase_dia' | 'pase_clase') =>
    setLineas((ls) => [
      ...ls,
      {
        clave: crypto.randomUUID(),
        tipo,
        descripcion: tipo === 'pase_dia' ? 'Pase de día' : 'Pase de clase',
        cantidad: 1,
        precioLista: tipo === 'pase_dia' ? mostrador.precio_pase_dia : mostrador.precio_pase_clase,
        precioEscrito: '',
        precioCobrado: '',
        motivo: '',
      },
    ]);

  const cambiar = (clave: string, cambios: Partial<Linea>) => setLineas((ls) => ls.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)));

  const total = useMemo(() => lineas.reduce((acc, l) => acc + cobradoDe(l) * l.cantidad, 0), [lineas]);
  const pago = usePago(mostrador.metodos_pago, total, pagando);
  const factura = useFactura(pagando, cliente ? { tipo_documento: cliente.tipo_documento, documento: cliente.documento, nombre: cliente.nombre } : null);
  const necesitaCliente = lineas.some((l) => l.tipo === 'pase_dia');

  const problema = (() => {
    if (lineas.length === 0) return 'Agrega un producto o un pase.';
    for (const l of lineas) {
      if (l.precioLista === null && (entero(l.precioEscrito) ?? 0) <= 0) return `Escribe el precio de ${l.descripcion.toLowerCase()}.`;
      if (l.producto && l.cantidad > l.producto.disponible) return `No hay suficiente ${l.producto.nombre}: quedan ${l.producto.disponible}.`;
      const cobrado = entero(l.precioCobrado);
      if (cobrado !== null && cobrado < precioDe(l) && l.motivo.trim().length < MOTIVO_MINIMO) return `Escribe el motivo del descuento en ${l.descripcion}.`;
    }
    if (necesitaCliente && !cliente) return 'El pase de día necesita un cliente registrado.';
    return null;
  })();

  const cobrar = () => {
    const r = pago.resultado;
    if (!r) return;
    const items: NuevoItem[] = lineas.map((l) => {
      const item: NuevoItem = { tipo: l.tipo, cantidad: l.cantidad };
      if (l.producto) item.producto_id = l.producto.id;
      if (l.precioLista === null) item.precio = entero(l.precioEscrito) ?? 0;
      const cobrado = entero(l.precioCobrado);
      if (cobrado !== null && cobrado !== precioDe(l)) {
        item.precio_cobrado = cobrado;
        item.motivo_descuento = l.motivo.trim();
      }
      return item;
    });
    void envio.enviar(async () => {
      const v = await cajaService.vender({
        deportista_id: cliente?.id,
        items,
        metodo: r.metodo,
        pagos: r.pagos,
        valor_recibido: r.valor_recibido,
        nota: r.nota,
        factura: factura.resultado,
      });
      setLineas([]);
      setCliente(null);
      setBuscaCliente('');
      setPagando(false);
      void cargarProductos(busqueda);
      onVendida(v);
    });
  };

  const unidades = lineas.reduce((n, l) => n + l.cantidad, 0);

  return (
    <div className="pos-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Punto de venta</h1>
          <p className="page-subtitle">Venta de productos y pases. Para cobrar, la caja debe estar abierta</p>
        </div>
      </div>

      <div className="pos-layout">
        {/* ---------- Catálogo ---------- */}
        <section aria-label="Catálogo">
          <div className="pos-catalogo-head">
            <div className="pos-buscar">
              <Search size={16} />
              <input
                className="form-input"
                placeholder="Buscar producto"
                aria-label="Buscar producto"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
              />
            </div>
            <Button variant="secondary" size="sm" leftIcon={<CalendarDays size={14} />} onClick={() => agregarPase('pase_dia')}>
              Pase de día{mostrador.precio_pase_dia !== null ? ` · ${formatCOP(mostrador.precio_pase_dia)}` : ''}
            </Button>
            <Button variant="secondary" size="sm" leftIcon={<Ticket size={14} />} onClick={() => agregarPase('pase_clase')}>
              Pase de clase{mostrador.precio_pase_clase !== null ? ` · ${formatCOP(mostrador.precio_pase_clase)}` : ''}
            </Button>
          </div>

          {productos.length === 0 ? (
            <div className="card empty-state">
              <div className="empty-state-icon">
                <PackageSearch size={22} />
              </div>
              <div className="empty-state-title">
                {busqueda.trim() ? 'No hay productos activos con ese nombre' : 'No hay productos activos'}
              </div>
              {busqueda.trim() ? (
                <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 12 }} onClick={() => setBusqueda('')}>
                  Limpiar búsqueda
                </button>
              ) : (
                <p className="empty-state-text">Los productos se crean en Inventario · Productos.</p>
              )}
            </div>
          ) : (
            <div className="producto-grid">
              {productos.map((p) => {
                const enVenta = lineas.filter((l) => l.producto?.id === p.id).reduce((s, l) => s + l.cantidad, 0);
                const agotado = p.disponible <= 0;
                const sinMasStock = enVenta >= p.disponible;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`producto ${enVenta > 0 ? 'en-venta' : ''}`}
                    disabled={agotado || sinMasStock}
                    onClick={() => agregarProducto(p)}
                    aria-label={`Agregar ${p.nombre}`}
                  >
                    {enVenta > 0 && <span className="producto-cantidad">{enVenta}</span>}
                    <span className="producto-icono">
                      <Package size={22} />
                    </span>
                    <span className="producto-nombre">{p.nombre}</span>
                    <span className="producto-fila">
                      <span className="producto-precio">{formatCOP(p.precio)}</span>
                      <span className={`producto-stock ${agotado ? 'agotado' : ''}`}>
                        {agotado ? 'Agotado' : `${p.disponible} en stock`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* ---------- Venta actual ---------- */}
        <div className={`venta-overlay ${ventaAbierta ? 'abierta' : ''}`} onClick={() => setVentaAbierta(false)} aria-hidden="true" />
        <aside className={`venta ${ventaAbierta ? 'abierta' : ''}`} aria-label="Venta actual">
          <div className="venta-head">
            <ShoppingCart size={18} />
            <h3>Venta actual</h3>
            <Badge variant="neutral">
              {unidades} {unidades === 1 ? 'ítem' : 'ítems'}
            </Badge>
            {lineas.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setLineas([])} disabled={envio.enviando}>
                Vaciar
              </Button>
            )}
            <button
              type="button"
              className="icon-btn ghost venta-cerrar-movil"
              onClick={() => setVentaAbierta(false)}
              aria-label="Cerrar venta"
            >
              <X size={18} />
            </button>
          </div>

          <div className="venta-scroll">
            <div className="venta-items">
              {lineas.length === 0 ? (
                <div className="venta-vacia">
                  <ShoppingCart size={26} />
                  <div>Elige un producto o un pase para empezar.</div>
                </div>
              ) : (
                lineas.map((l) => {
                  const max = l.producto ? l.producto.disponible : 999;
                  return (
                    <div key={l.clave} className="linea">
                      <div className="linea-top">
                        <div className="linea-nombre">
                          {l.descripcion}
                          {l.precioLista !== null && <small>{formatCOP(precioDe(l))} c/u</small>}
                        </div>
                        <div className="cantidad">
                          {l.cantidad <= 1 ? (
                            <button type="button" aria-label="Quitar" onClick={() => setLineas((ls) => ls.filter((x) => x.clave !== l.clave))}>
                              <Trash2 size={14} />
                            </button>
                          ) : (
                            <button type="button" aria-label="Restar uno" onClick={() => cambiar(l.clave, { cantidad: Math.max(1, l.cantidad - 1) })}>
                              <Minus size={14} />
                            </button>
                          )}
                          <span>{l.cantidad}</span>
                          <button
                            type="button"
                            aria-label="Sumar uno"
                            disabled={l.cantidad >= max}
                            onClick={() => cambiar(l.clave, { cantidad: Math.min(max, l.cantidad + 1) })}
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                        <div className="linea-total">{formatCOP(cobradoDe(l) * l.cantidad)}</div>
                      </div>

                      {l.precioLista === null && (
                        <div className="linea-extra uno">
                          <Input label="Precio del pase (COP)" moneda value={l.precioEscrito} onChange={(e) => cambiar(l.clave, { precioEscrito: e.target.value })} />
                        </div>
                      )}

                      {mostrador.puede_descontar && l.tipo === 'producto' && (
                        <div className="linea-extra">
                          <Input
                            label="Precio cobrado"
                            moneda
                            placeholder={l.precioLista !== null ? formatMiles(l.precioLista) : ''}
                            value={l.precioCobrado}
                            onChange={(e) => cambiar(l.clave, { precioCobrado: e.target.value })}
                          />
                          <Input
                            label="Motivo del descuento"
                            value={l.motivo}
                            maxLength={255}
                            disabled={!(entero(l.precioCobrado) !== null && (entero(l.precioCobrado) ?? 0) < precioDe(l))}
                            onChange={(e) => cambiar(l.clave, { motivo: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="venta-pago">
            {(necesitaCliente || cliente) && (
              <div className="gd-cliente-venta">
                {cliente ? (
                  <div className="gd-cliente-elegido">
                    <UserRound size={16} />
                    <span>
                      <strong>{cliente.nombre}</strong> · {formatDocumento(cliente.tipo_documento, cliente.documento)}
                    </span>
                    <button type="button" className="icon-btn ghost" aria-label="Cambiar cliente" onClick={() => setCliente(null)}>
                      <X size={15} />
                    </button>
                  </div>
                ) : (
                  <>
                    <Input id="caja-buscar-cliente" label="Cliente del pase de día" placeholder="Nombre o documento" value={buscaCliente} onChange={(e) => setBuscaCliente(e.target.value)} />
                    {sugerencias.length > 0 && (
                      <ul className="gd-ingreso-sugerencias">
                        {sugerencias.map((c) => (
                          <li key={c.id}>
                            <button type="button" onClick={() => { setCliente(c); setSugerencias([]); }}>
                              <span className="gd-ingreso-sugerencia-nombre">{c.nombre}</span>
                              <span className="gd-ingreso-sugerencia-doc">{formatDocumento(c.tipo_documento, c.documento)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            )}

            {problema && lineas.length > 0 && <p className="form-hint" style={{ margin: 0 }}>{problema}</p>}
            <div className="venta-total">
              <span>Total</span>
              <strong>{formatCOP(total)}</strong>
            </div>
            <Button
              variant="primary"
              size="lg"
              className="venta-cobrar"
              disabled={problema !== null}
              onClick={() => setPagando(true)}
            >
              Cobrar {lineas.length > 0 ? formatCOP(total) : ''}
            </Button>
          </div>
        </aside>
      </div>

      {/* Barra inferior (tablet y móvil) */}
      <button type="button" className="venta-barra" onClick={() => setVentaAbierta(true)}>
        <ShoppingCart size={18} />
        <span>{unidades > 0 ? `Ver venta · ${unidades} ${unidades === 1 ? 'ítem' : 'ítems'}` : 'Venta vacía'}</span>
        <strong>{formatCOP(total)}</strong>
      </button>

      <Modal isOpen={pagando} onClose={() => !envio.enviando && setPagando(false)} title="Pago" maxWidth="560px"
        footer={<>
          <Button variant="outline" onClick={() => setPagando(false)} disabled={envio.enviando}>Volver</Button>
          <Button isLoading={envio.enviando} disabled={!pago.resultado || factura.problema !== null} onClick={cobrar}>Confirmar venta</Button>
        </>}>
        <PanelPago metodos={mostrador.metodos_pago} llaves={mostrador.llaves_pago} total={total} pago={pago} disabled={envio.enviando}
          detalle={`${unidades} artículo(s)${cliente ? ` · ${cliente.nombre}` : ''}`} />
        {mostrador.facturacion_activa && <FacturaCampos factura={factura} disabled={envio.enviando} />}
        {envio.error && <MensajeError>{envio.error}</MensajeError>}
      </Modal>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Egreso y cierre
// ---------------------------------------------------------------------------
const EgresoModal: React.FC<{ abierto: boolean; onCerrar: () => void; onListo: (monto: number) => void }> = ({ abierto, onCerrar, onListo }) => {
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const envio = useEnvio();
  const valor = entero(monto);
  const valido = valor !== null && valor > 0 && motivo.trim().length >= MOTIVO_MINIMO;
  const registrar = () => {
    if (!valido || valor === null) return;
    void envio.enviar(async () => {
      await cajaService.egreso(valor, motivo.trim());
      setMonto('');
      setMotivo('');
      onListo(valor);
    });
  };
  return (
    <Modal
      isOpen={abierto}
      onClose={() => !envio.enviando && onCerrar()}
      title="Registrar egreso"
      footer={
        <>
          <Button variant="outline" onClick={onCerrar} disabled={envio.enviando}>Cancelar</Button>
          <Button variant="danger" onClick={registrar} isLoading={envio.enviando} disabled={!valido}>Registrar egreso</Button>
        </>
      }
    >
      <Input id="caja-egreso-monto" label="Monto (COP)" moneda value={monto} onChange={(e) => setMonto(e.target.value)} />
      <Input id="caja-egreso-motivo" label="Motivo" placeholder="Ej. Compra de botellones de agua" maxLength={255} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      {envio.error && <MensajeError>{envio.error}</MensajeError>}
    </Modal>
  );
};


