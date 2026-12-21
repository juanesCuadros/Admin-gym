import React, { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, Eye, Fingerprint, LogIn, ShoppingCart, UserPlus, UserRound } from 'lucide-react';
import { Avatar } from '@web/components/ui/Avatar';
import { Badge } from '@web/components/ui/Badge';
import { Button } from '@web/components/ui/Button';
import { Card } from '@web/components/ui/Card';
import { Drawer } from '@web/components/ui/Drawer';
import { EstadoDeportistaBadge } from '@web/components/ui/EstadoDeportistaBadge';
import { SearchInput } from '@web/components/ui/Input';
import { Table } from '@web/components/ui/Table';
import { useToast } from '@web/contexts/ToastContext';
import { formatCOP, formatDocumento, formatFecha, formatHora } from '@web/utils/formato';
import { ingresoService } from '../api/ingreso.service';
import { NOMBRE_DEDO } from '../api/huella.service';
import { aErrorGymDesk } from '../api/tauri';
import { MensajeError } from '../components/Piezas';
import type { EstadoEstacion } from '../types/estacion.types';
import type { ClienteEvaluado, EstadoCliente, FichaCliente } from '../types/ingreso.types';
import { RegistrarHuellaModal, useHuella } from './Huella';
import { MedicionesCliente } from './Mediciones';
import { NuevoClienteModal } from './NuevoClienteModal';

const fecha = (dia: string) => formatFecha(`${dia}T12:00:00-05:00`);
const diaBogota = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const esHoy = (instante: string) => diaBogota(new Date(instante)) === diaBogota(new Date());

const FILTROS: { id: string; etiqueta: string; estados?: EstadoCliente[] }[] = [
  { id: '', etiqueta: 'Todos' },
  { id: 'activo', etiqueta: 'Activos', estados: ['activo'] },
  { id: 'por_cobrar', etiqueta: 'Por cobrar', estados: ['vencido', 'en_gracia', 'por_vencer', 'sin_membresia'] },
  { id: 'vencido', etiqueta: 'Vencidos', estados: ['vencido'] },
  { id: 'congelado', etiqueta: 'Congelados', estados: ['congelado'] },
];

function vigencia(c: ClienteEvaluado): string {
  if (!c.fecha_vencimiento) return 'Sin membresía';
  const f = fecha(c.fecha_vencimiento);
  if (c.estado === 'vencido' || c.estado === 'en_gracia') return `Venció el ${f} (hace ${c.dias_restantes_o_vencido} d)`;
  if (c.estado === 'activo' || c.estado === 'por_vencer') return `Vence el ${f} (${c.dias_restantes_o_vencido} d)`;
  return `Vence el ${f}`;
}

/**
 * Clientes: la lista completa con búsqueda y filtros, y la ficha de cada uno a la derecha, con las acciones
 * de recepción (ingreso, renovar o vender plan, venta, huella). Funciona sin red; registrar uno nuevo la exige.
 */
