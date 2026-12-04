import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, Check } from 'lucide-react';
import { alertasService } from '../../api/facturacion.service';
import { toApiError } from '../../api/client';
import { useToast } from '../../contexts/ToastContext';
import { Drawer } from '../ui/Drawer';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Textarea } from '../ui/Input';
import type { Alerta, AlertasResponse } from '../../types/facturacion.types';

/**
 * Alertas internas (decisión 9 de Juan, 02-dic-2026). Sin correo ni WhatsApp: aparecen cada vez que se abre la
 * app. La lista la calcula el servidor con los permisos de quien consulta. No hay sondeo con temporizador: el
 * conteo se pide al abrir la app y al cambiar de pantalla.
 */

export const ETIQUETA_TIPO: Record<string, string> = {
  membresia_por_vencer: 'Por vencer',
  membresia_en_gracia: 'En gracia',
  membresia_vencida: 'Vencidas',
  socio_inactivo: 'Socios inactivos',
  producto_agotado: 'Productos agotados',
  factura_dian_con_problema: 'Facturas DIAN',
  nota_credito_dian_con_problema: 'Notas crédito DIAN',
  resolucion_dian: 'Resolución DIAN',
  turno_por_revisar: 'Turnos por revisar',
  estacion_por_revisar: 'Estaciones por revisar',
};

const RUTA_ENTIDAD: Record<string, string> = {
  membresias: '/membresias/avisos',
  deportistas: '/deportistas',
  productos: '/inventario',
  facturas_electronicas: '/caja/facturas',
  notas_credito_electronicas: '/caja/facturas',
  facturacion_config: '/configuracion/facturacion',
  turnos_caja: '/caja/historial',
  sync_revisiones: '/configuracion/estaciones',
};

export function rutaDeAlerta(a: Alerta): string | null {
  return RUTA_ENTIDAD[a.entidad] ?? null;
}

/** Conteo para la campana: al abrir la app y en cada cambio de pantalla. */
export function useResumenAlertas() {
  const { pathname } = useLocation();
  const [resumen, setResumen] = useState<AlertasResponse | null>(null);
  const refrescar = useCallback(() => {
    alertasService.resumen().then(setResumen).catch(() => undefined);
  }, []);
  useEffect(() => {
    refrescar();
  }, [pathname, refrescar]);
  useEffect(() => {
    const escuchar = () => refrescar();
    window.addEventListener('gymos_alertas_cambiaron', escuchar);
    return () => window.removeEventListener('gymos_alertas_cambiaron', escuchar);
  }, [refrescar]);
  return resumen;
}

export const avisarCambioAlertas = () => window.dispatchEvent(new Event('gymos_alertas_cambiaron'));

export const CampanaAlertas: React.FC = () => {
  const resumen = useResumenAlertas();
  const navigate = useNavigate();
  const total = resumen?.total ?? 0;
  return (
    <button
      type="button"
      className="icon-btn alertas-campana"
      onClick={() => navigate('/alertas')}
      title={total ? `${total} alerta(s) sin atender` : 'Sin alertas'}
      aria-label={total ? `${total} alertas sin atender. Ver alertas` : 'Ver alertas'}
    >
      <Bell size={18} />
      {total > 0 && <span className="alertas-campana-conteo">{total > 99 ? '99+' : total}</span>}
    </button>
  );
};

export const FilaAlerta: React.FC<{ alerta: Alerta; onAtender?: (a: Alerta) => void }> = ({ alerta, onAtender }) => {
  const ruta = rutaDeAlerta(alerta);
  return (
    <div className="alerta-fila">
      <span className={`alerta-sev alerta-sev-${alerta.severidad}`} aria-hidden />
      <div className="alerta-fila-cuerpo">
        <div className="alerta-fila-titulo">{alerta.titulo}</div>
        <div className="alerta-fila-detalle">
          {alerta.detalle}
          {typeof alerta.datos.telefono === 'string' && alerta.datos.telefono ? ` · Tel. ${alerta.datos.telefono}` : ''}
          {alerta.atendida && alerta.atendida_por ? ` · Atendida por ${alerta.atendida_por}` : ''}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
        {ruta && (
          <Link to={ruta} className="btn btn-ghost btn-sm">
            Ver
          </Link>
        )}
        {onAtender && !alerta.atendida && (
          <Button size="sm" variant="secondary" leftIcon={<Check size={14} />} onClick={() => onAtender(alerta)}>
            Atendida
          </Button>
        )}
      </div>
    </div>
  );
};

