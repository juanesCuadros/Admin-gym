import React, { useState } from 'react';
import { ArrowLeft, RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import type { EstadoEstacion } from '../types/estacion.types';

/**
 * Panel web: la app completa (la misma de `gym-jefe-web`) dentro de la ventana del escritorio.
 *
 * No se reescribe ninguna pantalla: se muestra la web tal cual, así que hay una sola UI que
 * mantener. Requiere internet; la recepción (ingreso, clientes, membresías, ventas, caja) sigue
 * funcionando sin red en los módulos locales.
 */
export const PanelWeb: React.FC<{ estacion: EstadoEstacion; onVolver: () => void }> = ({ estacion, onVolver }) => {
  const sub = estacion.subdominio;
  const url = sub ? `https://${sub}.gymdeskcolombia.com/inicio` : null;
  // Cambiar la clave del iframe lo vuelve a cargar sin recargar la estación.
  const [recarga, setRecarga] = useState(0);

  return (
    <div className="gd-web">
      <header className="gd-web-barra">
        <div className="gd-web-barra-texto">
          <Button variant="ghost" leftIcon={<ArrowLeft size={16} />} onClick={onVolver}>
            Volver a la estación
          </Button>
          <span className="gd-web-titulo">Panel web</span>
          {sub && <span className="gd-web-dominio">{sub}.gymdeskcolombia.com</span>}
        </div>
        <div className="gd-web-barra-acciones">
          <Button variant="ghost" leftIcon={<RefreshCw size={16} />} onClick={() => setRecarga((n) => n + 1)}>
            Recargar
          </Button>
        </div>
      </header>

      {!url && (
        <main className="gd-web-aviso">
          <div className="gd-tarjeta">
            <h2 className="gd-titulo">Falta el subdominio del gimnasio</h2>
            <p className="gd-subtitulo">Vuelve a activar la estación para que el panel web sepa a qué gimnasio entrar.</p>
            <Button onClick={onVolver}>Volver a la estación</Button>
          </div>
        </main>
      )}

      {url && !estacion.en_linea && (
        <main className="gd-web-aviso">
          <div className="gd-tarjeta">
            <h2 className="gd-titulo"><WifiOff size={18} style={{ verticalAlign: -3, marginRight: 8 }} />Sin internet</h2>
            <p className="gd-subtitulo">
              El panel web necesita conexión. La recepción sigue funcionando: ingreso, clientes, membresías, ventas y caja
              se guardan en este equipo y suben solos cuando vuelva la red.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button leftIcon={<RefreshCw size={16} />} onClick={() => setRecarga((n) => n + 1)}>Reintentar</Button>
              <Button variant="ghost" onClick={onVolver}>Volver a la estación</Button>
            </div>
          </div>
        </main>
      )}

      {url && estacion.en_linea && (
        <iframe
          key={recarga}
          className="gd-web-marco"
          src={url}
          title="Panel web de GymDesk"
          allow="camera; microphone; fullscreen"
        />
      )}
    </div>
  );
};
