import React, { useCallback, useEffect, useState } from 'react';
import { CloudOff, CloudUpload, RefreshCw } from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import { Input } from '@web/components/ui/Input';
import { formatCOP, formatFecha } from '@web/utils/formato';
import { cajaService } from '../api/caja.service';
import { aErrorGymDesk } from '../api/tauri';
import { MensajeError } from '../components/Piezas';
import type { CuadreMensual } from '../types/caja.types';

const pesos = (v: number | string) => formatCOP(Math.round(Number(v)));
const resta = (v: number | string) => (Number(v) > 0 ? `−${formatCOP(Math.round(Number(v)))}` : formatCOP(0));
const dia = (d: string) => formatFecha(`${d}T12:00:00-05:00`);

/**
 * Cuadre mensual (E-35): ingresos menos gastos del gimnasio, el mismo número que ve la web. Exige conexión.
 * Debajo, y también sin red, lo que cobró y pagó esta estación en ese mes.
 */
export const CuadreMensualPanel: React.FC = () => {
  const [mes, setMes] = useState('');
  const [cuadre, setCuadre] = useState<CuadreMensual | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  const cargar = useCallback(async (m: string) => {
    setCargando(true);
    try {
      const c = await cajaService.cuadreMensual(m || undefined);
      setCuadre(c);
      if (!m) setMes(c.mes);
      setError(null);
    } catch (e) {
      setError(aErrorGymDesk(e).mensaje);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar(mes);
  }, [mes, cargar]);

  const s = cuadre?.servidor;
  const e = cuadre?.estacion;
  return (
    <section className="gd-panel">
      <div className="gd-panel-encabezado">
        <div>
          <h2 className="gd-titulo" style={{ fontSize: '1.15rem', marginBottom: 2 }}>Cuadre del mes</h2>
          <p className="gd-subtitulo" style={{ margin: 0 }}>
            {cuadre ? `Del ${dia(cuadre.desde)} al ${dia(cuadre.hasta)}.` : 'Ingresos menos gastos del gimnasio.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div style={{ width: 170 }}>
            <Input type="month" aria-label="Mes del cuadre" value={mes} onChange={(ev) => setMes(ev.target.value)} />
          </div>
          <Button variant="outline" size="sm" leftIcon={<RefreshCw size={15} />} isLoading={cargando} onClick={() => void cargar(mes)}>
            Actualizar
          </Button>
        </div>
      </div>
      {error && <MensajeError>{error}</MensajeError>}
      {cuadre && (
        <>
          {s ? (
            <>
              <h3 className="gd-titulo" style={{ fontSize: '0.95rem' }}>Todo el gimnasio (igual que en la web)</h3>
              <dl className="gd-caja-cifras">
                <div><dt>Ingresos</dt><dd>{pesos(s.ingresos)}</dd></div>
                <div><dt>Gastos</dt><dd>{resta(s.gastos)}</dd></div>
                <div className="gd-caja-esperado"><dt>Resultado</dt><dd style={{ color: Number(s.resultado) < 0 ? 'var(--danger)' : undefined }}>{pesos(s.resultado)}</dd></div>
              </dl>
              {Object.keys(s.gastos_por_categoria).length > 0 && (
                <dl className="gd-conteos" style={{ marginBottom: 16 }}>
                  {Object.entries(s.gastos_por_categoria).map(([cat, monto]) => (
                    <div key={cat}><dt>{cat}</dt><dd>{pesos(monto)}</dd></div>
                  ))}
                </dl>
              )}
            </>
          ) : (
            <div className="gd-aviso" role="status" style={{ marginBottom: 12 }}>
              <CloudOff size={16} style={{ flexShrink: 0 }} />
              <span>{cuadre.aviso ?? 'El cuadre del gimnasio necesita internet.'}</span>
            </div>
          )}
          {e && (
            <>
              <h3 className="gd-titulo" style={{ fontSize: '0.95rem', marginTop: 18 }}>Solo esta estación</h3>
              {e.sin_subir > 0 && (
                <div className="gd-aviso" role="status" style={{ marginBottom: 12 }}>
                  <CloudUpload size={16} style={{ flexShrink: 0 }} />
                  <span>{e.sin_subir} movimientos de este mes aún no han subido al servidor: el gimnasio todavía no los cuenta.</span>
                </div>
              )}
              {e.turnos === 0 ? (
                <p className="gd-vacio">Esta estación no tuvo turnos de caja en ese mes.</p>
              ) : (
                <dl className="gd-conteos">
                  <div><dt>Turnos</dt><dd>{e.turnos}</dd></div>
                  <div><dt>Efectivo cobrado</dt><dd>{formatCOP(e.totales.ventas_efectivo + e.totales.membresias_efectivo)}</dd></div>
                  <div><dt>Otros medios</dt><dd>{formatCOP(e.totales.ventas_otro + e.totales.membresias_otro)}</dd></div>
                  <div><dt>Egresos de caja</dt><dd>{resta(e.totales.egresos_efectivo)}</dd></div>
                  {e.totales.por_metodo.map((p) => (
                    <div key={`${p.metodo}-${p.tipo_medio}`}><dt>{p.metodo}</dt><dd>{formatCOP(p.monto)}</dd></div>
                  ))}
                </dl>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
};
