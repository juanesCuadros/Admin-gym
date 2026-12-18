import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PantallaCentrada } from './Piezas';

describe('PantallaCentrada', () => {
  it('usa el fondo y la tarjeta pública de la web (pantalla-publica / tarjeta-publica)', () => {
    const { container } = render(
      <PantallaCentrada titulo="Ingresa a la estación" subtitulo="Gimnasio Demo" pie="Versión 0.2.0">
        <p>contenido</p>
      </PantallaCentrada>,
    );
    expect(container.querySelector('main.pantalla-publica')).not.toBeNull();
    expect(container.querySelector('section.tarjeta-publica')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Ingresa a la estación');
    expect(screen.getByText('Gimnasio Demo')).toBeTruthy();
    expect(screen.getByText('contenido')).toBeTruthy();
    expect(screen.getByText('Versión 0.2.0')).toBeTruthy();
  });
});
