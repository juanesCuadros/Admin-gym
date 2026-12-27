import React, { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Building2,
  Dumbbell,
  ShieldCheck,
  Plus,
  Layers,
  Inbox,
  KeyRound,
  LogOut,
  X,
} from 'lucide-react';
import { IconButton } from '@/components/actions/IconButton';
import { useAuth } from '@/hooks/useAuth';

export interface SidebarProps {
  /** Móvil: el cajón está abierto. */
  isOpen: boolean;
  onClose: () => void;
  /** Escritorio: el menú queda abierto y empuja el contenido. */
  pinned: boolean;
}

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
}

const secciones: { titulo: string; items: NavItem[] }[] = [
  {
    titulo: 'Plataforma',
    items: [
      { to: '/', label: 'Dashboard', icon: <LayoutDashboard size={18} strokeWidth={1.6} /> },
      { to: '/gyms', label: 'Gimnasios', icon: <Building2 size={18} strokeWidth={1.6} /> },
      { to: '/plans', label: 'Planes', icon: <Layers size={18} strokeWidth={1.6} /> },
      { to: '/plan-requests', label: 'Solicitudes de plan', icon: <Inbox size={18} strokeWidth={1.6} /> },
    ],
  },
  {
    titulo: 'Contenido y control',
    items: [
      { to: '/exercises', label: 'Catálogo global', icon: <Dumbbell size={18} strokeWidth={1.6} /> },
      { to: '/audit', label: 'Auditoría', icon: <ShieldCheck size={18} strokeWidth={1.6} /> },
    ],
  },
];

/** Nombre visible de cada rol interno (superadmin, admin, soporte). */
const ROLES: Record<string, string> = { superadmin: 'Super Admin', admin: 'Administrador', soporte: 'Soporte' };

