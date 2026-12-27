import React, { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';

export interface RowMenuItem {
  label: string;
  onClick: () => void;
  /** Acción que quita o apaga algo: se muestra en rojo. */
  destructive?: boolean;
}

export interface RowMenuProps {
  items: RowMenuItem[];
  /** Nombre de la fila, para el lector de pantalla ("Más acciones de Mensual"). */
  etiqueta?: string;
}

/** Menú "⋯" para las acciones secundarias de una fila de tabla. No dispara el clic de la fila. */
export const RowMenu: React.FC<RowMenuProps> = ({ items, etiqueta }) => {
  const [abierto, setAbierto] = useState(false);
  const [posicion, setPosicion] = useState<React.CSSProperties>({});
  const ref = useRef<HTMLDivElement | null>(null);
  const botonRef = useRef<HTMLButtonElement | null>(null);

  /** La lista va en posición fija para que la tabla (con overflow oculto) no la recorte. */
  const abrir = () => {
    const r = botonRef.current?.getBoundingClientRect();
    if (r) {
      const derecha = window.innerWidth - r.right;
      const cabeAbajo = r.bottom + 48 * items.length + 16 < window.innerHeight;
      setPosicion(
        cabeAbajo ? { top: r.bottom + 4, right: derecha } : { bottom: window.innerHeight - r.top + 4, right: derecha }
      );
    }
    setAbierto(true);
  };

  useEffect(() => {
    if (!abierto) return;
    const cerrarFuera = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false);
    };
    const cerrarEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAbierto(false);
    };
    const cerrar = () => setAbierto(false);
    document.addEventListener('mousedown', cerrarFuera);
    document.addEventListener('keydown', cerrarEsc);
    window.addEventListener('scroll', cerrar, true);
    window.addEventListener('resize', cerrar);
    return () => {
      document.removeEventListener('mousedown', cerrarFuera);
      document.removeEventListener('keydown', cerrarEsc);
      window.removeEventListener('scroll', cerrar, true);
      window.removeEventListener('resize', cerrar);
    };
  }, [abierto]);

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex' }} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label={etiqueta ? `Más acciones de ${etiqueta}` : 'Más acciones'}
        aria-haspopup="menu"
        aria-expanded={abierto}
        ref={botonRef}
        onClick={() => (abierto ? setAbierto(false) : abrir())}
        className="row-menu-boton"
      >
        <MoreHorizontal size={17} strokeWidth={1.6} />
      </button>

      {abierto && (
        <div role="menu" className="row-menu-lista" style={posicion}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setAbierto(false);
                item.onClick();
              }}
              className="row-menu-item"
              style={{ color: item.destructive ? 'var(--color-error)' : 'var(--color-text-primary)' }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      <style>{`
        .row-menu-boton {
          width: 34px;
          height: 34px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: 1px solid transparent;
          border-radius: var(--radius-sm);
          background: transparent;
          color: var(--color-text-tertiary);
          cursor: pointer;
        }
        .row-menu-boton:hover,
        .row-menu-boton[aria-expanded='true'] {
          background-color: var(--color-bg-subtle);
          color: var(--color-text-primary);
        }
        .row-menu-lista {
          position: fixed;
          z-index: 1000;
          min-width: 170px;
          padding: 4px;
          display: flex;
          flex-direction: column;
          background-color: var(--color-bg-card);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          box-shadow: var(--shadow-lg);
        }
        .row-menu-item {
          text-align: left;
          padding: 9px 12px;
          border: none;
          border-radius: var(--radius-sm);
          background: transparent;
          font-family: inherit;
          font-size: var(--font-size-sm);
          cursor: pointer;
        }
        .row-menu-item:hover { background-color: var(--color-bg-subtle); }
      `}</style>
    </div>
  );
};
