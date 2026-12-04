import React, { useCallback, useEffect, useState } from 'react';
import { alertasService } from '../../api/facturacion.service';
import { Card } from '../../components/ui/Card';
import { Cargando, ErrorCarga, VacioInicial } from '../../components/estados/Estados';
import { AtenderAlertaModal, ETIQUETA_TIPO, FilaAlerta } from '../../components/alertas/Alertas';
import { formatFechaHora } from '../../utils/formato';
import type { Alerta, AlertasResponse } from '../../types/facturacion.types';

/** Alertas internas: membresías, socios inactivos, inventario, facturación DIAN y revisiones (decisión 9). */
export const AlertasPage: React.FC = () => {
  const [datos, setDatos] = useState<AlertasResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cargando, setCargando] = useState(true);
  const [tipo, setTipo] = useState<string>('');
  const [verAtendidas, setVerAtendidas] = useState(false);
  const [aAtender, setAAtender] = useState<Alerta | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setDatos(await alertasService.listar({ incluir_atendidas: verAtendidas }));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }, [verAtendidas]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const tipos = Object.keys(datos?.por_tipo ?? {});
  const items = (datos?.items ?? []).filter((a) => !tipo || a.tipo === tipo);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Alertas</h1>
          <p className="page-subtitle">
            {datos ? `Calculadas el ${formatFechaHora(datos.generado_en)} · solo lo que tu rol puede ver` : 'Lo que necesita atención en el gimnasio'}
          </p>
        </div>
      </div>

      <div className="tabs" role="tablist" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <button className={`tab-btn ${tipo === '' ? 'active' : ''}`} onClick={() => setTipo('')}>
          Todas {datos ? `(${datos.total})` : ''}
        </button>
        {tipos.map((t) => (
          <button key={t} className={`tab-btn ${tipo === t ? 'active' : ''}`} onClick={() => setTipo(t)}>
            {ETIQUETA_TIPO[t] ?? t} ({datos?.por_tipo[t]})
          </button>
        ))}
      </div>
      <label className="checkbox-linea" style={{ marginBottom: 12 }}>
        <input type="checkbox" checked={verAtendidas} onChange={(e) => setVerAtendidas(e.target.checked)} />
        Mostrar también las atendidas
      </label>

      {error ? (
        <ErrorCarga error={error} onReintentar={cargar} />
      ) : cargando && !datos ? (
        <Cargando filas={6} />
      ) : items.length === 0 ? (
        <VacioInicial titulo="Todo en orden" descripcion="No hay alertas pendientes para tu rol." />
      ) : (
        <Card>
          {items.map((a) => (
            <FilaAlerta key={a.clave} alerta={a} onAtender={setAAtender} />
          ))}
        </Card>
      )}

      <AtenderAlertaModal alerta={aAtender} onCerrar={() => setAAtender(null)} onAtendida={() => { setAAtender(null); cargar(); }} />
    </div>
  );
};
