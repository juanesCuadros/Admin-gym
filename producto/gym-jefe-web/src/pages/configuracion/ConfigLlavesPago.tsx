import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { llavesPagoService } from '../../api/facturacion.service';
import { myGymService } from '../../api/myGym.service';
import { ApiError, toApiError, urlDeImagen } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Input, Select } from '../../components/ui/Input';
import { Badge } from '../../components/ui/Badge';
import { ConfirmDialog, Modal } from '../../components/ui/Modal';
import { Cargando, ErrorCarga, MensajeFijo } from '../../components/estados/Estados';
import { NOMBRE_LLAVE } from '../../components/caja/OpcionesCobro';
import type { GuardarLlaveRequest, LlavePago, TipoLlave } from '../../types/facturacion.types';

const AYUDA: Record<TipoLlave, string> = {
  nequi: 'El celular de la cuenta Nequi del gimnasio (10 dígitos).',
  daviplata: 'El celular de la cuenta Daviplata del gimnasio (10 dígitos).',
  breb: 'La llave Bre-B: celular, número de documento, correo o una llave que empieza por @.',
  llave: 'Cualquier otra llave o cuenta a la que te pagan.',
};

/**
 * Llaves de pago del gimnasio (decisión 8): a dónde le pagan los socios. Se muestran al cobrar en caja y en la
 * estación, en el recibo y en el portal y la app del socio. Nunca en la landing pública.
 */
