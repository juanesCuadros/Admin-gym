import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ClipboardCopy, RefreshCw, RotateCcw, X } from 'lucide-react';
import { Badge } from '@web/components/ui/Badge';
import { Button } from '@web/components/ui/Button';
import { Card } from '@web/components/ui/Card';
import { Table } from '@web/components/ui/Table';
import { MensajeFijo } from '@web/components/estados/Estados';
import { useToast } from '@web/contexts/ToastContext';
import { FILAS_POR_PAGINA, formatFechaHora } from '@web/utils/formato';
import { estacionService } from '../api/estacion.service';
import { aErrorGymDesk } from '../api/tauri';
import { MensajeError } from '../components/Piezas';
import { useSesion } from '../contexts/SesionContext';
import type { EstadoEstacion, EstadoOperacion, ItemCola, PaginaCola } from '../types/estacion.types';

const ESTADO: Record<EstadoOperacion, { texto: string; variante: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }> = {
  pendiente: { texto: 'Por subir', variante: 'neutral' },
  enviando: { texto: 'Subiendo', variante: 'info' },
  retenida: { texto: 'En espera', variante: 'neutral' },
  aplicada: { texto: 'Subida', variante: 'success' },
  pendiente_revision: { texto: 'Por revisar', variante: 'warning' },
  error: { texto: 'Con error', variante: 'danger' },
};

const ACCION: Record<string, string> = {
  CREAR_BASE_LOCAL: 'Instalación de la estación',
  ACTIVAR_ESTACION: 'Activación de la estación',
  INICIAR_SESION: 'Inicio de sesión',
  INGRESO_FALLIDO: 'Intento de ingreso fallido',
  BLOQUEAR_SESION: 'Bloqueo de pantalla',
  DESBLOQUEAR_SESION: 'Desbloqueo de pantalla',
  CERRAR_SESION: 'Cierre de sesión',
  CREAR_PIN: 'Creación de PIN',
  CAMBIAR_PIN: 'Cambio de PIN',
  INVALIDAR_CREDENCIAL: 'Credencial invalidada',
};

const TIPO: Record<string, string> = {
  ingreso: 'Ingreso de cliente',
  cortesia: 'Ingreso de cortesía',
  turno_abrir: 'Apertura de caja',
  turno_cerrar: 'Cierre de caja',
  venta: 'Venta',
  egreso: 'Egreso de caja',
  membresia_renovar: 'Renovación de membresía',
  membresia_vender: 'Venta de plan',
  huella_enrolar: 'Registro de huella',
};

/** Cómo resolvió el Jefe, en la web, lo que quedó por revisar (E-34). */
const RESUELTA: Record<string, string> = {
  visto: 'Revisada',
  aplicar: 'Aplicada',
  ajustar: 'Ajustada',
  anular: 'Anulada',
};

function nota(item: ItemCola): string {
  if (item.estado === 'pendiente') return item.intentos > 0 ? 'Se volverá a intentar cuando haya conexión.' : 'Sube sola cuando haya conexión.';
  if (item.estado === 'retenida') return item.mensaje ?? 'Espera a que se resuelva otra operación.';
  if (item.estado === 'pendiente_revision' && item.resolucion) {
    return `${item.revisado_por_nombre ?? 'El Jefe'}: ${item.nota_revision ?? ''}`.trim();
  }
  if (item.estado === 'pendiente_revision') return item.mensaje ?? 'El Jefe debe revisarla en el sistema web.';
  if (item.estado === 'error') return item.mensaje ?? 'El servidor no la aceptó.';
  return '';
}

/**
 * Lo que esta estación hizo y aún no está resuelto en el servidor: por subir, con error y por
 * revisar. Nada de esta lista se borra; lo ya subido se consulta en el historial.
 */
