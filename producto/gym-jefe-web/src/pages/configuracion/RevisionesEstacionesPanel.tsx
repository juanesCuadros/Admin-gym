import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCheck, ClipboardCheck } from 'lucide-react';
import { revisionesService } from '../../api/revisiones.service';
import { toApiError } from '../../api/client';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { Select, Textarea } from '../../components/ui/Input';
import { Cargando, ErrorCarga, MensajeFijo, VacioInicial } from '../../components/estados/Estados';
import { FILAS_POR_PAGINA, formatFecha, formatFechaHora } from '../../utils/formato';
import type {
  EstadoRevision,
  ListadoRevisiones,
  MembresiaDestino,
  ResolucionRevision,
  Revision,
  TipoAjuste,
} from '../../types/revisiones.types';

const NOTA_MINIMA = 4;

const TIPO: Record<string, string> = {
  ingreso: 'Ingreso de cliente',
  cortesia: 'Ingreso de cortesía',
  auditoria_estacion: 'Sesión en la estación',
  turno_abrir: 'Apertura de caja',
  turno_cerrar: 'Cierre de caja',
  venta: 'Venta de mostrador',
  egreso: 'Egreso de caja',
  membresia_renovar: 'Renovación de membresía',
  membresia_vender: 'Venta de plan',
  huella_enrolar: 'Registro de huella',
};

/** Texto del botón, título del diálogo y explicación de cada resolución. */
const RESOLUCION: Record<ResolucionRevision, { boton: string; explicacion: string }> = {
  visto: {
    boton: 'Dar por visto',
    explicacion: 'Esto no cambia el registro: ya ocurrió. Solo deja constancia de que lo revisaste.',
  },
  aplicar: {
    boton: 'Aplicar',
    explicacion: 'Se queda tal como lo registró la estación. El dinero y el movimiento no cambian.',
  },
  ajustar: {
    boton: 'Ajustar',
    explicacion: 'Corrige la membresía según lo que elijas abajo. El dinero cobrado no cambia.',
  },
  anular: {
    boton: 'Anular con devolución',
    explicacion:
      'Anula el cobro y registra la devolución en tu turno de caja abierto en la web (a cada medio lo que se pagó con él). Si es una venta, el stock vuelve al inventario.',
  },
};

const AJUSTE: Record<TipoAjuste, string> = {
  fecha_estacion: 'Dejar la fecha que calculó la estación',
  mover_a_membresia: 'Pasar los días pagados a otra membresía vigente del cliente',
};

