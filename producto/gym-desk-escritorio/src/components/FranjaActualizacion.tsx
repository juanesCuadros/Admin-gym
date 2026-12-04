import React, { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@web/components/ui/Button';
import { actualizacionService } from '../api/actualizacion.service';
import { aErrorGymDesk } from '../api/tauri';
import type { EstadoActualizacion } from '../types/estacion.types';

/** Cada cuánto vuelve a buscar mientras la app está abierta. */
const CADA = 6 * 60 * 60 * 1000;

/**
 * Aviso de versión nueva (fase 6). Busca al abrir y cada 6 horas. Instalar reinicia GymDesk y solo se permite
 * sin turno de caja abierto: si lo hay, se explica y la actualización queda para cuando se cierre.
 */
export const FranjaActualizacion: React.FC = () => {
  const [estado, setEstado] = useState<EstadoActualizacion | null>(null);
  const [instalando, setInstalando] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);

  const buscar = useCallback(async () => {
    try {
      setEstado(await actualizacionService.buscar());
    } catch {
      // Buscar nunca debe molestar a recepción.
    }
  }, []);

  useEffect(() => {
    void buscar();
    const id = window.setInterval(() => void buscar(), CADA);
    return () => window.clearInterval(id);
  }, [buscar]);

  if (!estado?.disponible) return null;

  const instalar = async () => {
    if (instalando) return;
    setInstalando(true);
    setMensaje(null);
    try {
      await actualizacionService.instalar();
    } catch (e) {
      setMensaje(aErrorGymDesk(e).mensaje);
      setInstalando(false);
    }
  };

  return (
    <div className="gd-franja gd-franja-info" role="status">
      <Download size={16} />
      <span>
        Hay una versión nueva de GymDesk ({estado.version}). {mensaje ?? 'Se instala en un minuto y GymDesk se vuelve a abrir solo.'}
      </span>
      <Button size="sm" variant="outline" isLoading={instalando} onClick={() => void instalar()}>
        Actualizar ahora
      </Button>
    </div>
  );
};