/** "Marcar atendida" con nota opcional. */
export const AtenderAlertaModal: React.FC<{ alerta: Alerta | null; onCerrar: () => void; onAtendida: () => void }> = ({
  alerta,
  onCerrar,
  onAtendida,
}) => {
  const { showToast } = useToast();
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setNota('');
    setError(null);
  }, [alerta]);
  const atender = async () => {
    if (!alerta || enviando) return;
    setEnviando(true);
    try {
      await alertasService.atender(alerta.clave, nota.trim());
      showToast('success', 'Alerta atendida');
      avisarCambioAlertas();
      onAtendida();
    } catch (e) {
      setError(toApiError(e).message);
    } finally {
      setEnviando(false);
    }
  };
  return (
    <Modal
      isOpen={!!alerta}
      onClose={() => !enviando && onCerrar()}
      title="Marcar como atendida"
      footer={
        <>
          <Button variant="secondary" onClick={onCerrar} disabled={enviando}>Cancelar</Button>
          <Button variant="primary" onClick={atender} isLoading={enviando}>Marcar atendida</Button>
        </>
      }
    >
      {alerta && <p style={{ marginTop: 0 }}>{alerta.titulo}</p>}
      <Textarea label="Nota (opcional)" value={nota} maxLength={500} rows={3} onChange={(e) => setNota(e.target.value)}
        placeholder="Ej.: le escribí por WhatsApp" />
      {error && <p className="form-error-msg">{error}</p>}
      <p className="form-hint">Si el hecho cambia (otra fecha de vencimiento, otro rechazo), la alerta vuelve a aparecer.</p>
    </Modal>
  );
};

const CLAVE_SESION = 'gymos_alertas_mostradas';

/** Al abrir la app (una vez por sesión del navegador) se muestran las alertas si hay. */
export const PanelAlertasInicio: React.FC = () => {
  const [datos, setDatos] = useState<AlertasResponse | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [aAtender, setAAtender] = useState<Alerta | null>(null);
  const navigate = useNavigate();

  const cargar = useCallback(() => {
    alertasService
      .listar()
      .then((r) => {
        setDatos(r);
        if (r.total > 0) setAbierto(true);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let yaMostradas = false;
    try {
      yaMostradas = sessionStorage.getItem(CLAVE_SESION) === '1';
      sessionStorage.setItem(CLAVE_SESION, '1');
    } catch {
      yaMostradas = false;
    }
    if (!yaMostradas) cargar();
  }, [cargar]);

  if (!datos) return null;
  const items = datos.items.filter((a) => !a.atendida);
  return (
    <>
      <Drawer
        isOpen={abierto}
        onClose={() => setAbierto(false)}
        title="Alertas de hoy"
        subtitle={`${datos.total} sin atender`}
        footer={
          <Button variant="primary" onClick={() => { setAbierto(false); navigate('/alertas'); }}>
            Ver todas
          </Button>
        }
      >
        {items.slice(0, 12).map((a) => (
          <FilaAlerta key={a.clave} alerta={a} onAtender={setAAtender} />
        ))}
        {items.length > 12 && <p className="form-hint">Y {items.length - 12} más en Alertas.</p>}
      </Drawer>
      <AtenderAlertaModal alerta={aAtender} onCerrar={() => setAAtender(null)} onAtendida={() => { setAAtender(null); cargar(); }} />
    </>
  );
};
