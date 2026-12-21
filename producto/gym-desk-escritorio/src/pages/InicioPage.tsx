import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CloudUpload, Dumbbell, Globe, KeyRound, Lock, LogOut, Settings, Tv } from 'lucide-react';
import { Avatar } from '@web/components/ui/Avatar';
import { Button } from '@web/components/ui/Button';
import { Card } from '@web/components/ui/Card';
import { Input } from '@web/components/ui/Input';
import { useToast } from '@web/contexts/ToastContext';
import { aErrorGymDesk, invocar } from '../api/tauri';
import { EncabezadoApp } from '../components/EncabezadoApp';
import { FranjaActualizacion } from '../components/FranjaActualizacion';
import { FranjaSuscripcion } from '../components/FranjaSuscripcion';
import { CampoPin, MensajeError } from '../components/Piezas';
import { useSesion } from '../contexts/SesionContext';
import { useEnvio } from '../hooks/useEnvio';
import { MODULOS, TECLAS, type Modulo, type Vista } from '../navegacion';
import type { UsuarioSesion } from '../types/sesion.types';
import { CajaPanel } from './CajaPanel';
import { ClientesPage } from './ClientesPage';
import { ConfigPuertaTarjeta } from './ConfigPuerta';
import { ControlIngresoPanel } from './ControlIngresoPanel';
import { ConfigLector, useHuella } from './Huella';
import { InicioModulo } from './InicioModulo';
import { MembresiasPage, VentasPage } from './ModulosCobro';
import { PanelWeb } from './PanelWeb';
import { PendientesPanel } from './PendientesPanel';

const NOMBRE_ROL: Record<UsuarioSesion['rol'], string> = {
  jefe: 'Jefe',
  recepcionista: 'Recepcionista',
  entrenador: 'Entrenador',
};

/**
 * Sesión abierta. El mismo armazón de la web: sidebar (Operación · Administración), header con el estado
 * de caja, buscador, alertas y tema; y el contenido con el encabezado de cada pantalla.
 */