function iniciales(nombre?: string | null): string {
  if (!nombre) return 'SA';
  const partes = nombre.trim().split(/\s+/);
  return ((partes[0]?.[0] ?? '') + (partes[1]?.[0] ?? '')).toUpperCase() || 'SA';
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose, pinned }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [hover, setHover] = useState(false);
  const temporizador = useRef<number | null>(null);

  // Abre con un pequeño retraso: así no se despliega solo por cruzar el mouse hacia el contenido.
  const entrar = () => {
    if (temporizador.current) window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => setHover(true), 160);
  };
  const salir = () => {
    if (temporizador.current) window.clearTimeout(temporizador.current);
    temporizador.current = window.setTimeout(() => setHover(false), 80);
  };
  useEffect(
    () => () => {
      if (temporizador.current) window.clearTimeout(temporizador.current);
    },
    []
  );

  // En escritorio se ve completo si está fijo o con el mouse encima; si no, solo íconos.
  const expandido = pinned || hover;
  const flotando = hover && !pinned;

  return (
    <>
      {isOpen && <div onClick={onClose} className="mobile-backdrop sb-backdrop" />}

      <aside
        onMouseEnter={entrar}
        onMouseLeave={salir}
        aria-label="Navegación principal"
        className={`app-sidebar ${isOpen ? 'open' : ''} ${expandido ? 'expandido' : ''}`}
        style={{
          width: expandido ? 'var(--sidebar-width)' : 'var(--sidebar-collapsed-width)',
          boxShadow: flotando ? 'var(--shadow-lg)' : 'none',
        }}
      >
        {/* Marca */}
        <div className="sb-marca">
          <div className="sb-logo">
            <Dumbbell size={18} strokeWidth={1.8} />
          </div>
          <div className="sb-texto sb-marca-texto">
            <span className="sb-marca-nombre">GymDesk</span>
            <span className="sb-marca-rol">SUPER ADMIN</span>
          </div>
          <div className="mobile-close-btn" style={{ marginLeft: 'auto' }}>
            <IconButton icon={<X size={18} />} aria-label="Cerrar menú" size="sm" onClick={onClose} />
          </div>
        </div>

        {/* Acción principal */}
        <div style={{ padding: '16px 14px 4px' }}>
          <NavLink to="/gyms/new" onClick={onClose} className="sb-nuevo" aria-label="Nuevo gimnasio" title="Nuevo gimnasio">
            <Plus size={17} strokeWidth={1.8} color="var(--color-action)" />
            <span className="sb-texto">Nuevo gimnasio</span>
          </NavLink>
        </div>

        {/* Navegación */}
        <nav className="sb-nav">
          {secciones.map((sec) => (
            <div key={sec.titulo} className="sb-seccion">
              <div className="sb-texto sb-seccion-titulo">{sec.titulo}</div>
              <div className="sb-linea" />
              {sec.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  onClick={onClose}
                  title={item.label}
                  aria-label={item.label}
                  className={({ isActive }) => `sb-item ${isActive ? 'activo' : ''}`}
                >
                  <span className="sb-icono">{item.icon}</span>
                  <span className="sb-texto">{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        {/* Usuario */}
        {user && (
          <div className="sb-usuario">
            <div className="sb-avatar" title={`${user.nombre} · ${user.correo}`}>
              {iniciales(user.nombre)}
            </div>
            <div className="sb-texto sb-usuario-texto" title={user.correo}>
              <span className="sb-usuario-nombre">{user.nombre}</span>
              <span className="sb-usuario-correo">{ROLES[user.rol] ?? user.rol}</span>
            </div>
            <div className="sb-texto sb-usuario-acciones">
              <IconButton
                icon={<KeyRound size={16} strokeWidth={1.6} />}
                aria-label="Cambiar contraseña"
                title="Cambiar contraseña"
                size="sm"
                onClick={() => navigate('/cambiar-password')}
              />
              <IconButton
                icon={<LogOut size={16} strokeWidth={1.6} />}
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
                size="sm"
                onClick={logout}
              />
            </div>
          </div>
        )}
      </aside>

      <style>{`
        .sb-backdrop {
          position: fixed;
          inset: 0;
          background-color: var(--color-bg-overlay);
          backdrop-filter: blur(4px);
          z-index: 900;
        }
        .app-sidebar {
          height: 100vh;
          position: fixed;
          top: 0;
          left: 0;
          z-index: 950;
          background-color: var(--color-bg-card);
          border-right: 1px solid var(--color-border);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          white-space: nowrap;
          transition: width var(--transition-normal), box-shadow var(--transition-normal), transform var(--transition-normal);
        }
        .sb-marca {
          height: var(--header-height);
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 0 18px;
          border-bottom: 1px solid var(--color-border-subtle);
          flex-shrink: 0;
        }
        .sb-logo {
          flex: 0 0 36px;
          width: 36px;
          height: 36px;
          border-radius: 10px;
          background-color: var(--color-action);
          color: #FFFFFF;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .sb-marca-texto { flex-direction: column; gap: 2px; }
        .sb-marca-nombre {
          font-size: var(--font-size-md);
          font-weight: var(--font-weight-medium);
          color: var(--color-text-primary);
          line-height: 1.1;
        }
        .sb-marca-rol {
          font-size: 10.5px;
          letter-spacing: 0.12em;
          color: var(--color-text-tertiary);
        }
        .sb-nuevo {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          min-height: 42px;
          border-radius: 10px;
          border: 1px solid var(--color-border);
          background-color: var(--color-bg-card);
          color: var(--color-text-primary);
          font-size: var(--font-size-sm);
          font-weight: var(--font-weight-medium);
          transition: border-color var(--transition-fast), background-color var(--transition-fast);
        }
        .sb-nuevo:hover { border-color: var(--color-action); background-color: var(--color-action-light); }
        .sb-nav {
          flex: 1;
          overflow-y: auto;
          overflow-x: hidden;
          padding: 6px 14px;
        }
        .sb-seccion { display: flex; flex-direction: column; gap: 2px; padding-top: 12px; }
        .sb-seccion-titulo {
          font-size: 10.5px;
          letter-spacing: 0.12em;
          text-transform: uppercase;
          color: var(--color-text-tertiary);
          padding: 0 10px 8px;
        }
        .sb-linea { height: 1px; background-color: var(--color-border); margin: 2px 8px 8px; }
        .sb-item {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 9px 11px;
          border-radius: 10px;
          border: 1px solid transparent;
          font-size: 14px;
          font-weight: var(--font-weight-regular);
          color: var(--color-text-secondary);
          transition: background-color var(--transition-fast), color var(--transition-fast);
        }
        .sb-item:hover { background-color: var(--color-bg-subtle); color: var(--color-text-primary); }
        .sb-item.activo {
          background-color: var(--color-bg-card);
          border-color: var(--color-border);
          box-shadow: var(--shadow-xs);
          color: var(--color-text-primary);
          font-weight: var(--font-weight-medium);
        }
        .sb-item.activo .sb-icono { color: var(--color-action); }
        .sb-icono { flex: 0 0 18px; display: flex; }
        .sb-usuario {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 14px 16px;
          border-top: 1px solid var(--color-border-subtle);
          flex-shrink: 0;
        }
        .sb-avatar {
          flex: 0 0 36px;
          width: 36px;
          height: 36px;
          border-radius: var(--radius-full);
          background-color: var(--color-action-light);
          color: var(--color-action);
          font-size: var(--font-size-xs);
          font-weight: var(--font-weight-medium);
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .sb-usuario-texto { flex: 1; min-width: 0; flex-direction: column; gap: 1px; }
        .sb-usuario-nombre {
          font-size: var(--font-size-sm);
          font-weight: var(--font-weight-medium);
          color: var(--color-text-primary);
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sb-usuario-correo {
          font-size: var(--font-size-xs);
          color: var(--color-text-tertiary);
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sb-usuario-acciones { gap: 2px; }

        /* Cerrado: solo íconos. Las etiquetas se ocultan y aparece una línea entre secciones. */
        .app-sidebar:not(.expandido) .sb-texto { display: none; }
        .app-sidebar.expandido .sb-linea { display: none; }
        .app-sidebar.expandido .sb-marca-texto,
        .app-sidebar.expandido .sb-usuario-texto,
        .app-sidebar.expandido .sb-usuario-acciones { display: flex; }

        @media (max-width: 900px) {
          .app-sidebar {
            width: var(--sidebar-width) !important;
            transform: translateX(-100%);
          }
          .app-sidebar.open { transform: translateX(0); }
          .app-sidebar .sb-texto { display: inline !important; }
          .app-sidebar .sb-marca-texto,
          .app-sidebar .sb-usuario-texto,
          .app-sidebar .sb-usuario-acciones { display: flex !important; }
          .app-sidebar .sb-linea { display: none !important; }
          .mobile-close-btn { display: block; }
        }
        @media (min-width: 901px) {
          .mobile-backdrop { display: none !important; }
          .mobile-close-btn { display: none; }
        }
      `}</style>
    </>
  );
};
