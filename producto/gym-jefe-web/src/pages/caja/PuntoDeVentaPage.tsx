import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Minus, Plus, Printer, ShoppingCart, Trash2, Ticket, CalendarDays, Receipt, PackageSearch, Package, Search, UserPlus, X } from 'lucide-react';
import { inventarioService } from '../../api/inventario.service';
import { myGymService } from '../../api/myGym.service';
import { cajaService } from '../../api/caja.service';
import { toApiError, ApiError } from '../../api/client';
import { useCajaTurno } from '../../contexts/CajaTurnoContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useTenantTheme } from '../../contexts/TenantThemeContext';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Input';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { BuscadorDeportista } from '../../components/ui/BuscadorDeportista';
import { Cargando, ErrorCarga, MensajeFijo } from '../../components/estados/Estados';
import { formatCOP, formatFechaHora, formatMiles } from '../../utils/formato';
import { imprimirRecibo } from '../../utils/imprimirRecibo';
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
import { FormularioDeportista } from '../deportistas/FormularioDeportista';
import {
  FilaMedio,
  PagoDividido,
  efectivoDeFilas,
  filasIniciales,
  mediosDeFilas,
  repartoCompleto,
  metodoAlElegirTipo,
  tipoMedioDe,
} from '../../components/ui/PagoDividido';
import type { ProductoResponse } from '../../types/inventario.types';
import type { InfoGymResponse } from '../../types/myGym.types';
import type { PreciosPasesResponse, VentaItemRequest, VentaResponseDto } from '../../types/caja.types';
import type { DeportistaBusquedaItem } from '../../types/comun.types';

/** Línea del carrito. Los productos toman el precio de lista; los pases, el precio que se digita. */
interface LineaCarrito {
  clave: string;
  tipo: 'producto' | 'pase_dia' | 'pase_clase';
  producto?: ProductoResponse;
  descripcion: string;
  cantidad: number;
  /** Precio de lista (producto o pase con precio configurado) o precio digitado (pase), en COP enteros. */
  precio: number;
  /** Pase con precio configurado en Parámetros: no se edita. */
  precioFijo?: boolean;
  /** Contrato 1.2: precio cobrado si hay descuento. Vacío = precio de lista. */
  precioCobrado: string;
  motivoDescuento: string;
}

const PRODUCTOS_POR_PAGINA = 20;

const ETIQUETA_PASE = { pase_dia: 'Pase de día', pase_clase: 'Pase de clase' } as const;