export const InicioPage: React.FC<{ usuario: UsuarioSesion }> = ({ usuario }) => {
  const { estacion, bloquear, cerrar, definirPin } = useSesion();
  const { showToast } = useToast();
  const accion = useEnvio();
  const formPin = useEnvio();

  const [vista, setVista] = useState<Vista>('inicio');
  const [modulo, setModulo] = useState<Modulo>('inicio');
  const [menuPerfil, setMenuPerfil] = useState(false);
  useEffect(() => {
    if (!menuPerfil) return;
    const cerrarMenu = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.gd-cuenta-acciones')) setMenuPerfil(false);
    };
    const conEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuPerfil(false);
    };
    document.addEventListener('mousedown', cerrarMenu);
    document.addEventListener('keydown', conEsc);
    return () => {
      document.removeEventListener('mousedown', cerrarMenu);
      document.removeEventListener('keydown', conEsc);
    };
  }, [menuPerfil]);

  const [huella, recargarHuella] = useHuella();
  // Cliente que pasa de un módulo a otro (ficha → renovar, ingreso negado → renovar, ficha → vender).
  const [clienteMembresia, setClienteMembresia] = useState<string | null>(null);
  const [clienteVenta, setClienteVenta] = useState<string | null>(null);
  const [atajoNuevo, setAtajoNuevo] = useState(0);
  const atajoUsado = useCallback(() => setAtajoNuevo(0), []);
  const limpiarMembresia = useCallback(() => setClienteMembresia(null), []);
  const limpiarVenta = useCallback(() => setClienteVenta(null), []);

  const irA = useCallback((m: Modulo) => {
    setModulo(m);
    setVista(m);
  }, []);
  const abrirVista = useCallback((v: Vista) => {
    if (v !== 'web' && v !== 'pendientes' && v !== 'pin' && v !== 'equipo') setModulo(v);
    setVista(v);
  }, []);
  const cobrar = useCallback((id: string) => {
    setClienteMembresia(id);
    irA('membresias');
  }, [irA]);
  const vender = useCallback((id: string) => {
    setClienteVenta(id);
    irA('ventas');
  }, [irA]);
  const nuevoDeportista = useCallback(() => {
    irA('clientes');
    setAtajoNuevo((n) => n + 1);
  }, [irA]);

  // Atajos de teclado, como en un punto de venta de mostrador. No actúan con una ventana emergente abierta.
  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-overlay, .drawer.open')) return;
      const m = TECLAS[e.key];
      if (m) {
        e.preventDefault();
        irA(m);
      } else if (e.key === 'F6') {
        e.preventDefault();
        nuevoDeportista();
      }
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [irA, nuevoDeportista]);

  // PIN
  const [passwordActual, setPasswordActual] = useState('');
  const [pin, setPin] = useState('');
  const [pinRepetido, setPinRepetido] = useState('');
  const noCoincide = pinRepetido.length === 4 && pin !== pinRepetido;
  const puedeGuardar = passwordActual !== '' && pin.length === 4 && pin === pinRepetido;
  const alGuardarPin = (e: React.FormEvent) => {
    e.preventDefault();
    const teniaPin = usuario.tiene_pin;
    void formPin
      .enviar(() => definirPin(passwordActual, pin))
      .then((ok) => {
        setPasswordActual('');
        if (!ok) return;
        setPin('');
        setPinRepetido('');
        showToast('success', teniaPin ? 'PIN cambiado' : 'PIN creado', 'Ya puedes entrar y desbloquear esta estación con tu PIN.');
      });
  };

  // El panel web ocupa toda la ventana: la web ya trae su propio menú y se ve igual que en el navegador.
  if (vista === 'web' && estacion) {
    return <PanelWeb estacion={estacion} onVolver={() => setVista(modulo)} />;
  }

  const cola = estacion?.cola;
  const pendientes = cola ? cola.por_enviar + cola.con_error + cola.por_revisar : 0;
  let sincronia: { titulo: string; detalle: string };
  if (!estacion) sincronia = { titulo: 'Sin conexión', detalle: 'Abriendo la estación…' };
  else if (!estacion.en_linea) sincronia = { titulo: 'Sin conexión', detalle: pendientes > 0 ? `${pendientes} por subir` : 'Se guarda en este equipo' };
  else if (estacion.sincronizando) sincronia = { titulo: 'Sincronizando', detalle: 'Enviando cambios al servidor' };
  else if (cola && cola.con_error > 0) sincronia = { titulo: 'En línea', detalle: `${cola.con_error} con error` };
  else if (cola && cola.por_revisar > 0) sincronia = { titulo: 'En línea', detalle: `${cola.por_revisar} por revisar` };
  else if (cola && cola.por_enviar > 0) sincronia = { titulo: 'En línea', detalle: `${cola.por_enviar} por subir` };
  else sincronia = { titulo: 'En línea', detalle: 'Todo sincronizado' };

  const tituloApoyo: Record<'equipo' | 'pin' | 'pendientes', { titulo: string; subtitulo: string }> = {
    equipo: { titulo: 'Configuración del equipo', subtitulo: 'Lector de huella, puerta y pantalla de bienvenida' },
    pin: { titulo: 'Mi PIN', subtitulo: usuario.tiene_pin ? 'Cambia tu PIN de esta estación' : 'Crea tu PIN de esta estación' },
    pendientes: { titulo: 'Pendientes de sincronizar', subtitulo: 'Lo que se guardó en este equipo y falta subir' },
  };
  const vistaApoyo = vista === 'equipo' || vista === 'pin' || vista === 'pendientes' ? tituloApoyo[vista] : null;

  return (
    <div className="app-layout gd-app-escritorio">
      <aside className="app-sidebar" aria-label="Navegación principal">
        <div className="sidebar-brand">
          <div className="sidebar-brand-logo"><Dumbbell size={19} /></div>
          <div className="sidebar-brand-text">
            <span className="sidebar-brand-name" title={estacion?.gimnasio_nombre ?? ''}>{estacion?.gimnasio_nombre ?? 'GymDesk'}</span>
            <span className="sidebar-brand-sub">{estacion?.subdominio ?? estacion?.estacion_nombre ?? 'operacion'}</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          <div className="nav-seccion">
            <div className="nav-grupo">Operación</div>
            <div className="nav-lista">
              {MODULOS.map((m) => {
                const Icono = m.icono;
                const activo = vista === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`nav-modulo ${activo ? 'activo' : ''}`}
                    aria-current={activo ? 'page' : undefined}
                    onClick={() => irA(m.id)}
                    title={m.descripcion}
                  >
                    <Icono size={18} />
                    <span>{m.etiqueta}</span>
                    {m.tecla !== 'Inicio' && <kbd className="gd-kbd">{m.tecla}</kbd>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="nav-seccion">
            <div className="nav-grupo">Administración</div>
            <div className="nav-lista">
              <button
                type="button"
                className={`nav-modulo ${vista === 'web' ? 'activo' : ''}`}
                aria-current={vista === 'web' ? 'page' : undefined}
                onClick={() => setVista('web')}
                title="La app completa: reportes, personal, configuración, inventario, clases y todo lo demás"
              >
                <Globe size={18} />
                <span>Panel web</span>
              </button>
            </div>
          </div>
        </nav>

        {estacion && (
          <div className="sidebar-turno" aria-label="Sincronización con el servidor">
            <div className="sidebar-turno-texto">
              <strong>{sincronia.titulo}</strong>
              <span>{sincronia.detalle}</span>
            </div>
            <button
              type="button"
              className={`btn btn-sm ${pendientes > 0 ? 'btn-primary' : 'btn-outline'}`}
              onClick={() => setVista(vista === 'pendientes' ? modulo : 'pendientes')}
              title="Ver lo que falta por subir y lo que quedó por revisar"
              aria-label="Pendientes"
            >
              <CloudUpload size={14} />
              <span className="gd-pendientes-texto">Pendientes</span>
            </button>
          </div>
        )}

        <div className="sidebar-cuenta">
          <Avatar name={usuario.nombre} />
          <div className="sidebar-cuenta-texto">
            <span className="sidebar-cuenta-nombre" title={usuario.nombre}>{usuario.nombre}</span>
            <span className="sidebar-cuenta-rol">{NOMBRE_ROL[usuario.rol]}</span>
          </div>
          <div className="gd-cuenta-acciones">
            <button
              type="button"
              className="icon-btn ghost"
              title="Mi PIN, configuración y bloqueo"
              aria-label="Mi PIN, configuración y bloqueo"
              aria-haspopup="menu"
              aria-expanded={menuPerfil}
              onClick={() => setMenuPerfil((v) => !v)}
            >
              <KeyRound size={17} />
            </button>
            <button
              type="button"
              className="icon-btn ghost"
              title="Salir"
              aria-label="Salir"
              disabled={accion.enviando}
              onClick={() => void accion.enviar(cerrar)}
            >
              <LogOut size={17} />
            </button>
            {menuPerfil && (
              <div className="gd-menu-perfil" role="menu">
                <button role="menuitem" onClick={() => { setMenuPerfil(false); recargarHuella(); setVista('equipo'); }}>
                  <Settings size={16} /> Configuración del equipo
                </button>
                <button role="menuitem" onClick={() => { setMenuPerfil(false); setVista('pin'); }}>
                  <KeyRound size={16} /> {usuario.tiene_pin ? 'Cambiar mi PIN' : 'Crear mi PIN'}
                </button>
                <button role="menuitem" disabled={accion.enviando} onClick={() => { setMenuPerfil(false); void accion.enviar(bloquear); }}>
                  <Lock size={16} /> Bloquear la estación
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>

      <div className="app-content-wrapper">
        {estacion && <EncabezadoApp estacion={estacion} onIr={abrirVista} />}
        {estacion && <FranjaSuscripcion suscripcion={estacion.suscripcion} />}
        <FranjaActualizacion />

        <main className="page-container">
          {accion.error && <MensajeError>{accion.error}</MensajeError>}

          {vista === 'inicio' && estacion && (
            <InicioModulo
              estacion={estacion}
              nombre={usuario.nombre}
              irA={irA}
              abrirWeb={() => setVista('web')}
              onNuevoDeportista={nuevoDeportista}
            />
          )}
          {vista === 'ingreso' && estacion && <ControlIngresoPanel estacion={estacion} onCobrar={cobrar} />}
          {vista === 'clientes' && estacion && (
            <ClientesPage
              estacion={estacion}
              onCobrar={cobrar}
              onVender={vender}
              atajoNuevo={atajoNuevo}
              onAtajoUsado={atajoUsado}
            />
          )}
          {vista === 'membresias' && estacion && (
            <MembresiasPage clienteInicial={clienteMembresia} onClienteUsado={limpiarMembresia} />
          )}
          {vista === 'ventas' && estacion && (
            <VentasPage clienteInicial={clienteVenta} onClienteUsado={limpiarVenta} />
          )}
          {vista === 'caja' && estacion && <CajaPanel onIrVentas={() => irA('ventas')} />}

          {vistaApoyo && (
            <>
              <div className="page-header">
                <div>
                  <h1 className="page-title">{vistaApoyo.titulo}</h1>
                  <p className="page-subtitle">{vistaApoyo.subtitulo}</p>
                </div>
                <div className="page-actions">
                  <Button variant="outline" leftIcon={<ArrowLeft size={16} />} onClick={() => setVista(modulo)}>
                    Volver
                  </Button>
                </div>
              </div>

              {vista === 'pendientes' && estacion && <PendientesPanel estacion={estacion} onCerrar={() => setVista(modulo)} />}

              {vista === 'equipo' && (
                <div className="gd-config-grid">
                  {huella ? <ConfigLector huella={huella} onCambio={recargarHuella} /> : <div className="skeleton" style={{ height: 160 }} />}
                  <ConfigPuertaTarjeta />
                  <Card title="Pantalla de bienvenida (TV)" icon={<Tv size={18} />}>
                    <p className="form-hint" style={{ marginTop: 0, marginBottom: 14 }}>
                      Conecta el TV a este computador por HDMI y en Windows elige “Extender” (tecla Windows + P). La bienvenida se abre en el TV en
                      pantalla completa y muestra a cada persona que entra, al instante y también sin internet. Doble clic en el TV para salir de
                      pantalla completa.
                    </p>
                    <Button
                      leftIcon={<Tv size={16} />}
                      onClick={() => {
                        void invocar<string>('abrir_pantalla_bienvenida')
                          .then((r) => {
                            if (r === 'sin_segundo_monitor') {
                              showToast('warning', 'No se encontró el TV', 'Se abrió como ventana normal. Conecta el TV por HDMI, elige “Extender” y vuelve a abrirla.');
                            } else {
                              showToast('success', 'Pantalla de bienvenida abierta', r === 'ya_abierta' ? 'Ya estaba abierta.' : 'Se abrió en el TV.');
                            }
                          })
                          .catch((e) => showToast('error', 'No se abrió', aErrorGymDesk(e).mensaje));
                      }}
                    >
                      Abrir pantalla de bienvenida
                    </Button>
                  </Card>
                </div>
              )}

              {vista === 'pin' && (
                <Card title={usuario.tiene_pin ? 'Cambiar mi PIN' : 'Crear mi PIN'} icon={<KeyRound size={18} />} style={{ maxWidth: 460 }}>
                  <p className="form-hint" style={{ marginTop: 0, marginBottom: 16 }}>
                    El PIN es de 4 números y solo sirve en esta estación. Con él entras y desbloqueas sin escribir la contraseña. La
                    estación no se bloquea sola: usa «Bloquear la estación» cuando te ausentes.
                  </p>
                  <form onSubmit={alGuardarPin} noValidate>
                    <Input label="Tu contraseña actual" type="password" autoComplete="current-password" value={passwordActual} onChange={(e) => setPasswordActual(e.target.value)} disabled={formPin.enviando} />
                    <CampoPin label="PIN nuevo" value={pin} onChange={setPin} disabled={formPin.enviando} />
                    <CampoPin label="Repite el PIN" value={pinRepetido} onChange={setPinRepetido} disabled={formPin.enviando} error={noCoincide ? 'Los dos PIN no coinciden.' : undefined} />
                    {formPin.error && <MensajeError>{formPin.error}</MensajeError>}
                    <Button type="submit" variant="primary" isLoading={formPin.enviando} disabled={!puedeGuardar} style={{ marginTop: 16 }}>
                      {usuario.tiene_pin ? 'Cambiar PIN' : 'Crear PIN'}
                    </Button>
                  </form>
                </Card>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
};