function nuevaClave(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `rev-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function textoResolucion(r: Revision): string {
  return r.resolucion ? RESOLUCION[r.resolucion].boton : 'Revisada';
}

/**
 * Lo que una estación registró sin red y el sistema marcó para que el Jefe lo mire (contrato E.5, §5.1).
 * Lo que no mueve dinero se da por visto; un cobro se aplica, se ajusta o se anula con devolución.
 */
export const RevisionesEstacionesPanel: React.FC<{ onPendientes: (n: number) => void }> = ({ onPendientes }) => {
  const { showToast } = useToast();
  const [estado, setEstado] = useState<EstadoRevision>('pendiente_revision');
  const [pagina, setPagina] = useState(0);
  const [datos, setDatos] = useState<ListadoRevisiones | null>(null);
  const [errorCarga, setErrorCarga] = useState<unknown>(null);

  const [aRevisar, setARevisar] = useState<Revision | null>(null);
  const [resolucion, setResolucion] = useState<ResolucionRevision>('visto');
  const [tipoAjuste, setTipoAjuste] = useState<TipoAjuste | ''>('');
  const [destinos, setDestinos] = useState<MembresiaDestino[] | null>(null);
  const [destino, setDestino] = useState('');
  const [medioReembolso, setMedioReembolso] = useState<'' | 'efectivo' | 'otro'>('');
  const [nota, setNota] = useState('');
  const [errorNota, setErrorNota] = useState<string | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const enviandoRef = useRef(false);
  // Una clave por intento de resolver: un doble envío nunca resuelve (ni devuelve dinero) dos veces.
  const claveRef = useRef(nuevaClave());

  const cargar = useCallback(async () => {
    setErrorCarga(null);
    try {
      const r = await revisionesService.listar(estado, FILAS_POR_PAGINA, pagina * FILAS_POR_PAGINA);
      setDatos(r);
      onPendientes(r.pendientes);
    } catch (e) {
      setErrorCarga(e);
    }
  }, [estado, pagina, onPendientes]);

  useEffect(() => {
    setDatos(null);
    void cargar();
  }, [cargar]);

  const abrir = (r: Revision, res: ResolucionRevision) => {
    setNota('');
    setErrorNota(null);
    setErrorEnvio(null);
    setResolucion(res);
    setTipoAjuste(res === 'ajustar' && r.ajustes_posibles.length === 1 ? r.ajustes_posibles[0] : '');
    setDestinos(null);
    setDestino('');
    setMedioReembolso('');
    claveRef.current = nuevaClave();
    setARevisar(r);
  };

  // Al elegir "pasar los días", se cargan las membresías vigentes del cliente.
  useEffect(() => {
    if (!aRevisar || resolucion !== 'ajustar' || tipoAjuste !== 'mover_a_membresia' || destinos !== null) return;
    revisionesService
      .destinos(aRevisar.id)
      .then((d) => {
        setDestinos(d);
        if (d.length > 0) setDestino(d[0].id);
      })
      .catch((e) => setErrorEnvio(toApiError(e).message));
  }, [aRevisar, resolucion, tipoAjuste, destinos]);

  const confirmar = async () => {
    if (!aRevisar) return;
    const limpia = nota.trim();
    if (limpia.length < NOTA_MINIMA) {
      setErrorNota(`Escribe una nota de al menos ${NOTA_MINIMA} letras.`);
      return;
    }
    if (resolucion === 'ajustar' && !tipoAjuste) {
      setErrorEnvio('Elige cómo ajustar.');
      return;
    }
    if (resolucion === 'ajustar' && tipoAjuste === 'mover_a_membresia' && !destino) {
      setErrorEnvio('El cliente no tiene otra membresía vigente que reciba los días.');
      return;
    }
    if (enviandoRef.current) return;
    enviandoRef.current = true;
    setEnviando(true);
    setErrorEnvio(null);
    try {
      await revisionesService.revisar(
        aRevisar.id,
        {
          resolucion,
          nota: limpia,
          ...(resolucion === 'ajustar' && tipoAjuste
            ? { ajuste: { tipo: tipoAjuste, ...(tipoAjuste === 'mover_a_membresia' ? { membresia_destino_id: destino } : {}) } }
            : {}),
          ...(resolucion === 'anular' && medioReembolso ? { tipo_medio_reembolso: medioReembolso } : {}),
        },
        claveRef.current,
      );
      showToast('success', 'Revisión cerrada', 'Quedó en el historial con tu nota.');
      setARevisar(null);
      await cargar();
    } catch (err) {
      const api = toApiError(err);
      // Otra sesión del Jefe ya la cerró: se recarga para mostrar lo real.
      if (api.codigo === 'REVISION_YA_REVISADA') {
        setARevisar(null);
        showToast('warning', 'Ya estaba revisada', api.message);
        await cargar();
      } else if (api.campos.nota) {
        setErrorNota(api.campos.nota);
      } else {
        // Falló sin cambiar nada (por ejemplo, sin turno abierto): el siguiente intento es una operación nueva.
        claveRef.current = nuevaClave();
        setErrorEnvio(api.message);
      }
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  };

  const totalPaginas = datos ? Math.max(1, Math.ceil(datos.total / FILAS_POR_PAGINA)) : 1;
  const pendientes = estado === 'pendiente_revision';
  const esVentaNoMixta = aRevisar?.entidad === 'ventas';

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {(['pendiente_revision', 'revisado'] as const).map((e) => (
          <Button
            key={e}
            size="sm"
            variant={estado === e ? 'primary' : 'outline'}
            onClick={() => {
              setEstado(e);
              setPagina(0);
            }}
          >
            {e === 'pendiente_revision' ? 'Pendientes' : 'Ya revisadas'}
          </Button>
        ))}
      </div>

      {errorCarga ? (
        <ErrorCarga error={errorCarga} onReintentar={cargar} />
      ) : !datos ? (
        <Cargando />
      ) : datos.items.length === 0 ? (
        <VacioInicial
          icono={<ClipboardCheck size={40} />}
          titulo={pendientes ? 'No hay nada por revisar' : 'Aún no has revisado nada'}
          descripcion={
            pendientes
              ? 'Aquí aparece lo que una estación registró sin internet y no coincide con el sistema: por ejemplo, un cobro con un precio viejo o alguien que entró con la membresía cancelada.'
              : 'Lo que revises queda aquí con tu nota.'
          }
        />
      ) : (
        <Card>
          <div className="table-responsive">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Cuándo ocurrió</th>
                  <th>Qué</th>
                  <th>Motivo</th>
                  <th>Estación</th>
                  <th>{pendientes ? '' : 'Revisión'}</th>
                </tr>
              </thead>
              <tbody>
                {datos.items.map((r) => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{formatFechaHora(r.ocurrida_en)}</td>
                    <td>
                      {TIPO[r.tipo_operacion] ?? r.tipo_operacion}
                      {r.registrado_por_nombre && (
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Registró {r.registrado_por_nombre}</div>
                      )}
                    </td>
                    <td style={{ maxWidth: 420 }}>{r.motivo}</td>
                    <td>
                      {r.estacion_nombre}
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Llegó el {formatFechaHora(r.recibida_en)}</div>
                    </td>
                    <td style={{ textAlign: pendientes ? 'right' : 'left' }}>
                      {r.estado_revision === 'pendiente_revision' ? (
                        r.resoluciones_posibles.length > 0 ? (
                          <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {r.resoluciones_posibles.map((res) => (
                              <Button
                                key={res}
                                variant={res === 'anular' ? 'danger' : 'outline'}
                                size="sm"
                                leftIcon={res === 'visto' || res === 'aplicar' ? <CheckCheck size={14} /> : undefined}
                                onClick={() => abrir(r, res)}
                              >
                                {RESOLUCION[res].boton}
                              </Button>
                            ))}
                          </span>
                        ) : (
                          <Badge variant="warning">Pendiente</Badge>
                        )
                      ) : (
                        <>
                          <Badge variant={r.resolucion === 'anular' ? 'danger' : 'success'}>{textoResolucion(r)}</Badge>
                          <div>{r.nota_revision}</div>
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            {r.revisado_por_nombre ?? 'Jefe'} · {formatFechaHora(r.revisado_en)}
                          </div>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {datos.total > FILAS_POR_PAGINA && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px' }}>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                {datos.total} registros · página {pagina + 1} de {totalPaginas}
              </span>
              <span style={{ display: 'flex', gap: 6 }}>
                <Button variant="outline" size="sm" disabled={pagina === 0} onClick={() => setPagina(pagina - 1)}>
                  Anterior
                </Button>
                <Button variant="outline" size="sm" disabled={pagina + 1 >= totalPaginas} onClick={() => setPagina(pagina + 1)}>
                  Siguiente
                </Button>
              </span>
            </div>
          )}
        </Card>
      )}

      <Modal
        isOpen={aRevisar !== null}
        onClose={enviando ? () => undefined : () => setARevisar(null)}
        title={RESOLUCION[resolucion].boton}
        maxWidth="520px"
        footer={
          <>
            <Button variant="outline" disabled={enviando} onClick={() => setARevisar(null)}>
              Cancelar
            </Button>
            <Button variant={resolucion === 'anular' ? 'danger' : 'primary'} isLoading={enviando} onClick={() => void confirmar()}>
              {RESOLUCION[resolucion].boton}
            </Button>
          </>
        }
      >
        {aRevisar && (
          <>
            <p style={{ margin: '0 0 6px', fontSize: '0.925rem', lineHeight: 1.5 }}>{aRevisar.motivo}</p>
            <p style={{ margin: '0 0 14px', fontSize: '0.85rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              {RESOLUCION[resolucion].explicacion} Se hace una sola vez.
            </p>
            {errorEnvio && (
              <MensajeFijo tono="error" style={{ marginBottom: 12 }}>
                {errorEnvio}
              </MensajeFijo>
            )}
            {resolucion === 'ajustar' && (
              <Select
                label="Cómo ajustar"
                value={tipoAjuste}
                disabled={enviando}
                onChange={(e) => {
                  setTipoAjuste(e.target.value as TipoAjuste | '');
                  setDestinos(null);
                  setDestino('');
                }}
                options={[
                  ...(aRevisar.ajustes_posibles.length > 1 ? [{ value: '', label: 'Elige una opción' }] : []),
                  ...aRevisar.ajustes_posibles.map((a) => ({ value: a, label: AJUSTE[a] })),
                ]}
              />
            )}
            {resolucion === 'ajustar' && tipoAjuste === 'mover_a_membresia' &&
              (destinos === null ? (
                <Cargando />
              ) : destinos.length === 0 ? (
                <MensajeFijo tono="error" style={{ marginBottom: 12 }}>
                  El cliente no tiene otra membresía vigente que reciba los días. Puedes aplicar o anular.
                </MensajeFijo>
              ) : (
                <Select
                  label="Membresía que recibe los días"
                  value={destino}
                  disabled={enviando}
                  onChange={(e) => setDestino(e.target.value)}
                  options={destinos.map((d) => ({
                    value: d.id,
                    label: `${d.plan_nombre} · vence el ${formatFecha(`${d.fecha_vencimiento}T12:00:00-05:00`)}`,
                  }))}
                />
              ))}
            {resolucion === 'anular' && esVentaNoMixta && (
              <Select
                label="Cómo se devuelve (si el pago no fue mixto)"
                value={medioReembolso}
                disabled={enviando}
                onChange={(e) => setMedioReembolso(e.target.value as '' | 'efectivo' | 'otro')}
                options={[
                  { value: '', label: 'Por el mismo medio con que pagó' },
                  { value: 'efectivo', label: 'En efectivo' },
                  { value: 'otro', label: 'Por otro medio (transferencia, Nequi…)' },
                ]}
              />
            )}
            <Textarea
              label="Nota"
              value={nota}
              maxLength={500}
              onChange={(e) => {
                setNota(e.target.value);
                setErrorNota(null);
              }}
              error={errorNota ?? undefined}
              disabled={enviando}
            />
          </>
        )}
      </Modal>
    </div>
  );
};
