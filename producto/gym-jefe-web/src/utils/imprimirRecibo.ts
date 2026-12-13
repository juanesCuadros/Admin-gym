import type { VentaResponseDto } from '../types/caja.types';
import type { FacturaResumen, LlavePago } from '../types/facturacion.types';
import { escapar } from './compartirRutina';
import { formatCOP, formatFechaHora } from './formato';

/** Abre el recibo de una venta en una ventana angosta y lanza la impresión del navegador. */
const NOMBRE_LLAVE: Record<string, string> = { nequi: 'Nequi', daviplata: 'Daviplata', breb: 'Bre-B', llave: 'Llave' };

/** Bloque de la factura electrónica para cualquier recibo impreso. */
export function htmlFactura(factura: FacturaResumen | null | undefined): string {
  if (!factura || factura.estado === 'cancelada') return '';
  if (factura.estado === 'aceptada') {
    return `<div class="fe"><strong>Factura electrónica ${escapar(factura.numero ?? '')}</strong>
      <p class="cufe">CUFE: ${escapar(factura.cufe ?? '')}</p>
      ${factura.qr_url ? `<p class="cufe">Consulta: ${escapar(factura.qr_url)}</p>` : ''}</div>`;
  }
  if (factura.estado === 'rechazada') return '<div class="fe">Factura electrónica no emitida: la revisa el administrador.</div>';
  return '<div class="fe">Factura electrónica en trámite.</div>';
}

/** Llaves de pago del gimnasio que corresponden a los medios del cobro. */
export function htmlLlaves(llaves: LlavePago[] | undefined, metodos: string[]): string {
  const elegidos = metodos.map((m) => m.trim().toLowerCase());
  const visibles = (llaves ?? []).filter((l) => l.activa && elegidos.includes(l.metodo.toLowerCase()));
  return visibles
    .map((l) => `<p>${escapar(NOMBRE_LLAVE[l.tipo] ?? l.tipo)}: <strong>${escapar(l.valor)}</strong>${l.titular ? ` · ${escapar(l.titular)}` : ''}</p>`)
    .join('');
}

export const ESTILO_FE = `.fe { margin-top: 12px; padding-top: 8px; border-top: 1px dashed #999; } .cufe { word-break: break-all; font-size: 11px; }`;

export function imprimirRecibo(venta: VentaResponseDto, gimnasio: string, cliente: string | null, llaves?: LlavePago[]): boolean {
  const ventana = window.open('', '_blank', 'width=420,height=640');
  if (!ventana) return false;
  const filas = venta.items
    .map(
      (it) => `<tr>
        <td>${it.cantidad} × ${escapar(it.descripcion)}</td>
        <td class="n">${escapar(formatCOP(it.subtotal))}</td>
      </tr>`
    )
    .join('');
  const cambio = Number(venta.cambio_devuelto ?? 0);
  const recibido = venta.valor_recibido;
  ventana.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8">
    <title>Recibo · ${escapar(gimnasio)}</title>
    <style>
      body { font-family: system-ui, sans-serif; color: #111; margin: 16px; font-size: 13px; }
      h1 { font-size: 17px; margin: 0 0 2px; }
      p { margin: 0 0 3px; color: #444; }
      table { width: 100%; border-collapse: collapse; margin: 12px 0; }
      td { padding: 4px 0; vertical-align: top; }
      .n { text-align: right; white-space: nowrap; padding-left: 10px; }
      .total td { border-top: 1px solid #111; font-weight: 700; font-size: 15px; padding-top: 8px; }
      ${ESTILO_FE}
    </style></head><body>
    <h1>${escapar(gimnasio)}</h1>
    <p>${escapar(formatFechaHora(venta.created_at))}</p>
    ${cliente ? `<p>Cliente: ${escapar(cliente)}</p>` : ''}
    <table><tbody>${filas}
      <tr class="total"><td>Total</td><td class="n">${escapar(formatCOP(venta.total))}</td></tr>
    </tbody></table>
    <p>Pago: ${escapar(
      venta.medios?.length ? venta.medios.map((m) => `${m.metodo} ${formatCOP(m.monto)}`).join(' + ') : venta.metodo
    )}</p>
    ${recibido !== null && recibido !== undefined ? `<p>Recibido: ${escapar(formatCOP(recibido))}</p>` : ''}
    ${cambio > 0 ? `<p>Cambio: ${escapar(formatCOP(cambio))}</p>` : ''}
    ${htmlLlaves(llaves, venta.medios?.length ? venta.medios.map((m) => m.metodo) : [venta.metodo])}
    ${htmlFactura(venta.factura)}
    </body></html>`);
  ventana.document.close();
  ventana.focus();
  ventana.print();
  return true;
}