export const ClientesPage: React.FC<{
  estacion: EstadoEstacion;
  onCobrar: (deportistaId: string) => void;
  onVender: (deportistaId: string) => void;
  atajoNuevo: number;
  /** El pedido de "nuevo cliente" se consume una vez: volver a Clientes no lo reabre. */
  onAtajoUsado: () => void;
}> = ({ estacion, onCobrar, onVender, atajoNuevo, onAtajoUsado }) => {
  const { showToast } = useToast();
  const [texto, setTexto] = useState('');
  const [filtro, setFiltro] = useState('');
  const [pagina, setPagina] = useState<{ items: ClienteEvaluado[]; total: number; por_estado: [string, number][] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limite, setLimite] = useState(50);
  const [elegido, setElegido] = useState<string | null>(null);
  const [ficha, setFicha] = useState<FichaCliente | null>(null);
  const [nuevo, setNuevo] = useState(false);
  const [huella] = useHuella();
  const [clienteHuella, setClienteHuella] = useState<{ id: string; nombre: string } | null>(null);

  const cargar = useCallback(async () => {
    try {
      setPagina(await ingresoService.listar(texto, filtro, limite));
      setError(null);
    } catch (e) {
      setError(aErrorGymDesk(e).mensaje);
    }
  }, [texto, filtro, limite]);

  useEffect(() => {
    const t = window.setTimeout(() => void cargar(), 150);
    return () => window.clearTimeout(t);
  }, [cargar, estacion.cola.por_enviar]);

  useEffect(() => {
    if (atajoNuevo > 0) {
      setNuevo(true);
      onAtajoUsado();
    }
  }, [atajoNuevo, onAtajoUsado]);

  const abrirFicha = useCallback(async (id: string) => {
    setElegido(id);
    try {
      setFicha(await ingresoService.ficha(id));
    } catch (e) {
      setFicha(null);
      showToast('error', 'No se pudo abrir la ficha', aErrorGymDesk(e).mensaje);
    }
  }, [showToast]);

  const registrarIngreso = async (id: string) => {
    try {
      const r = await ingresoService.porCliente(id);
      showToast(r.resultado === 'negado' ? 'error' : r.resultado === 'alerta_mora' ? 'warning' : 'success', r.resultado === 'negado' ? 'No puede entrar' : 'Ingreso registrado', r.mensaje);
      void abrirFicha(id);
      void cargar();
    } catch (e) {
      showToast('error', 'No se registró', aErrorGymDesk(e).mensaje);
    }
  };

  const c = ficha?.cliente;
  const cobrable = c && ['vencido', 'en_gracia', 'por_vencer', 'sin_membresia', 'cancelado', 'activo'].includes(c.estado);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Deportistas</h1>
          <p className="page-subtitle">Registro, ficha y mediciones</p>
        </div>
        <Button variant="primary" leftIcon={<UserPlus size={16} />} onClick={() => setNuevo(true)}>
          Registrar deportista
        </Button>
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
        <div style={{ flex: '1 1 280px', maxWidth: 420 }}>
          <SearchInput
            placeholder="Buscar por nombre o número de documento"
            value={texto}
            onChange={(e) => { setTexto(e.target.value); setLimite(50); }}
            aria-label="Buscar deportista"
            autoFocus
          />
        </div>
        <div className="segmented" role="radiogroup" aria-label="Filtrar por estado">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={filtro === f.id}
              className={filtro === f.id ? 'active' : ''}
              onClick={() => { setFiltro(f.id); setLimite(50); }}
            >
              {f.etiqueta}
            </button>
          ))}
        </div>
        {pagina && (
          <span className="texto-vacio">
            {pagina.total} {pagina.total === 1 ? 'deportista' : 'deportistas'}
          </span>
        )}
      </div>

      {error && <MensajeError>{error}</MensajeError>}

      {!pagina ? (
        <div className="skeleton" style={{ height: 280, borderRadius: 'var(--radius-lg)' }} />
      ) : pagina.items.length === 0 ? (
        <div className="card empty-state">
          <div className="empty-state-icon">
            <UserRound size={22} />
          </div>
          <div className="empty-state-title">{texto ? 'Sin resultados' : 'Aún no hay deportistas'}</div>
          <p className="empty-state-text">
            {texto
              ? `Ningún deportista coincide con “${texto}”.`
              : 'Registra a tus clientes con su documento y la autorización de tratamiento de datos.'}
          </p>
          {texto ? (
            <Button variant="outline" style={{ marginTop: 16 }} onClick={() => { setTexto(''); setLimite(50); }}>
              Limpiar búsqueda
            </Button>
          ) : (
            <Button variant="primary" leftIcon={<UserPlus size={16} />} style={{ marginTop: 16 }} onClick={() => setNuevo(true)}>
              Registrar deportista
            </Button>
          )}
        </div>
      ) : (
        <>
          <Card>
            <Table<ClienteEvaluado>
              columns={[
                {
                  header: 'Nombre',
                  render: (x) => <span style={{ fontWeight: 500 }}>{x.nombre}</span>,
                },
                {
                  header: 'Documento',
                  accessor: (x) => formatDocumento(x.tipo_documento, x.documento),
                  width: '170px',
                },
                { header: 'Plan', accessor: (x) => x.plan_nombre || 'Sin plan' },
                { header: 'Vigencia', accessor: (x) => vigencia(x) },
                {
                  header: 'Estado',
                  render: (x) => <EstadoDeportistaBadge estado={x.estado} />,
                  width: '170px',
                },
                {
                  header: '',
                  align: 'right',
                  width: '120px',
                  render: (x) => (
                    <div className="acciones-fila" style={{ display: 'flex', justifyContent: 'flex-end' }} onClick={(e) => e.stopPropagation()}>
                      <Button variant="outline" size="sm" leftIcon={<Eye size={13} />} onClick={() => void abrirFicha(x.id)}>
                        Ficha
                      </Button>
                    </div>
                  ),
                },
              ]}
              data={pagina.items}
              keyExtractor={(x) => x.id}
              onRowClick={(x) => void abrirFicha(x.id)}
              emptyMessage="No hay deportistas en este filtro."
            />
          </Card>
          {pagina.total > pagina.items.length && (
            <div style={{ textAlign: 'center', marginTop: 16 }}>
              <Button variant="outline" size="sm" onClick={() => setLimite((l) => l + 50)}>
                Ver más ({pagina.items.length} de {pagina.total})
              </Button>
            </div>
          )}
        </>
      )}

      <Drawer
        isOpen={elegido !== null}
        onClose={() => { setElegido(null); setFicha(null); }}
        title="Ficha del deportista"
        size="lg"
        footer={c && (
          <div className="gd-ficha-acciones">
            <Button variant="primary" leftIcon={<LogIn size={16} />} onClick={() => void registrarIngreso(c.id)}>Registrar ingreso</Button>
            {cobrable && (
              <Button variant="outline" leftIcon={<CalendarPlus size={16} />} onClick={() => onCobrar(c.id)}>
                {c.estado === 'sin_membresia' || c.estado === 'cancelado' ? 'Vender plan' : 'Renovar'}
              </Button>
            )}
            <Button variant="outline" leftIcon={<ShoppingCart size={16} />} onClick={() => onVender(c.id)}>Vender producto o pase</Button>
            {huella && huella.lector !== 'ninguno' && huella.puede_registrar && (
              <Button variant="outline" leftIcon={<Fingerprint size={16} />} onClick={() => setClienteHuella({ id: c.id, nombre: c.nombre })}>Huella</Button>
            )}
          </div>
        )}
      >
        {!ficha || !c ? (
          <div className="skeleton" style={{ height: 300 }} />
        ) : (
          <>
            <div className="ficha-perfil">
              <Avatar name={c.nombre} src={c.foto} />
              <div className="ficha-perfil-text">
                <div className="ficha-nombre">{c.nombre}</div>
                <div className="ficha-doc">{formatDocumento(c.tipo_documento, c.documento)}</div>
                <EstadoDeportistaBadge estado={c.estado} />
              </div>
            </div>

            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Membresía</div>
              </div>
              {c.plan_nombre ? (
                <div className="membresia-card">
                  <div style={{ minWidth: 0 }}>
                    <div className="membresia-plan">{c.plan_nombre}</div>
                    <div className="membresia-meta">
                      {vigencia(c)}{ficha.membresia_desde ? ` · desde el ${fecha(ficha.membresia_desde)}` : ''}
                    </div>
                  </div>
                  <EstadoDeportistaBadge estado={c.estado} />
                </div>
              ) : (
                <p className="texto-vacio">No tiene una membresía vigente.</p>
              )}
            </section>

            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Acceso de hoy</div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Badge variant={c.abre ? 'success' : 'danger'}>{c.abre ? 'Puede entrar hoy' : 'No puede entrar hoy'}</Badge>
                <span className="texto-vacio">{c.mensaje}</span>
              </div>
              {ficha.huellas.length > 0 && (
                <div className="gd-ficha-huella">
                  <Fingerprint size={14} /> Huella registrada ({ficha.huellas.map((d) => NOMBRE_DEDO[d] ?? d).join(', ').toLowerCase()})
                </div>
              )}
            </section>

            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Salud y emergencia</div>
              </div>
              {ficha.salud && Object.values(ficha.salud).some(Boolean) ? (
                <div className="dato-lista">
                  {ficha.salud.contacto_emergencia_nombre && (
                    <div className="dato-fila">
                      <span>Contacto de emergencia</span>
                      <span>
                        {ficha.salud.contacto_emergencia_nombre}
                        {ficha.salud.contacto_emergencia_telefono ? ` · ${ficha.salud.contacto_emergencia_telefono}` : ''}
                      </span>
                    </div>
                  )}
                  {ficha.salud.grupo_sanguineo && (
                    <div className="dato-fila">
                      <span>Grupo sanguíneo</span>
                      <span>{ficha.salud.grupo_sanguineo}</span>
                    </div>
                  )}
                  {ficha.salud.condiciones && (
                    <div className="dato-fila">
                      <span>Condiciones médicas</span>
                      <span style={{ color: 'var(--danger)' }}>{ficha.salud.condiciones}</span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="texto-vacio">Sin datos registrados. Se agregan desde la web.</p>
              )}
            </section>

            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Mediciones</div>
              </div>
              <MedicionesCliente deportistaId={c.id} nombre={c.nombre} enLinea={estacion.en_linea} />
            </section>

            {/* Solo lo de hoy: el historial completo de ingresos y pagos se consulta en la web. */}
            <section className="form-section">
              <div className="form-section-head">
                <div className="form-section-title">Actividad de hoy</div>
              </div>
              {(() => {
                const ingresosHoy = ficha.ingresos.filter((i) => esHoy(i.ocurrido_en));
                const cobrosHoy = ficha.cobros.filter((x) => esHoy(x.ocurrido_en));
                if (ingresosHoy.length === 0 && cobrosHoy.length === 0) return <p className="texto-vacio">Aún no ha entrado hoy.</p>;
                return (
                  <div className="gd-hoy">
                    {ingresosHoy.map((i) => (
                      <span key={i.ocurrido_en} className={`gd-hoy-item ${i.resultado === 'negado' ? 'no' : i.resultado === 'alerta_mora' ? 'alerta' : 'si'}`}>
                        <strong>{formatHora(i.ocurrido_en)}</strong>
                        {i.resultado === 'negado' ? 'Negado' : i.resultado === 'alerta_mora' ? 'Entró con alerta' : 'Entró'} · {i.metodo === 'huella' ? 'huella' : i.metodo === 'qr' ? 'QR' : 'documento'}
                      </span>
                    ))}
                    {cobrosHoy.map((x) => (
                      <span key={x.ocurrido_en + x.concepto} className="gd-hoy-item cobro">
                        <strong>{formatHora(x.ocurrido_en)}</strong>
                        {x.concepto} · {formatCOP(x.monto)}
                      </span>
                    ))}
                  </div>
                );
              })()}
              <p className="form-hint" style={{ marginTop: 12 }}>El historial completo de ingresos y pagos está en la web, en la ficha del deportista.</p>
            </section>
          </>
        )}
      </Drawer>

      {huella && (
        <RegistrarHuellaModal abierto={clienteHuella !== null} cliente={clienteHuella} huella={huella}
          onCerrar={() => { setClienteHuella(null); if (elegido) void abrirFicha(elegido); }} />
      )}
      <NuevoClienteModal
        abierto={nuevo}
        enLinea={estacion.en_linea}
        documentoInicial={/^\d{3,}$/.test(texto.trim()) ? texto.trim() : ''}
        onCerrar={() => setNuevo(false)}
        onRegistrado={(x) => {
          setNuevo(false);
          setTexto('');
          showToast('success', 'Cliente registrado', `${x.nombre} ya está en la estación. Véndele un plan para que pueda entrar.`);
          void cargar();
          void abrirFicha(x.id);
        }}
      />
    </div>
  );
};