function entero(valor: string): number | null {
  if (valor.trim() === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * Punto de venta (GW-RF-11, GW-RF-38, GW-RF-53).
 * `POST /caja/ventas` con `X-Idempotency-Key`: el reintento conserva la clave; cambiar el carrito la renueva.
 */
export const PuntoDeVentaPage: React.FC = () => {
  // Turno único (contrato 1.1): solo se vende sobre el turno propio; el de otra persona hay que cerrarlo en Caja.
  const {
    turno,
    turnoAbierto: hayTurnoEnGimnasio,
    turnoPropio: turnoAbierto,
    cargando: cargandoTurno,
    error: errorTurno,
    refrescar: refrescarTurno,
  } = useCajaTurno();
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const { tenant } = useTenantTheme();
  const puedeVender = hasPermission('caja', 'crear');
  // Consultas auxiliares solo con permiso: un 403 de permiso saca al usuario de la vista (interceptor).
  const puedeVerInventario = hasPermission('inventario', 'leer');
  const puedeVerConfig = hasPermission('configuracion', 'leer');
  const puedeCrearCliente = hasPermission('deportistas', 'crear');

  // Catálogo
  const [busqueda, setBusqueda] = useState('');
  const [productos, setProductos] = useState<ProductoResponse[]>([]);
  const [cargandoProductos, setCargandoProductos] = useState(true);
  const [errorProductos, setErrorProductos] = useState<unknown>(null);

  // Configuración del gimnasio (métodos de pago y descuentos). Puede fallar por permiso: no bloquea la venta.
  const [info, setInfo] = useState<InfoGymResponse | null>(null);
  // Precio configurado de los pases; null = se escribe al cobrar. Si no carga, se escribe a mano (el backend manda).
  const [preciosPases, setPreciosPases] = useState<PreciosPasesResponse | null>(null);

  // Venta
  const [lineas, setLineas] = useState<LineaCarrito[]>([]);
  const [cliente, setCliente] = useState<DeportistaBusquedaItem | null>(null);
  const [metodo, setMetodo] = useState('efectivo');
  const [tipoMedioManual, setTipoMedioManual] = useState<'efectivo' | 'otro'>('efectivo');
  const [valorRecibido, setValorRecibido] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [errorVenta, setErrorVenta] = useState<ApiError | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [recibo, setRecibo] = useState<VentaResponseDto | null>(null);
  const [reciboCliente, setReciboCliente] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [registrandoVisitante, setRegistrandoVisitante] = useState(false);
  // Factura electrónica (solo si el cliente la pide) y llaves de pago del gimnasio.
  const { estado: estadoFacturacion, llaves } = useDatosCobro();
  const [factura, setFactura] = useState<ValorFactura>(facturaVacia());
  const [transmitiendo, setTransmitiendo] = useState(false);
  // Pago mixto: `null` = un solo medio.
  const [filasMedio, setFilasMedio] = useState<FilaMedio[] | null>(null);
  // Tablet/móvil: la venta es un panel que sube desde abajo.
  const [ventaAbierta, setVentaAbierta] = useState(false);

  const metodosConfigurados = info?.metodos_pago?.length ? info.metodos_pago : null;
  const descuentosPermitidos = info?.permitir_descuentos === true;
  const topeDescuento = info?.tope_descuento_pct;
  const tipoMedio = metodosConfigurados ? tipoMedioDe(metodo) : tipoMedioManual;

  const cargarProductos = useCallback(async (texto: string) => {
    if (!puedeVerInventario) {
      setProductos([]);
      setCargandoProductos(false);
      return;
    }
    setCargandoProductos(true);
    try {
      const res = await inventarioService.listarProductos({
        activo: true,
        buscar: texto.trim() || undefined,
        limit: PRODUCTOS_POR_PAGINA,
        offset: 0,
      });
      setProductos(res.items);
      setErrorProductos(null);
    } catch (e) {
      setErrorProductos(e);
    } finally {
      setCargandoProductos(false);
    }
  }, [puedeVerInventario]);

  useEffect(() => {
    const t = window.setTimeout(() => cargarProductos(busqueda), 300);
    return () => window.clearTimeout(t);
  }, [busqueda, cargarProductos]);

  useEffect(() => {
    if (!puedeVerConfig) return;
    myGymService
      .getInfo()
      .then((i) => {
        setInfo(i);
        if (i.metodos_pago?.length) {
          setMetodo(i.metodos_pago.find((m) => m.toLowerCase() === 'efectivo') ?? i.metodos_pago[0]);
        }
      })
      .catch(() => setInfo(null));
  }, [puedeVerConfig]);

  useEffect(() => {
    cajaService
      .getPreciosPases()
      .then(setPreciosPases)
      .catch(() => setPreciosPases(null));
  }, []);

  // Cualquier cambio en lo que se cobra invalida la clave anterior (es otra operación).
  useEffect(() => {
    setIdempotencyKey(null);
  }, [lineas, cliente, metodo, tipoMedioManual, valorRecibido, filasMedio]);

  const precioFinal = (l: LineaCarrito): number => {
    const cobrado = descuentosPermitidos && l.tipo === 'producto' ? entero(l.precioCobrado) : null;
    return cobrado ?? l.precio;
  };

  const total = lineas.reduce((acc, l) => acc + precioFinal(l) * l.cantidad, 0);

  const recibido = entero(valorRecibido);
  // Lo que debe entregarse en efectivo: el total, o solo la parte en efectivo de un pago mixto.
  const aCobrarEnEfectivo = filasMedio ? efectivoDeFilas(filasMedio) : tipoMedio === 'efectivo' ? total : 0;
  const cambio = aCobrarEnEfectivo > 0 && recibido !== null ? recibido - aCobrarEnEfectivo : null;

  // ---- Validaciones de la UI (el backend vuelve a validar todo) ----
  const erroresLinea = (l: LineaCarrito): string | null => {
    if (l.cantidad < 1) return 'La cantidad debe ser al menos 1.';
    if (l.tipo === 'producto' && l.producto && l.cantidad > l.producto.stock)
      return `Solo hay ${l.producto.stock} en stock.`;
    if (l.tipo !== 'producto' && !l.precioFijo && (!Number.isFinite(l.precio) || l.precio <= 0))
      return 'Escribe el precio del pase.';
    if (descuentosPermitidos && l.tipo === 'producto' && l.precioCobrado.trim() !== '') {
      const c = entero(l.precioCobrado);
      if (c === null || c < 0) return 'El precio cobrado no es válido.';
      if (c > l.precio) return 'El precio cobrado no puede superar el precio de lista.';
      if (c < l.precio) {
        if (topeDescuento !== undefined && ((l.precio - c) / l.precio) * 100 > topeDescuento)
          return `El descuento supera el tope del gimnasio (${topeDescuento} %).`;
        if (!l.motivoDescuento.trim()) return 'El descuento exige un motivo.';
      }
    }
    return null;
  };

  const hayErroresLineas = lineas.some((l) => erroresLinea(l) !== null);
  const errorRecibido =
    aCobrarEnEfectivo > 0 && recibido !== null && recibido < aCobrarEnEfectivo
      ? filasMedio
        ? 'El efectivo recibido es menor a la parte en efectivo.'
        : 'El valor recibido es menor al total. No se aceptan abonos.'
      : null;
  const metodoVacio = !filasMedio && !metodo.trim();
  const repartoIncompleto = !!filasMedio && !repartoCompleto(filasMedio, total);
  const puedeAbrirCobro = puedeVender && turnoAbierto && lineas.length > 0 && !hayErroresLineas;
  // GW-RF-17 CA3: el pase de día deja al visitante con registro mínimo.
  const paseDiaSinCliente = lineas.some((l) => l.tipo === 'pase_dia') && !cliente;
  const errorFactura = factura.pedir ? errorClienteFactura(factura.cliente) : null;
  const puedeCobrar =
    puedeAbrirCobro && !errorRecibido && !metodoVacio && !repartoIncompleto && !paseDiaSinCliente && !errorFactura && !enviando;
  const tiposFactura = Array.from(new Set(lineas.map((l) => (l.tipo === 'producto' ? 'producto' : 'pase')))) as ('producto' | 'pase')[];

  // El comprador de la factura sale del cliente elegido (se puede cambiar).
  useEffect(() => {
    setFactura((f) => ({ ...facturaVacia(cliente), pedir: f.pedir }));
  }, [cliente]);

  // ---- Carrito ----
  const agregarProducto = (p: ProductoResponse) => {
    setRecibo(null);
    setLineas((prev) => {
      const existente = prev.find((l) => l.tipo === 'producto' && l.producto?.id === p.id);
      if (existente) {
        return prev.map((l) => (l === existente ? { ...l, cantidad: Math.min(l.cantidad + 1, p.stock) } : l));
      }
      return [
        ...prev,
        {
          clave: `p-${p.id}`,
          tipo: 'producto',
          producto: p,
          descripcion: p.nombre,
          cantidad: 1,
          precio: Math.round(Number(p.precio)),
          precioCobrado: '',
          motivoDescuento: '',
        },
      ];
    });
  };

  const agregarPase = (tipo: 'pase_dia' | 'pase_clase') => {
    setRecibo(null);
    const configurado = preciosPases?.[tipo] ?? null;
    setLineas((prev) => [
      ...prev,
      {
        clave: `${tipo}-${crypto.randomUUID()}`,
        tipo,
        descripcion: ETIQUETA_PASE[tipo],
        cantidad: 1,
        precio: configurado ?? 0,
        precioFijo: configurado !== null,
        precioCobrado: '',
        motivoDescuento: '',
      },
    ]);
  };

  const actualizarLinea = (clave: string, cambios: Partial<LineaCarrito>) =>
    setLineas((prev) => prev.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)));

  const quitarLinea = (clave: string) => setLineas((prev) => prev.filter((l) => l.clave !== clave));

  const limpiarVenta = () => {
    setLineas([]);
    setCliente(null);
    setValorRecibido('');
    setFilasMedio(null);
    setErrorVenta(null);
    setIdempotencyKey(null);
  };

  // ---- Cobro ----
  const abrirConfirmacion = () => {
    if (!puedeAbrirCobro) return;
    setRecibo(null);
    setErrorVenta(null);
    setVentaAbierta(false);
    setConfirmando(true);
  };

  const cerrarConfirmacion = () => {
    if (enviando) return;
    setConfirmando(false);
    setRecibo(null);
  };

  const imprimir = () => {
    if (!recibo) return;
    if (!imprimirRecibo(recibo, tenant.nombre, reciboCliente, llaves)) {
      showToast('warning', 'No se pudo abrir la impresión', 'Permite las ventanas emergentes de este sitio e inténtalo de nuevo.');
    }
  };

  const cobrar = async () => {
    if (!puedeCobrar) return;
    const clave = idempotencyKey ?? crypto.randomUUID();
    setIdempotencyKey(clave);
    setEnviando(true);
    setErrorVenta(null);

    const items: VentaItemRequest[] = lineas.map((l) => {
      const item: VentaItemRequest = {
        tipo: l.tipo,
        descripcion: l.descripcion.trim(),
        cantidad: l.cantidad,
      };
      if (l.tipo === 'producto') {
        item.producto_id = l.producto?.id;
        const cobrado = descuentosPermitidos ? entero(l.precioCobrado) : null;
        if (cobrado !== null && cobrado < l.precio) {
          item.precio_cobrado = cobrado;
          item.motivo_descuento = l.motivoDescuento.trim();
        }
      } else if (!l.precioFijo) {
        item.precio_unitario = l.precio;
      }
      return item;
    });

    try {
      const venta = await cajaService.registrarVenta(
        {
          deportista_id: cliente?.id,
          metodo: filasMedio ? 'mixto' : metodo.trim(),
          tipo_medio: filasMedio ? 'mixto' : tipoMedio,
          pagos: filasMedio ? mediosDeFilas(filasMedio) : undefined,
          valor_recibido: aCobrarEnEfectivo > 0 && recibido !== null ? recibido : undefined,
          items,
          factura: solicitudDe(factura),
        },
        clave
      );
      setRecibo(venta);
      setFactura(facturaVacia());
      if (venta.factura && venta.factura.estado === 'pendiente') {
        // La factura ya quedó con la venta; se envía a la DIAN ahora y, si Factus no responde, el servidor reintenta.
        setTransmitiendo(true);
        facturacionService
          .transmitir(venta.factura.id)
          .then((f) => setRecibo((r) => (r && r.id === venta.id ? { ...r, factura: f } : r)))
          .catch(() => undefined)
          .finally(() => setTransmitiendo(false));
      }
      setReciboCliente(cliente?.nombre ?? null);
      setLineas([]);
      setCliente(null);
      setValorRecibido('');
      setFilasMedio(null);
      setIdempotencyKey(null);
      refrescarTurno();
      cargarProductos(busqueda);
    } catch (e) {
      // La clave se conserva: si el usuario reintenta sin cambiar nada, no se cobra dos veces.
      const err = toApiError(e);
      setErrorVenta(err);
      if (err.status === 409) refrescarTurno();
    } finally {
      setEnviando(false);
    }
  };

  // ---- Render ----
  const unidades = lineas.reduce((acc, l) => acc + l.cantidad, 0);
  const cantidadEnVenta = (id: string) =>
    lineas.find((l) => l.tipo === 'producto' && l.producto?.id === id)?.cantidad ?? 0;
  /** Con pocos métodos configurados se muestran como botones; con muchos, como lista. */
  const metodosComoBotones = !!metodosConfigurados && metodosConfigurados.length <= 4;

  if (cargandoTurno) return <Cargando />;

  return (
    <div className="pos-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Punto de venta</h1>
          <p className="page-subtitle">
            {turno && turnoAbierto
              ? `Caja abierta desde ${formatFechaHora(turno.abierto_en)}`
              : 'Venta de productos y pases. Para cobrar, la caja debe estar abierta'}
          </p>
        </div>
      </div>

      {errorTurno && <ErrorCarga error={errorTurno} onReintentar={refrescarTurno} />}

      {!errorTurno && hayTurnoEnGimnasio && !turnoAbierto && turno && (
        <MensajeFijo
          tono="advertencia"
          titulo={`La caja está abierta por ${turno.abierto_por_nombre ?? turno.staff_nombre ?? 'otra persona'}`}
          accion={
            <Link to="/caja" className="btn btn-primary btn-sm">
              Ir a caja
            </Link>
          }
          style={{ marginBottom: 20 }}
        >
          Solo puede haber una caja abierta en el gimnasio. Para vender con tu usuario, ciérrala desde Caja y abre la
          tuya.
        </MensajeFijo>
      )}

      {!errorTurno && !hayTurnoEnGimnasio && (
        <MensajeFijo
          tono="advertencia"
          titulo="La caja está cerrada"
          accion={
            <Link to="/caja" className="btn btn-primary btn-sm">
              Ir a caja
            </Link>
          }
          style={{ marginBottom: 20 }}
        >
          Para vender hay que abrir la caja primero.
        </MensajeFijo>
      )}

      {!puedeVender && (
        <MensajeFijo tono="info" style={{ marginBottom: 20 }}>
          Puedes consultar el catálogo, pero no tienes permiso para registrar ventas.
        </MensajeFijo>
      )}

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
            <Button variant="secondary" size="sm" leftIcon={<CalendarDays size={14} />} onClick={() => agregarPase('pase_dia')} disabled={!turnoAbierto}>
              Pase de día{preciosPases?.pase_dia != null ? ` · ${formatCOP(preciosPases.pase_dia)}` : ''}
            </Button>
            <Button variant="secondary" size="sm" leftIcon={<Ticket size={14} />} onClick={() => agregarPase('pase_clase')} disabled={!turnoAbierto}>
              Pase de clase{preciosPases?.pase_clase != null ? ` · ${formatCOP(preciosPases.pase_clase)}` : ''}
            </Button>
          </div>

          {!puedeVerInventario ? (
            <MensajeFijo tono="info">No tienes permiso para ver el inventario. Puedes vender pases de día y de clase.</MensajeFijo>
          ) : cargandoProductos ? (
            <Cargando filas={4} alto={120} />
          ) : errorProductos ? (
            <ErrorCarga error={errorProductos} onReintentar={() => cargarProductos(busqueda)} />
          ) : productos.length === 0 ? (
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
                const agotado = p.stock <= 0;
                const enVenta = cantidadEnVenta(p.id);
                const sinMasStock = enVenta >= p.stock;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`producto ${enVenta > 0 ? 'en-venta' : ''}`}
                    disabled={agotado || !turnoAbierto || sinMasStock}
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
                        {agotado ? 'Agotado' : `${p.stock} en stock`}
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
              <Button variant="ghost" size="sm" onClick={limpiarVenta} disabled={enviando}>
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
                  <div>Toca un producto o agrega un pase.</div>
                </div>
              ) : (
                lineas.map((l) => {
                  const err = erroresLinea(l);
                  const max = l.tipo === 'producto' ? l.producto?.stock ?? 1 : 999;
                  return (
                    <div key={l.clave} className="linea">
                      <div className="linea-top">
                        <div className="linea-nombre">
                          {l.descripcion}
                          {(l.tipo === 'producto' || l.precioFijo) && <small>{formatCOP(l.precio)} c/u</small>}
                        </div>
                        <div className="cantidad">
                          {l.cantidad <= 1 ? (
                            <button type="button" aria-label="Quitar" onClick={() => quitarLinea(l.clave)}>
                              <Trash2 size={14} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label="Restar uno"
                              onClick={() => actualizarLinea(l.clave, { cantidad: Math.max(1, l.cantidad - 1) })}
                            >
                              <Minus size={14} />
                            </button>
                          )}
                          <span>{l.cantidad}</span>
                          <button
                            type="button"
                            aria-label="Sumar uno"
                            onClick={() => actualizarLinea(l.clave, { cantidad: Math.min(max, l.cantidad + 1) })}
                            disabled={l.cantidad >= max}
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                        <div className="linea-total">{formatCOP(precioFinal(l) * l.cantidad)}</div>
                      </div>

                      {l.tipo !== 'producto' && !l.precioFijo && (
                        <div className="linea-extra uno">
                          <Input
                            label="Precio del pase (COP)"
                            moneda
                            value={l.precio ? String(l.precio) : ''}
                            onChange={(e) => actualizarLinea(l.clave, { precio: entero(e.target.value) ?? 0 })}
                          />
                        </div>
                      )}

                      {descuentosPermitidos && l.tipo === 'producto' && (
                        <div className="linea-extra">
                          <Input
                            label="Precio cobrado"
                            moneda
                            placeholder={formatMiles(l.precio)}
                            value={l.precioCobrado}
                            onChange={(e) => actualizarLinea(l.clave, { precioCobrado: e.target.value })}
                          />
                          <Input
                            label="Motivo del descuento"
                            value={l.motivoDescuento}
                            maxLength={255}
                            disabled={!(entero(l.precioCobrado) !== null && (entero(l.precioCobrado) ?? 0) < l.precio)}
                            onChange={(e) => actualizarLinea(l.clave, { motivoDescuento: e.target.value })}
                          />
                        </div>
                      )}

                      {err && <span className="form-error-msg">{err}</span>}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="venta-pago">
              <div className="venta-total">
                <span>Total</span>
                <strong>{formatCOP(total)}</strong>
              </div>

              <Button
                variant="primary"
                size="lg"
                className="venta-cobrar"
                leftIcon={<Receipt size={17} />}
                onClick={abrirConfirmacion}
                disabled={!puedeAbrirCobro}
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

      <Modal
        // El formulario es un panel lateral y queda debajo de los modales: mientras está abierto, el modal se oculta.
        isOpen={confirmando && !registrandoVisitante}
        onClose={cerrarConfirmacion}
        title={recibo ? 'Venta registrada' : 'Confirmar venta'}
        footer={
          recibo ? (
            <>
              <Button variant="secondary" leftIcon={<Printer size={16} />} onClick={imprimir}>
                Imprimir recibo
              </Button>
              <Button variant="primary" onClick={cerrarConfirmacion}>
                Nueva venta
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={cerrarConfirmacion} disabled={enviando}>
                Volver
              </Button>
              <Button variant="primary" onClick={cobrar} isLoading={enviando} disabled={!puedeCobrar}>
                Confirmar {formatCOP(total)}
              </Button>
            </>
          )
        }
      >
        {recibo ? (
          <div className="venta-recibo">
            <div className="venta-total" style={{ padding: 0, border: 0 }}>
              <span>Total</span>
              <strong>{formatCOP(recibo.total)}</strong>
            </div>
            <p style={{ margin: '4px 0 12px', fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
              {formatFechaHora(recibo.created_at)} ·{' '}
              {recibo.medios?.length
                ? recibo.medios.map((m) => `${m.metodo} ${formatCOP(m.monto)}`).join(' + ')
                : recibo.metodo}
              {reciboCliente ? ` · ${reciboCliente}` : ''}
            </p>
            {recibo.cambio_devuelto !== null && recibo.cambio_devuelto !== undefined && Number(recibo.cambio_devuelto) > 0 && (
              <div className="venta-linea" style={{ marginBottom: 12 }}>
                <span>Cambio a devolver</span>
                <strong>{formatCOP(recibo.cambio_devuelto)}</strong>
              </div>
            )}
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-sm)' }}>
              {recibo.items.map((it) => (
                <li key={it.id}>
                  {it.cantidad} × {it.descripcion} · {formatCOP(it.subtotal)}
                </li>
              ))}
            </ul>
            <FacturaEnRecibo factura={recibo.factura} transmitiendo={transmitiendo} />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--fs-sm)' }}>
              {lineas.map((l) => (
                <li key={l.clave}>
                  {l.cantidad} × {l.descripcion} · {formatCOP(precioFinal(l) * l.cantidad)}
                </li>
              ))}
            </ul>

              <BuscadorDeportista
                label={lineas.some((l) => l.tipo === 'pase_dia') ? 'Cliente' : 'Cliente (opcional)'}
                seleccionado={cliente}
                onSeleccionar={setCliente}
                disabled={enviando}
              />
              {paseDiaSinCliente && (
                <MensajeFijo
                  tono="advertencia"
                  accion={
                    puedeCrearCliente ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        leftIcon={<UserPlus size={14} />}
                        onClick={() => setRegistrandoVisitante(true)}
                      >
                        Registrar visitante
                      </Button>
                    ) : undefined
                  }
                >
                  El pase de día necesita un cliente registrado: búscalo o regístralo con nombre, documento y consentimiento.
                </MensajeFijo>
              )}

              <Button
                variant="ghost"
                size="sm"
                style={{ alignSelf: 'flex-start' }}
                disabled={enviando}
                onClick={() => setFilasMedio(filasMedio ? null : filasIniciales(metodosConfigurados))}
              >
                {filasMedio ? 'Pagar con un solo medio' : 'Dividir el pago entre varios medios'}
              </Button>

              {filasMedio ? (
                <PagoDividido
                  metodos={metodosConfigurados}
                  total={total}
                  filas={filasMedio}
                  onChange={setFilasMedio}
                  disabled={enviando}
                />
              ) : metodosConfigurados ? (
                metodosComoBotones ? (
                  <div className="form-group" role="radiogroup" aria-label="Método de pago">
                    <span className="form-label">Método de pago</span>
                    <div className="segmented">
                      {metodosConfigurados.map((m) => (
                        <button
                          key={m}
                          type="button"
                          role="radio"
                          aria-checked={metodo === m}
                          className={metodo === m ? 'active' : ''}
                          onClick={() => setMetodo(m)}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <Select
                    label="Método de pago"
                    value={metodo}
                    onChange={(e) => setMetodo(e.target.value)}
                    options={metodosConfigurados.map((m) => ({ value: m, label: m }))}
                  />
                )
              ) : (
                <>
                  <Input
                    label="Método de pago"
                    value={metodo}
                    maxLength={50}
                    placeholder="Ej. Nequi, tarjeta"
                    onChange={(e) => {
                      setMetodo(e.target.value);
                      if (e.target.value.trim()) setTipoMedioManual(tipoMedioDe(e.target.value));
                    }}
                    error={metodoVacio ? 'Escribe el método de pago.' : undefined}
                  />
                  <div className="form-group" role="radiogroup" aria-label="Tipo de medio">
                    <span className="form-label">Tipo de medio</span>
                    <div className="segmented">
                      {(
                        [
                          ['efectivo', 'Efectivo'],
                          ['otro', 'Otro medio'],
                        ] as const
                      ).map(([valor, texto]) => (
                        <button
                          key={valor}
                          type="button"
                          role="radio"
                          aria-checked={tipoMedioManual === valor}
                          className={tipoMedioManual === valor ? 'active' : ''}
                          onClick={() => {
                            setTipoMedioManual(valor);
                            setMetodo((actual) => metodoAlElegirTipo(actual, valor));
                          }}
                        >
                          {texto}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {aCobrarEnEfectivo > 0 && (
                <>
                  <Input
                    label={filasMedio ? 'Efectivo recibido (opcional)' : 'Valor recibido (opcional)'}
                    moneda
                    value={valorRecibido}
                    onChange={(e) => setValorRecibido(e.target.value)}
                    error={errorRecibido ?? undefined}
                  />
                  {cambio !== null && cambio >= 0 && (
                    <div className="venta-linea">
                      <span>Cambio</span>
                      <span>{formatCOP(cambio)}</span>
                    </div>
                  )}
                </>
              )}

              <LlavesDelMedio llaves={llaves} metodos={filasMedio ? filasMedio.map((f) => f.metodo) : [metodo]} />

              <SolicitudFacturaForm
                estado={estadoFacturacion}
                tipos={tiposFactura}
                valor={factura}
                onChange={setFactura}
                disabled={enviando}
              />

            <div className="venta-total" style={{ padding: 0, border: 0 }}>
              <span>Total</span>
              <strong>{formatCOP(total)}</strong>
            </div>

              {errorVenta && (
                <MensajeFijo tono="error" titulo="No se registró la venta">
                  {errorVenta.message}
                  {Object.keys(errorVenta.campos).length > 0 && (
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                      {Object.entries(errorVenta.campos).map(([campo, msg]) => (
                        <li key={campo}>
                          {campo}: {msg}
                        </li>
                      ))}
                    </ul>
                  )}
                  {idempotencyKey && errorVenta.tipo === 'red' && (
                    <div style={{ marginTop: 4 }}>Puedes reintentar: si la venta sí quedó registrada, no se cobrará dos veces.</div>
                  )}
                </MensajeFijo>
              )}

          </div>
        )}
      </Modal>

      <FormularioDeportista
        isOpen={registrandoVisitante}
        sinPlan
        onCerrar={() => setRegistrandoVisitante(false)}
        onGuardado={(d) => {
          setRegistrandoVisitante(false);
          setCliente({ id: d.id, documento: d.documento, nombre: d.nombre, activo: true, tipo_documento: d.tipo_documento });
          showToast('success', 'Visitante registrado', d.nombre);
        }}
      />
    </div>
  );
};
