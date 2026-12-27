import React, { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';

/** Preferencia del menú lateral (abierto fijo o solo íconos) guardada en este navegador. */
const CLAVE_MENU_FIJO = 'gymdesk_sa_menu_fijo';

function leerMenuFijo(): boolean {
  try {
    return localStorage.getItem(CLAVE_MENU_FIJO) === '1';
  } catch {
    return false;
  }
}

export const AppLayout: React.FC = () => {
  // Móvil: el menú se abre como cajón. Escritorio: solo íconos, o fijo abierto.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [menuFijo, setMenuFijo] = useState<boolean>(leerMenuFijo);

  const alternarMenuFijo = () => {
    setMenuFijo((prev) => {
      const siguiente = !prev;
      try {
        localStorage.setItem(CLAVE_MENU_FIJO, siguiente ? '1' : '0');
      } catch {
        /* sin almacenamiento: la preferencia dura solo esta sesión */
      }
      return siguiente;
    });
  };

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--color-bg-canvas)' }}>
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} pinned={menuFijo} />

      <div
        style={
          {
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            transition: 'padding-left var(--transition-normal)',
            '--menu-ancho': menuFijo ? 'var(--sidebar-width)' : 'var(--sidebar-collapsed-width)',
          } as React.CSSProperties
        }
        className="app-main-content"
      >
        <Header
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          menuFijo={menuFijo}
          onToggleMenuFijo={alternarMenuFijo}
        />
        <main style={{ flex: 1 }}>
          <Outlet />
        </main>
      </div>

      <style>{`
        @media (min-width: 901px) {
          .app-main-content {
            padding-left: var(--menu-ancho);
          }
        }
      `}</style>
    </div>
  );
};