export const ConfigLlavesPago: React.FC = () => {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const puedeEditar = hasPermission('configuracion', 'editar');
  const [llaves, setLlaves] = useState<LlavePago[] | null>(null);
  const [metodos, setMetodos] = useState<string[]>([]);
  const [errorCarga, setErrorCarga] = useState<unknown>(null);
  const [editando, setEditando] = useState<(GuardarLlaveRequest & { id?: string }) | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [errorGuardar, setErrorGuardar] = useState<ApiError | null>(null);
  const [aBorrar, setABorrar] = useState<LlavePago | null>(null);
  const archivo = useRef<HTMLInputElement>(null);
  const [subiendoQr, setSubiendoQr] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const [l, info] = await Promise.all([llavesPagoService.listar(), myGymService.getInfo()]);
      setLlaves(l);
      setMetodos(info.metodos_pago ?? []);
      setErrorCarga(null);
    } catch (e) {
      setErrorCarga(e);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  if (errorCarga) return <ErrorCarga error={errorCarga} onReintentar={cargar} />;
  if (!llaves) return <Cargando filas={2} />;

  const nueva = (): GuardarLlaveRequest => {
    const nequi = metodos.find((m) => m.toLowerCase() === 'nequi');
    return { tipo: 'nequi', valor: '', titular: '', metodo: nequi ?? metodos[0] ?? '', orden: llaves.length, activa: true };
  };

  const guardar = async () => {
    if (!editando || guardando) return;
    setGuardando(true);
    setErrorGuardar(null);
    const { id, ...datos } = editando;
    try {
      if (id) await llavesPagoService.editar(id, { ...datos, titular: datos.titular || null });
      else await llavesPagoService.crear({ ...datos, titular: datos.titular || null });
      showToast('success', id ? 'Llave actualizada' : 'Llave agregada');
      setEditando(null);
      cargar();
    } catch (e) {
      setErrorGuardar(toApiError(e));
    } finally {
      setGuardando(false);
    }
  };

  const subirQr = async (llaveId: string, f: File | undefined) => {
    if (!f) return;
    setSubiendoQr(llaveId);
    try {
      await llavesPagoService.subirQr(llaveId, f);
      showToast('success', 'QR guardado');
      cargar();
    } catch (e) {
      showToast('error', 'No se guardó el QR', toApiError(e).message);
    } finally {
      setSubiendoQr(null);
    }
  };

  return (
    <Card style={{ maxWidth: 640 }}>
      <p style={{ marginTop: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
        Se muestran al cobrar cuando eliges su medio de pago, en el recibo y en el portal del socio. No es un enlace de
        pago: quien cobra confirma que el dinero llegó y registra el cobro con ese medio.
      </p>
      {llaves.length === 0 && <MensajeFijo tono="info">Todavía no hay llaves. Agrega la de Nequi del gimnasio.</MensajeFijo>}
      {llaves.map((l) => (
        <div key={l.id} className="llave-cobro" style={{ padding: '10px 0', borderBottom: '1px solid var(--border-color)' }}>
          {l.qr_url ? <img src={urlDeImagen(l.qr_url)} alt="QR" className="llave-cobro-qr" style={{ width: 56, height: 56 }} /> : null}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div>
              <strong>{NOMBRE_LLAVE[l.tipo]}</strong> · {l.valor} {!l.activa && <Badge variant="neutral">Inactiva</Badge>}
            </div>
            <div className="llave-cobro-titular">
              {l.titular ? `A nombre de ${l.titular} · ` : ''}se muestra con «{l.metodo}»
            </div>
          </div>
          {puedeEditar && (
            <div style={{ display: 'flex', gap: 4 }}>
              <Button size="sm" variant="ghost" aria-label="Subir QR" title="Subir QR" isLoading={subiendoQr === l.id}
                onClick={() => {
                  if (archivo.current) {
                    archivo.current.dataset.llave = l.id;
                    archivo.current.click();
                  }
                }}>
                <ImagePlus size={16} />
              </Button>
              <Button size="sm" variant="ghost" aria-label="Editar" onClick={() => {
                setErrorGuardar(null);
                setEditando({ id: l.id, tipo: l.tipo, valor: l.valor, titular: l.titular ?? '', metodo: l.metodo, orden: l.orden, activa: l.activa });
              }}>
                <Pencil size={16} />
              </Button>
              <Button size="sm" variant="ghost" aria-label="Quitar" onClick={() => setABorrar(l)}>
                <Trash2 size={16} />
              </Button>
            </div>
          )}
        </div>
      ))}
      <input ref={archivo} type="file" accept="image/png,image/jpeg,image/webp" hidden
        onChange={(e) => {
          subirQr(e.currentTarget.dataset.llave ?? '', e.target.files?.[0]);
          e.target.value = '';
        }} />
      {puedeEditar && (
        <Button variant="secondary" leftIcon={<Plus size={16} />} style={{ marginTop: 12 }} disabled={metodos.length === 0}
          onClick={() => {
            setErrorGuardar(null);
            setEditando(nueva());
          }}>
          Agregar llave
        </Button>
      )}
      {metodos.length === 0 && <p className="form-hint">Primero agrega los métodos de pago.</p>}

      <Modal
        isOpen={!!editando}
        onClose={() => !guardando && setEditando(null)}
        title={editando?.id ? 'Editar llave de pago' : 'Agregar llave de pago'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditando(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={guardar} isLoading={guardando} disabled={!editando?.valor.trim() || !editando?.metodo}>Guardar</Button>
          </>
        }
      >
        {editando && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Select label="Tipo" value={editando.tipo}
              onChange={(e) => setEditando({ ...editando, tipo: e.target.value as TipoLlave })}
              options={(Object.keys(NOMBRE_LLAVE) as TipoLlave[]).map((t) => ({ value: t, label: NOMBRE_LLAVE[t] }))} />
            <Input label="Llave" value={editando.valor} maxLength={80} hint={AYUDA[editando.tipo]}
              onChange={(e) => setEditando({ ...editando, valor: e.target.value })}
              error={errorGuardar?.codigo === 'LLAVE_INVALIDA' || errorGuardar?.codigo === 'LLAVE_REPETIDA' ? errorGuardar.message : undefined} />
            <Input label="A nombre de (opcional)" value={editando.titular ?? ''} maxLength={120}
              onChange={(e) => setEditando({ ...editando, titular: e.target.value })} />
            <Select label="Se muestra al cobrar con" value={editando.metodo}
              onChange={(e) => setEditando({ ...editando, metodo: e.target.value })}
              options={metodos.map((m) => ({ value: m, label: m }))} />
            <label className="checkbox-linea">
              <input type="checkbox" checked={editando.activa ?? true} onChange={(e) => setEditando({ ...editando, activa: e.target.checked })} />
              Activa
            </label>
            {errorGuardar && !['LLAVE_INVALIDA', 'LLAVE_REPETIDA'].includes(errorGuardar.codigo ?? '') && (
              <MensajeFijo tono="error">{errorGuardar.message}</MensajeFijo>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={!!aBorrar}
        onClose={() => setABorrar(null)}
        onConfirm={async () => {
          if (!aBorrar) return;
          try {
            await llavesPagoService.eliminar(aBorrar.id);
            showToast('success', 'Llave quitada');
            setABorrar(null);
            cargar();
          } catch (e) {
            showToast('error', 'No se quitó la llave', toApiError(e).message);
          }
        }}
        title="Quitar llave de pago"
        message={aBorrar ? `Dejará de mostrarse al cobrar y en el portal: ${NOMBRE_LLAVE[aBorrar.tipo]} ${aBorrar.valor}.` : ''}
        confirmText="Quitar"
        isDestructive
      />
    </Card>
  );
};
