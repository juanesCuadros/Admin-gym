import React, { useCallback, useEffect, useState } from 'react';
import { FileCheck2, Save } from 'lucide-react';
import { facturacionService } from '../../api/facturacion.service';
import { ApiError, toApiError } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Input';
import { Badge } from '../../components/ui/Badge';
import { Cargando, Conflicto, ErrorCarga, MensajeFijo } from '../../components/estados/Estados';
import { formatFecha } from '../../utils/formato';
import type { EstadoFacturacion, TarifaIva, TipoItemFactura } from '../../types/facturacion.types';

const TIPOS: { id: TipoItemFactura; etiqueta: string }[] = [
  { id: 'membresia', etiqueta: 'Membresías' },
  { id: 'pase', etiqueta: 'Pases de día y de clase' },
  { id: 'producto', etiqueta: 'Productos' },
];
const TARIFAS = [
  { value: '', label: 'Sin configurar (no se factura)' },
  { value: '19', label: 'IVA 19 %' },
  { value: '5', label: 'IVA 5 %' },
  { value: 'excluido', label: 'Excluido de IVA' },
];

/**
 * Configuración · Facturación electrónica (docs/PLAN-LINEA-WEB-2026-12.md §0).
 * Las credenciales de Factus, el NIT, los rangos y la habilitación los carga GymDesk desde el Super-Admin: aquí
 * solo se ve su estado. El Jefe pone el IVA de cada tipo de ítem y el código DIAN de cada medio de pago, con los
 * valores que le dé su contador. No hay valores por defecto.
 */
