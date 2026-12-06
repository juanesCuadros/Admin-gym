import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BellRing, CheckCheck, Info } from 'lucide-react';
import { useToast } from '@web/contexts/ToastContext';
import { formatFechaHora } from '@web/utils/formato';
import { alertasService } from '../api/alertas.service';
import { aErrorGymDesk } from '../api/tauri';
import type { AlertasVisibles } from '../types/alertas.types';

/** Se vuelven a leer cada tanto: la estación las actualiza en cada ciclo de sincronización. */
const CADA_MS = 30_000;

/**
 * Alertas internas de la estación: aparecen cada vez que se abre la app, en Inicio, y solo las que la persona con
 * sesión puede ver. Sin red muestran las últimas que llegaron, con la hora en que se calcularon.
 */
export const AlertasPanel: React.FC<{ enLinea: boolean }> = ({ enLinea }) => {
  const { showToast } = useToast();
  const [datos, setDatos] = useState<AlertasVisibles | null>(null);
  const [atendiendo, setAtendiendo] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await alertasService.listar());
    } catch {
      /* Si no se puede leer, se deja lo que ya había en pantalla. */
    }
  }, []);
  useEffect(() => {
    void cargar();
    const t = window.setInterval(() => void cargar(), CADA_MS);
    return () => window.clearInterval(t);
  }, [cargar]);

  const atender = async (clave: string) => {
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

  if (!datos || datos.items.length === 0) return null;
  return (
    <section className="gd-panel gd-alertas" aria-label="Alertas">
      <header>
        <h3 className="gd-titulo" style={{ fontSize: '1rem' }}><BellRing size={16} /> Alertas ({datos.items.length})</h3>
        {datos.generado_en && <small>{enLinea ? 'Actualizadas' : 'Sin conexión · últimas del'} {formatFechaHora(datos.generado_en)}</small>}
      </header>
      <ul>
        {datos.items.map((a) => (
          <li key={a.clave} className={`gd-alerta ${a.severidad}`}>
            <span className="gd-alerta-icono">{a.severidad === 'info' ? <Info size={16} /> : <AlertTriangle size={16} />}</span>
            <div>
              <strong>{a.titulo}</strong>
              {a.detalle && <small>{a.detalle}</small>}
            </div>
            <button type="button" disabled={!enLinea || atendiendo === a.clave} onClick={() => void atender(a.clave)}
              title={enLinea ? 'Marcar como atendida' : 'Necesita conexión'}>
              <CheckCheck size={15} /> Atendida
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};
