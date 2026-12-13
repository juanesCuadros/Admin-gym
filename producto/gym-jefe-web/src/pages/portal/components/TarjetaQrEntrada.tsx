import React, { useEffect, useState } from 'react';
import { QrCode, RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { ApiError } from '../../../api/client';
import { leerQrGuardado, olvidarQrGuardado, portalService } from '../../../api/portal.service';
import { formatFechaNegocio, hoyBogota } from '../../../utils/fechasBogota';
import type { CredencialPortalResponse } from '../../../types/portal.types';

/**
 * QR de entrada del socio (E-44). La estación lo lee con el lector y comprueba la firma sin internet.
 *
 * Siempre se pide de nuevo al abrir el portal (si lo renovaron, llega el nuevo). Si no hay señal se muestra
 * el último guardado en el celular: la estación rechaza un QR reemplazado, así que guardar uno viejo no es riesgo.
 */
type Estado = 'cargando' | 'listo' | 'sin_membresia' | 'no_configurado' | 'error';

/** El SVG va como imagen, no como HTML: así el navegador nunca ejecuta nada que venga dentro. */
const srcDelSvg = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

interface Resultado {
  estado: Estado;
  credencial: CredencialPortalResponse | null;
  sinConexion: boolean;
  mensaje: string;
}

async function consultarQr(): Promise<Resultado> {
  try {
    return { estado: 'listo', credencial: await portalService.obtenerCredencial(), sinConexion: false, mensaje: '' };
  } catch (e) {
    const err = e instanceof ApiError ? e : null;
    if (err?.codigo === 'SIN_MEMBRESIA') {
      olvidarQrGuardado();
      return { estado: 'sin_membresia', credencial: null, sinConexion: false, mensaje: '' };
    }
    if (err?.codigo === 'QR_NO_CONFIGURADO') {
      return { estado: 'no_configurado', credencial: null, sinConexion: false, mensaje: '' };
    }
    // Sin señal (o el servidor no respondió): se muestra el último QR guardado, si hay.
    const guardado = leerQrGuardado();
    if (guardado) return { estado: 'listo', credencial: guardado, sinConexion: true, mensaje: '' };
    return { estado: 'error', credencial: null, sinConexion: false, mensaje: err?.message ?? 'No se pudo cargar tu QR.' };
  }
}

export const TarjetaQrEntrada: React.FC = () => {
  const [credencial, setCredencial] = useState<CredencialPortalResponse | null>(() => leerQrGuardado());
  const [estado, setEstado] = useState<Estado>('cargando');
  const [sinConexion, setSinConexion] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const [ampliado, setAmpliado] = useState(false);

  const aplicar = (r: Resultado) => {
    setCredencial(r.credencial);
    setSinConexion(r.sinConexion);
    setMensaje(r.mensaje);
    setEstado(r.estado);
  };

  useEffect(() => {
    let vigente = true;
    void consultarQr().then((r) => vigente && aplicar(r));
    return () => {
      vigente = false;
    };
  }, []);

  const reintentar = () => {
    setEstado('cargando');
    void consultarQr().then(aplicar);
  };

  useEffect(() => {
    if (!ampliado) return;
    const cerrar = (e: KeyboardEvent) => e.key === 'Escape' && setAmpliado(false);
    window.addEventListener('keydown', cerrar);
    return () => window.removeEventListener('keydown', cerrar);
  }, [ampliado]);

  const vencido = credencial ? credencial.vence < hoyBogota() : false;
  const mostrarQr = credencial && (estado === 'listo' || estado === 'cargando');

  return (
    <div className="card" style={{ padding: '20px 22px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <QrCode size={18} color="var(--primary)" />
        <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>Tu QR de entrada</h3>
      </div>

      {mostrarQr ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={() => setAmpliado(true)}
            aria-label="Ver el QR en pantalla completa"
            style={{ background: '#fff', border: 'none', borderRadius: 12, padding: 8, cursor: 'zoom-in' }}
          >
            <img src={srcDelSvg(credencial.svg)} alt="Código QR de entrada" width={220} height={220} />
          </button>
          <div style={{ fontSize: '0.88rem', color: vencido ? 'var(--danger)' : 'var(--text-secondary)', textAlign: 'center' }}>
            {vencido
              ? `Tu membresía venció el ${formatFechaNegocio(credencial.vence)}. Renuévala en recepción.`
              : `Válido hasta el ${formatFechaNegocio(credencial.vence)}`}
          </div>
          {sinConexion && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              <WifiOff size={14} /> Sin conexión: es el último QR guardado en este celular.
            </div>
          )}
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center' }}>
            Muéstralo en el lector de la recepción. Tócalo para verlo más grande.
          </div>
        </div>
      ) : estado === 'cargando' ? (
        <div style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>Cargando tu QR…</div>
      ) : estado === 'sin_membresia' ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
          Tu QR aparece cuando tengas una membresía. Acércate a la recepción del gimnasio.
        </div>
      ) : estado === 'no_configurado' ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
          El QR de entrada estará disponible pronto. Mientras tanto, ingresa como siempre en recepción.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
          <div style={{ color: 'var(--danger)', fontSize: '0.9rem' }}>{mensaje}</div>
          <Button variant="outline" size="sm" onClick={reintentar}>
            <RefreshCw size={14} /> Reintentar
          </Button>
        </div>
      )}

      {ampliado && credencial && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="QR de entrada en pantalla completa"
          onClick={() => setAmpliado(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: '#fff',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
            padding: 16,
            cursor: 'zoom-out',
          }}
        >
          <img
            src={srcDelSvg(credencial.svg)}
            alt="Código QR de entrada"
            style={{ width: 'min(90vw, 90vh)', height: 'min(90vw, 90vh)', maxWidth: 520, maxHeight: 520 }}
          />
          <div style={{ color: '#333', fontSize: '0.95rem' }}>
            Válido hasta el {formatFechaNegocio(credencial.vence)} · Toca para cerrar
          </div>
        </div>
      )}
    </div>
  );
};
