import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Bell,
  Check,
  CloudUpload,
  CornerDownLeft,
  Globe,
  KeyRound,
  Moon,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import { Drawer } from '@web/components/ui/Drawer';
import { useToast } from '@web/contexts/ToastContext';
import { alertasService } from '../api/alertas.service';
import { cajaService } from '../api/caja.service';
import { aErrorGymDesk } from '../api/tauri';
import { MODULOS, type Vista } from '../navegacion';
import type { AlertasVisibles } from '../types/alertas.types';
import type { EstadoCaja } from '../types/caja.types';
import type { EstadoEstacion } from '../types/estacion.types';

/**
 * Header de la app: el mismo de la web (`.app-header`): gimnasio a la izquierda; estado de caja,
 * buscador de módulos (⌘K / Ctrl+K), campana de alertas y tema a la derecha.
 */
export const EncabezadoApp: React.FC<{
  estacion: EstadoEstacion;
  onIr: (v: Vista) => void;
}> = ({ estacion, onIr }) => {
  const [caja, setCaja] = useState<EstadoCaja | null>(null);
  const [errorCaja, setErrorCaja] = useState(false);
  const [tema, setTema] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('gymos_theme_mode') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', tema);
    try {
      localStorage.setItem('gymos_theme_mode', tema);
    } catch {
      /* sin almacenamiento: el tema queda para esta sesión */
    }
  }, [tema]);

  // Estado de caja: se refresca cada 15 s y al cambiar de vista (la caja local guarda al instante).
  const cargarCaja = useCallback(async () => {
    try {
      setCaja(await cajaService.estado());
      setErrorCaja(false);
    } catch {
      setErrorCaja(true);
    }
  }, []);
  useEffect(() => {
    void cargarCaja();
    const t = window.setInterval(() => void cargarCaja(), 15_000);
    return () => window.clearInterval(t);
  }, [cargarCaja]);

  // Chip de estado de caja (§B3), clicable y lleva a Caja.
  let clase = 'neutral';
  let texto = 'Caja: consultando…';
  let corto = 'Caja…';
  let titulo = 'Consultando el estado de la caja';
  if (errorCaja) {
    texto = 'Caja: sin datos';
    corto = 'Caja';
    titulo = 'No se pudo consultar la caja';
  } else if (caja?.turno) {
    clase = 'ok';
    texto = 'Caja abierta';
    corto = 'Abierta';
    titulo = caja.turno.turno.abierto_por_nombre ? `Caja abierta por ${caja.turno.turno.abierto_por_nombre}` : 'Caja abierta';
  } else if (caja) {
    clase = 'warn';
    texto = 'Caja cerrada';
    corto = 'Cerrada';
    titulo = 'La caja está cerrada';
  }

  return (
    <header className="app-header">
      <div className="header-left">
        <div className="header-gym">
          <span className="header-gym-name">{estacion.gimnasio_nombre ?? 'GymDesk'}</span>
        </div>
      </div>

      <div className="header-right">
        <button
          type="button"
          className={`status-pill status-pill-btn ${clase}`}
          onClick={() => onIr('caja')}
          title={titulo}
          aria-label={`${texto}. Ir a caja`}
        >
          <span className="status-pill-largo">{texto}</span>
          <span className="status-pill-corto">{corto}</span>
        </button>

        <BuscadorModulos onIr={onIr} />

        <CampanaAlertas />

        <button
          type="button"
          className="icon-btn"
          onClick={() => setTema((t) => (t === 'dark' ? 'light' : 'dark'))}
          title={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          aria-label={tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
        >
          {tema === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </div>
    </header>
  );
};

/* -------------------------------------------------------------------------- */
/* Buscador de módulos (⌘K / Ctrl+K), igual que el de la web                    */
/* -------------------------------------------------------------------------- */

interface Destino {
  clave: string;
  grupo: string;
  titulo: string;
  detalle?: string;
  vista: Vista;
  icono: LucideIcon;
}

const DESTINOS: Destino[] = [
  ...MODULOS.map((m) => ({ clave: m.id, grupo: 'Operación', titulo: m.etiqueta, detalle: m.descripcion, vista: m.id as Vista, icono: m.icono })),
  { clave: 'web', grupo: 'Administración', titulo: 'Panel web', detalle: 'La app completa: reportes, personal, configuración…', vista: 'web', icono: Globe },
  { clave: 'pendientes', grupo: 'Administración', titulo: 'Pendientes de sincronizar', vista: 'pendientes', icono: CloudUpload },
  { clave: 'pin', grupo: 'Administración', titulo: 'Mi PIN', vista: 'pin', icono: KeyRound },
  { clave: 'equipo', grupo: 'Administración', titulo: 'Configuración del equipo', vista: 'equipo', icono: Settings },
];

const normalizar = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const esMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const BuscadorModulos: React.FC<{ onIr: (v: Vista) => void }> = ({ onIr }) => {
  const [abierto, setAbierto] = useState(false);
  const [consulta, setConsulta] = useState('');
  const [indice, setIndice] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listaRef = useRef<HTMLDivElement>(null);

  const resultados = useMemo(() => {
    const q = normalizar(consulta.trim());
    if (!q) return DESTINOS;
    return DESTINOS.filter((r) => normalizar(`${r.titulo} ${r.detalle ?? ''} ${r.grupo}`).includes(q));
  }, [consulta]);

  // Atajo global ⌘K / Ctrl+K
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAbierto((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!abierto) return;
    setConsulta('');
    setIndice(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);
    const overflowPrevio = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = overflowPrevio;
    };
  }, [abierto]);

  useEffect(() => setIndice(0), [consulta]);

  useEffect(() => {
    listaRef.current?.querySelector<HTMLElement>(`[data-indice="${indice}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [indice]);

  const ir = (r: Destino | undefined) => {
    if (!r) return;
    setAbierto(false);
    onIr(r.vista);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndice((i) => Math.min(i + 1, resultados.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndice((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      ir(resultados[indice]);
    } else if (e.key === 'Escape') {
      setAbierto(false);
    }
  };

  let grupoPrevio = '';

  return (
    <>
      <button type="button" className="search-trigger" onClick={() => setAbierto(true)} aria-label="Buscar en GymDesk">
        <Search size={16} />
        <span>Buscar en GymDesk</span>
        <kbd className="kbd">{esMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      {abierto &&
        createPortal(
          <div className="cmdk-overlay" onMouseDown={() => setAbierto(false)}>
            <div
              className="cmdk"
              role="dialog"
              aria-modal="true"
              aria-label="Buscar módulos"
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={onKeyDown}
            >
              <div className="cmdk-input-row">
                <Search size={18} />
                <input
                  ref={inputRef}
                  className="cmdk-input"
                  placeholder="Ir a… (caja, deportistas, ingreso)"
                  value={consulta}
                  onChange={(e) => setConsulta(e.target.value)}
                  aria-controls="cmdk-lista"
                  aria-activedescendant={resultados[indice] ? `cmdk-${indice}` : undefined}
                />
                <kbd className="kbd">Esc</kbd>
              </div>

              <div className="cmdk-list" id="cmdk-lista" role="listbox" ref={listaRef}>
                {resultados.length === 0 && <div className="cmdk-empty">Ninguna sección coincide con “{consulta}”.</div>}
                {resultados.map((r, i) => {
                  const Icono = r.icono;
                  const mostrarGrupo = r.grupo !== grupoPrevio;
                  grupoPrevio = r.grupo;
                  return (
                    <React.Fragment key={r.clave}>
                      {mostrarGrupo && <div className="cmdk-group">{r.grupo}</div>}
                      <button
                        type="button"
                        id={`cmdk-${i}`}
                        role="option"
                        aria-selected={i === indice}
                        data-indice={i}
                        className={`cmdk-item ${i === indice ? 'activo' : ''}`}
                        onMouseMove={() => setIndice(i)}
                        onClick={() => ir(r)}
                      >
                        <span className="cmdk-item-icon">
                          <Icono size={16} />
                        </span>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontWeight: 500 }}>{r.titulo}</span>
                          {r.detalle && <span className="cmdk-item-sub">{r.detalle}</span>}
                        </span>
                        {i === indice && <ArrowRight size={15} color="var(--primary)" />}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>

              <div className="cmdk-footer">
                <span>
                  <kbd className="kbd">↑</kbd>
                  <kbd className="kbd">↓</kbd> navegar
                </span>
                <span>
                  <kbd className="kbd">
                    <CornerDownLeft size={11} />
                  </kbd>{' '}
                  abrir
                </span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};

/* -------------------------------------------------------------------------- */
/* Campana de alertas: cuenta las alertas visibles y las atiende en un panel   */
/* -------------------------------------------------------------------------- */

const CampanaAlertas: React.FC = () => {
  const { showToast } = useToast();
  const [datos, setDatos] = useState<AlertasVisibles | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [atendiendo, setAtendiendo] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await alertasService.listar());
    } catch {
      /* sin datos: se conserva lo último que hubo */
    }
  }, []);

  useEffect(() => {
    void cargar();
    const t = window.setInterval(() => void cargar(), 30_000);
    return () => window.clearInterval(t);
  }, [cargar]);

  const atender = async (clave: string) => {
    if (atendiendo) return;
    setAtendiendo(clave);
    try {
      await alertasService.atender(clave);
      showToast('success', 'Alerta atendida', 'Quedó registrado quién la atendió.');
      await cargar();
    } catch (e) {
      showToast('error', 'No se pudo marcar', aErrorGymDesk(e).mensaje);
    } finally {
      setAtendiendo(null);
    }
  };

  const total = datos?.items.length ?? 0;

  return (
    <>
      <button
        type="button"
        className="icon-btn alertas-campana"
        onClick={() => {
          setAbierto(true);
          void cargar();
        }}
        title={total ? `${total} alerta(s) sin atender` : 'Sin alertas'}
        aria-label={total ? `${total} alertas sin atender. Ver alertas` : 'Ver alertas'}
      >
        <Bell size={18} />
        {total > 0 && <span className="alertas-campana-conteo">{total > 99 ? '99+' : total}</span>}
      </button>
      <Drawer
        isOpen={abierto}
        onClose={() => setAbierto(false)}
        title="Alertas de hoy"
        subtitle={datos ? `${total} sin atender` : undefined}
        footer={
          <Button variant="secondary" onClick={() => setAbierto(false)}>
            Cerrar
          </Button>
        }
      >
        {datos && datos.items.length === 0 && <p className="texto-vacio">No hay alertas pendientes.</p>}
        {datos?.items.map((a) => (
          <div key={a.clave} className="alerta-fila">
            <span className={`alerta-sev alerta-sev-${a.severidad}`} aria-hidden />
            <div className="alerta-fila-cuerpo">
              <div className="alerta-fila-titulo">{a.titulo}</div>
              {a.detalle && <div className="alerta-fila-detalle">{a.detalle}</div>}
            </div>
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<Check size={14} />}
              isLoading={atendiendo === a.clave}
              disabled={!!atendiendo && atendiendo !== a.clave}
              onClick={() => void atender(a.clave)}
            >
              Atendida
            </Button>
          </div>
        ))}
      </Drawer>
    </>
  );
};