export const PendientesPanel: React.FC<{ estacion: EstadoEstacion; onCerrar: () => void }> = ({ estacion, onCerrar }) => {
  const { sincronizarAhora } = useSesion();
  const { showToast } = useToast();
  const [historial, setHistorial] = useState(false);
  const [pagina, setPagina] = useState(0);
  const [datos, setDatos] = useState<PaginaCola | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await estacionService.colaPendientes(historial, FILAS_POR_PAGINA, pagina * FILAS_POR_PAGINA));
      setError(null);
    } catch (e) {
      setError(aErrorGymDesk(e).mensaje);
    }
  }, [historial, pagina]);

  // Se recarga al cambiar el filtro o la página, y cada vez que la cola se mueve.
  const { por_enviar, con_error, por_revisar, aplicadas } = estacion.cola;
  useEffect(() => {
    void cargar();
  }, [cargar, por_enviar, con_error, por_revisar, aplicadas]);

  const accion = async (clave: string, tarea: () => Promise<void>, exito: string) => {
    if (ocupado) return;
    setOcupado(clave);
    try {
      await tarea();
      showToast('success', exito);
      await cargar();
    } catch (e) {
      setError(aErrorGymDesk(e).mensaje);
    } finally {
      setOcupado(null);
    }
  };

  const totalPaginas = datos ? Math.max(1, Math.ceil(datos.total / FILAS_POR_PAGINA)) : 1;

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', marginBottom: 16 }}>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw size={15} />}
          isLoading={ocupado === 'sync' || estacion.sincronizando}
          onClick={() => void accion('sync', sincronizarAhora, 'Sincronización iniciada')}
        >
          Sincronizar ahora
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setHistorial(!historial);
            setPagina(0);
          }}
        >
          {historial ? 'Ver solo pendientes' : 'Ver historial'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          leftIcon={<ClipboardCopy size={15} />}
          isLoading={ocupado === 'diagnostico'}
          onClick={() =>
            void accion(
              'diagnostico',
              async () => {
                const d = await estacionService.diagnostico();
                const texto = [
                  `GymDesk ${d.version_app} · estación ${d.estacion ?? 'sin nombre'}`,
                  d.cola ? `Cola: ${d.cola.por_enviar} por subir, ${d.cola.con_error} con error, ${d.cola.por_revisar} por revisar` : '',
                  d.carpeta_registro ? `Registro: ${d.carpeta_registro}` : '',
                  '',
                  ...d.registro,
                ].join('\n');
                await navigator.clipboard.writeText(texto);
              },
              'Diagnóstico copiado: pégalo en el mensaje a soporte',
            )
          }
        >
          Copiar diagnóstico
        </Button>
        <Button variant="ghost" size="sm" leftIcon={<X size={15} />} onClick={onCerrar}>
          Cerrar
        </Button>
      </div>

      <p className="form-hint" style={{ marginTop: 0, marginBottom: 14 }}>
        Lo que haces aquí se guarda en este equipo y sube solo al servidor. Nada se borra.
      </p>

      {con_error > 0 && (
        <MensajeFijo tono="error" style={{ marginBottom: 14 }}>
          {con_error === 1 ? 'Hay 1 operación que el servidor no aceptó.' : `Hay ${con_error} operaciones que el servidor no aceptó.`}{' '}
          Siguen guardadas en este equipo. Avisa a soporte; después de actualizar GymDesk puedes reintentarlas.
        </MensajeFijo>
      )}
      {error && <MensajeError>{error}</MensajeError>}

      {!datos && !error && <div className="skeleton" style={{ height: 180, borderRadius: 'var(--radius-lg)' }} aria-busy="true" />}

      {datos && datos.items.length === 0 && (
        <Card>
          <div className="empty-state">
            <div className="empty-state-icon">
              <CheckCircle2 size={22} color="var(--success)" />
            </div>
            <div className="empty-state-title">{historial ? 'Sin historial todavía' : 'Todo está al día'}</div>
            <p className="empty-state-text">
              {historial ? 'Esta estación aún no ha registrado nada.' : 'No hay nada pendiente por subir.'}
            </p>
          </div>
        </Card>
      )}

      {datos && datos.items.length > 0 && (
        <Card>
          <Table<ItemCola>
            columns={[
              {
                header: 'Fecha',
                width: '170px',
                render: (item) => <span style={{ whiteSpace: 'nowrap' }}>{formatFechaHora(item.ocurrida_en)}</span>,
              },
              {
                header: 'Qué',
                render: (item) => (item.accion && ACCION[item.accion]) ?? item.accion ?? TIPO[item.tipo] ?? item.tipo,
              },
              { header: 'Quién', accessor: (item) => item.staff_nombre ?? '—' },
              {
                header: 'Estado',
                width: '140px',
                render: (item) =>
                  item.estado === 'pendiente_revision' && item.resolucion ? (
                    <Badge variant={item.resolucion === 'anular' ? 'danger' : 'success'}>{RESUELTA[item.resolucion] ?? 'Revisada'}</Badge>
                  ) : (
                    <Badge variant={ESTADO[item.estado].variante}>{ESTADO[item.estado].texto}</Badge>
                  ),
              },
              {
                header: 'Nota',
                render: (item) => <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>{nota(item)}</span>,
              },
              {
                header: '',
                width: '120px',
                align: 'right',
                render: (item) =>
                  item.estado === 'error' ? (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RotateCcw size={14} />}
                      isLoading={ocupado === item.id}
                      disabled={ocupado !== null}
                      onClick={() => void accion(item.id, () => estacionService.reintentarOperacion(item.id), 'Se volverá a enviar')}
                    >
                      Reintentar
                    </Button>
                  ) : null,
              },
            ]}
            data={datos.items}
            keyExtractor={(item) => item.id}
            pagination={{ currentPage: pagina + 1, totalPages: totalPaginas, onPageChange: (p) => setPagina(p - 1) }}
          />
        </Card>
      )}
    </div>
  );
};
