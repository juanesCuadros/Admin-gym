import React, { useCallback, useEffect, useState } from 'react';
import { UserCheck } from 'lucide-react';
import { useToast } from '@web/contexts/ToastContext';
import { Button } from '@web/components/ui/Button';
import { Card } from '@web/components/ui/Card';
import { EstadoDeportistaBadge } from '@web/components/ui/EstadoDeportistaBadge';
import { formatCOP, formatDocumento, formatFecha } from '@web/utils/formato';
import { ingresoService } from '../api/ingreso.service';
import { MensajeError } from '../components/Piezas';
import { ReciboModal, reciboDeMembresia, reciboDeVenta, type DatosRecibo } from '../components/Recibo';
import { useSesion } from '../contexts/SesionContext';
import type { ClienteEvaluado } from '../types/ingreso.types';
import { CajaSinTurno, Mostrador, useCaja } from './CajaPanel';
import { MembresiasCaja } from './MembresiasCaja';

const fecha = (dia: string) => formatFecha(`${dia}T12:00:00-05:00`);

/** Referencia estable: una función nueva en cada render volvería a cargar al cliente sin fin. */
const nada = () => undefined;

/**
 * Membresías: a la izquierda los clientes por cobrar (vencidos, en gracia, por vencer y sin plan); a la derecha
 * el cobro: renovar o vender un plan. Con o sin red. Exige la caja de hoy.
 */
export const MembresiasPage: React.FC<{
  clienteInicial: string | null;
  onClienteUsado: () => void;
}> = ({ clienteInicial, onClienteUsado }) => {
  const { showToast } = useToast();
  const { estado, errorCarga, cargar } = useCaja();
  const [porCobrar, setPorCobrar] = useState<ClienteEvaluado[]>([]);
  const [elegido, setElegido] = useState<string | null>(clienteInicial);
  const [foco, setFoco] = useState(0);
  const [recibo, setRecibo] = useState<DatosRecibo | null>(null);
  const { estacion: est, sesion } = useSesion();

  const cargarLista = useCallback(async () => {
    try {
      setPorCobrar((await ingresoService.listar('', 'por_cobrar', 100)).items);
    } catch {
      setPorCobrar([]);
    }
  }, []);
  useEffect(() => { void cargarLista(); }, [cargarLista]);
  useEffect(() => {
    if (clienteInicial) {
      setElegido(clienteInicial);
      onClienteUsado();
    }
  }, [clienteInicial, onClienteUsado]);

  const cabecera = (
    <div className="page-header">
      <div>
        <h1 className="page-title">Membresías</h1>
        <p className="page-subtitle">Asigna planes, congela, cambia o cancela membresías</p>
      </div>
      {estado?.turno && (
        <div className="page-actions">
          <Button variant="primary" leftIcon={<UserCheck size={16} />} onClick={() => setFoco((n) => n + 1)}>
            Asignar plan
          </Button>
        </div>
      )}
    </div>
  );

  if (errorCarga) return <MensajeError>{errorCarga}</MensajeError>;
  if (!estado) return <div className="skeleton" style={{ height: 220 }} />;
  if (!estado.turno) {
    return (
      <div>
        {cabecera}
        <CajaSinTurno estado={estado} onReintentar={() => void cargar()} />
      </div>
    );
  }

  return (
    <div>
      {cabecera}
      <div className="gd-dos-columnas">
        <Card title={`Por cobrar (${porCobrar.length})`} subtitle="Vencidos, en gracia, por vencer y sin plan">
          {porCobrar.length === 0 ? (
            <p className="texto-vacio">Nadie vencido ni por vencer.</p>
          ) : (
            <div className="gd-lista-cobrar">
              <ul>
                {porCobrar.map((c) => (
                  <li key={c.id}>
                    <button type="button" className={elegido === c.id ? 'activa' : ''} onClick={() => setElegido(c.id)}>
                      <span className="gd-lista-nombre">{c.nombre}</span>
                      <span className="gd-lista-detalle">
                        {formatDocumento(c.tipo_documento, c.documento)}
                        {c.fecha_vencimiento ? ` · ${c.plan_nombre ?? ''} ${fecha(c.fecha_vencimiento)}` : ' · sin plan'}
                      </span>
                      <EstadoDeportistaBadge estado={c.estado} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        <div>
          <MembresiasCaja
            mostrador={estado.mostrador}
            clienteInicial={elegido}
            foco={foco}
            onClienteInicialUsado={nada}
            onCobrado={(c) => {
              showToast('success', c.tipo === 'renovacion' ? 'Membresía renovada' : 'Plan vendido',
                `${c.deportista_nombre} · ${c.plan_nombre} hasta el ${fecha(c.fecha_vencimiento_nueva)}${c.cambio ? ` · cambio ${formatCOP(c.cambio)}` : ''}`);
              setElegido(null);
              setRecibo(reciboDeMembresia(c, estado.mostrador.llaves_pago));
              void cargar();
              void cargarLista();
            }}
          />
          <ReciboModal recibo={recibo} gimnasio={est?.gimnasio_nombre ?? 'GymDesk'} atendio={sesion?.usuario?.nombre ?? ''} onCerrar={() => setRecibo(null)} />
        </div>
      </div>
    </div>
  );
};

/** Ventas: punto de venta de productos y pases. Exige la caja de hoy. */
export const VentasPage: React.FC<{ clienteInicial: string | null; onClienteUsado: () => void }> = ({
  clienteInicial,
  onClienteUsado,
}) => {
  const { showToast } = useToast();
  const { estado, errorCarga, cargar } = useCaja();
  const [cliente, setCliente] = useState<ClienteEvaluado | null>(null);
  const [recibo, setRecibo] = useState<DatosRecibo | null>(null);
  const { estacion: est, sesion } = useSesion();
  useEffect(() => {
    if (!clienteInicial) return;
    ingresoService.ficha(clienteInicial).then((f) => setCliente(f.cliente)).catch(() => setCliente(null));
    onClienteUsado();
  }, [clienteInicial, onClienteUsado]);

  if (errorCarga) return <MensajeError>{errorCarga}</MensajeError>;
  if (!estado) return <div className="skeleton" style={{ height: 220 }} />;
  if (!estado.turno) {
    return (
      <div>
        <div className="page-header">
          <div>
            <h1 className="page-title">Punto de venta</h1>
            <p className="page-subtitle">Venta de productos y pases. Para cobrar, la caja debe estar abierta</p>
          </div>
        </div>
        <CajaSinTurno estado={estado} onReintentar={() => void cargar()} />
      </div>
    );
  }
  return (
    <div>
      <Mostrador
        mostrador={estado.mostrador}
        clienteInicial={cliente}
        onVendida={(v) => {
          showToast('success', 'Venta registrada', v.cambio ? `Total ${formatCOP(v.total)} · cambio ${formatCOP(v.cambio)}` : `Total ${formatCOP(v.total)}`);
          setCliente(null);
          setRecibo(reciboDeVenta(v, estado.mostrador.llaves_pago));
          void cargar();
        }}
      />
      <ReciboModal recibo={recibo} gimnasio={est?.gimnasio_nombre ?? 'GymDesk'} atendio={sesion?.usuario?.nombre ?? ''} onCerrar={() => setRecibo(null)} />
    </div>
  );
};