export const ConfigFacturacionPage: React.FC = () => {
  const { isJefe } = useAuth();
  const { showToast } = useToast();
  const [estado, setEstado] = useState<EstadoFacturacion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState<unknown>(null);
  const [impuestos, setImpuestos] = useState<Record<TipoItemFactura, TarifaIva>>({ membresia: null, pase: null, producto: null });
  const [medios, setMedios] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState(false);
  const [errorGuardar, setErrorGuardar] = useState<ApiError | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const e = await facturacionService.estado();
      setEstado(e);
      setImpuestos(e.impuestos);
      setMedios(e.medios_dian);
      setErrorCarga(null);
      setErrorGuardar(null);
    } catch (e) {
      setErrorCarga(e);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  if (cargando && !estado) return <Cargando filas={6} />;
  if (errorCarga || !estado) return <ErrorCarga error={errorCarga} onReintentar={cargar} />;

  const cambiado =
    JSON.stringify(impuestos) !== JSON.stringify(estado.impuestos) || JSON.stringify(medios) !== JSON.stringify(estado.medios_dian);
  const codigos = Object.entries(estado.codigos_medio).map(([value, label]) => ({ value, label: `${value} · ${label}` }));

  const guardar = async () => {
    if (guardando || !cambiado) return;
    setGuardando(true);
    setErrorGuardar(null);
    try {
      const nuevo = await facturacionService.actualizarConfig({ version: estado.version, impuestos, medios_dian: medios });
      setEstado(nuevo);
      setImpuestos(nuevo.impuestos);
      setMedios(nuevo.medios_dian);
      showToast('success', 'Facturación guardada');
    } catch (e) {
      setErrorGuardar(toApiError(e));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Facturación electrónica</h1>
          <p className="page-subtitle">Factura de venta DIAN por Factus, solo cuando el cliente la pide</p>
        </div>
      </div>

      <Card style={{ maxWidth: 760, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <FileCheck2 size={20} aria-hidden />
          <strong>Estado</strong>
          {estado.activa ? (
            <Badge variant="success">Activa</Badge>
          ) : estado.habilitada ? (
            <Badge variant="warning">Falta configurar</Badge>
          ) : (
            <Badge variant="neutral">No habilitada</Badge>
          )}
          {estado.habilitada && <Badge variant="info">{estado.ambiente === 'produccion' ? 'Producción' : 'Pruebas'}</Badge>}
        </div>
        {estado.habilitada ? (
          <dl className="datos-lista">
            <dt>Facturador</dt>
            <dd>{estado.razon_social ?? '—'} {estado.nit ? `· NIT ${estado.nit}` : ''}</dd>
            <dt>Prefijo</dt>
            <dd>{estado.rango_prefijo ?? '—'}</dd>
            <dt>Resolución vigente hasta</dt>
            <dd>{estado.resolucion_vence ? formatFecha(estado.resolucion_vence) : '—'}</dd>
          </dl>
        ) : (
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            GymDesk hace el trámite con Factus a nombre de tu gimnasio y la habilita. Escríbenos para empezar.
          </p>
        )}
        {estado.faltantes.length > 0 && estado.habilitada && (
          <MensajeFijo tono="advertencia" titulo="Para facturar falta" style={{ marginTop: 12 }}>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {estado.faltantes.map((f, i) => (
                <li key={`${f.codigo}-${i}`}>{f.mensaje}</li>
              ))}
            </ul>
          </MensajeFijo>
        )}
      </Card>

      <Card style={{ maxWidth: 760 }}>
        <h2 style={{ fontSize: '1rem', margin: '0 0 4px' }}>IVA por tipo de ítem</h2>
        <p style={{ margin: '0 0 12px', fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
          Los precios del gimnasio ya incluyen el impuesto. Pon lo que diga tu contador: un tipo sin configurar no se puede facturar.
        </p>
        {!isJefe && (
          <MensajeFijo tono="info" style={{ marginBottom: 12 }}>
            Solo el Jefe cambia esta configuración.
          </MensajeFijo>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          {TIPOS.map((t) => (
            <Select
              key={t.id}
              id={`iva-${t.id}`}
              label={t.etiqueta}
              value={impuestos[t.id] ?? ''}
              disabled={!isJefe || guardando}
              onChange={(e) => setImpuestos({ ...impuestos, [t.id]: (e.target.value || null) as TarifaIva })}
              options={TARIFAS}
            />
          ))}
        </div>

        <h2 style={{ fontSize: '1rem', margin: '20px 0 4px' }}>Código DIAN de cada medio de pago</h2>
        <p style={{ margin: '0 0 12px', fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)' }}>
          Es obligatorio para activar la facturación. Los medios salen de Configuración → Métodos de pago.
        </p>
        {estado.metodos_pago.length === 0 ? (
          <MensajeFijo tono="info">Primero agrega los métodos de pago del gimnasio.</MensajeFijo>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {estado.metodos_pago.map((m) => (
              <Select
                key={m}
                id={`medio-${m}`}
                label={m}
                value={medios[m] ?? ''}
                disabled={!isJefe || guardando}
                onChange={(e) => {
                  const nuevo = { ...medios };
                  if (e.target.value) nuevo[m] = e.target.value;
                  else delete nuevo[m];
                  setMedios(nuevo);
                }}
                options={[{ value: '', label: 'Sin código' }, ...codigos]}
                error={medios[m] ? undefined : 'Falta el código'}
              />
            ))}
          </div>
        )}

        {errorGuardar &&
          (errorGuardar.tipo === 'conflicto' ? (
            <div style={{ marginTop: 12 }}>
              <Conflicto onRecargar={cargar} />
            </div>
          ) : (
            <MensajeFijo tono="error" titulo="No se guardó" style={{ marginTop: 12 }}>
              {errorGuardar.message}
            </MensajeFijo>
          ))}

        {isJefe && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <Button
              variant="secondary"
              disabled={!cambiado || guardando}
              onClick={() => {
                setImpuestos(estado.impuestos);
                setMedios(estado.medios_dian);
              }}
            >
              Descartar
            </Button>
            <Button variant="primary" leftIcon={<Save size={16} />} isLoading={guardando} disabled={!cambiado} onClick={guardar}>
              Guardar
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
};
