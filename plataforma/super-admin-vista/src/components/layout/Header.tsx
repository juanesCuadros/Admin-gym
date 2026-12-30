import React, { useState } from 'react';
import { Menu, Sun, Moon, PanelLeft, Search } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTheme } from '@/hooks/useTheme';
import { IconButton } from '@/components/actions/IconButton';

export interface HeaderProps {
  /** Móvil: abre o cierra el cajón del menú. */
  onToggleSidebar: () => void;
  /** Escritorio: el menú lateral está fijo abierto. */
  menuFijo: boolean;
  onToggleMenuFijo: () => void;
}

/** Nombre de la sección según la ruta, para la miga de pan. */
const SECCIONES: { prefijo: string; nombre: string }[] = [
  { prefijo: '/gyms/new', nombre: 'Nuevo gimnasio' },
  { prefijo: '/gyms', nombre: 'Gimnasios' },
  { prefijo: '/plan-requests', nombre: 'Solicitudes de plan' },
  { prefijo: '/plans', nombre: 'Planes' },
  { prefijo: '/exercises', nombre: 'Catálogo global' },
  { prefijo: '/audit', nombre: 'Auditoría' },
  { prefijo: '/cambiar-password', nombre: 'Cambiar contraseña' },
];

function nombreSeccion(ruta: string): string {
  if (ruta === '/') return 'Dashboard';
  return SECCIONES.find((s) => ruta.startsWith(s.prefijo))?.nombre ?? 'Dashboard';
}

export const Header: React.FC<HeaderProps> = ({ onToggleSidebar, menuFijo, onToggleMenuFijo }) => {
  const { actualTheme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [busqueda, setBusqueda] = useState('');

  // Usa el filtro `?q=` que ya lee la lista de gimnasios.
  const buscar = (e: React.FormEvent) => {
    e.preventDefault();
    const q = busqueda.trim();
    navigate(q ? `/gyms?q=${encodeURIComponent(q)}` : '/gyms');
  };

  return (
    <header
      style={{
        height: 'var(--header-height)',
        backgroundColor: 'var(--glass-bg)',
        backdropFilter: 'var(--glass-filter)',
        WebkitBackdropFilter: 'var(--glass-filter)',
        borderBottom: '1px solid var(--color-border)',
        position: 'sticky',
        top: 0,
        zIndex: 800,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '0 var(--space-6)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
        <div className="mobile-menu-trigger">
          <IconButton icon={<Menu size={20} />} aria-label="Abrir menú" onClick={onToggleSidebar} />
        </div>
        <div className="desktop-pin-trigger">
          <IconButton
            icon={<PanelLeft size={18} strokeWidth={1.6} />}
            aria-label={menuFijo ? 'Contraer menú' : 'Fijar menú abierto'}
            title={menuFijo ? 'Contraer menú' : 'Fijar menú abierto'}
            aria-pressed={menuFijo}
            onClick={onToggleMenuFijo}
          />
        </div>
        <div
          style={{
            fontSize: 'var(--font-size-sm)',
            color: 'var(--color-text-tertiary)',
            whiteSpace: 'nowrap',
          }}
        >
          Plataforma{' '}
          <span style={{ color: 'var(--color-text-primary)', fontWeight: 'var(--font-weight-medium)' }}>
            / {nombreSeccion(pathname)}
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <form role="search" onSubmit={buscar} className="header-busqueda">
          <Search size={16} strokeWidth={1.6} color="var(--color-text-tertiary)" aria-hidden="true" />
          <label htmlFor="busqueda-global" className="sr-only-header">
            Buscar gimnasio
          </label>
          <input
            id="busqueda-global"
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar gimnasio o NIT"
          />
        </form>

        <IconButton
          icon={actualTheme === 'dark' ? <Sun size={18} strokeWidth={1.6} /> : <Moon size={18} strokeWidth={1.6} />}
          aria-label="Cambiar tema"
          size="md"
          onClick={toggleTheme}
        />
      </div>

      <style>{`
        .header-busqueda {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 280px;
          height: 40px;
          padding: 0 12px;
          box-sizing: border-box;
          border: 1px solid var(--color-border);
          border-radius: 10px;
          background-color: var(--color-bg-card);
        }
        .header-busqueda:focus-within {
          border-color: var(--color-action);
          box-shadow: 0 0 0 3px var(--color-action-focus);
        }
        .header-busqueda input {
          flex: 1;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          font-family: inherit;
          font-size: var(--font-size-sm);
          color: var(--color-text-primary);
        }
        .sr-only-header {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip: rect(0 0 0 0);
          white-space: nowrap;
        }
        @media (min-width: 901px) {
          .mobile-menu-trigger { display: none; }
        }
        @media (max-width: 900px) {
          .desktop-pin-trigger { display: none; }
        }
        @media (max-width: 640px) {
          .header-busqueda { display: none; }
        }
      `}</style>
    </header>
  );
};
