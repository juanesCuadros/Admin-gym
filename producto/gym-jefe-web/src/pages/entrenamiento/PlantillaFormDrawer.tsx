import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, Layers } from 'lucide-react';
import { entrenamientoService } from '../../api/entrenamiento.service';
import { parseApiError } from '../../api/client';
import { useToast } from '../../contexts/ToastContext';
import { Drawer } from '../../components/ui/Drawer';
import { Button } from '../../components/ui/Button';
import { Input, Textarea } from '../../components/ui/Input';
import { ImagenEjercicio } from '../../components/ui/ImagenEjercicio';
import { EjercicioResponse, RutinaItemInput, RutinaPlantillaResponse } from '../../types/entrenamiento.types';
import { textoReal } from '../../utils/formato';

/**
 * Formulario «Nueva plantilla» (RF-29).
 * Se eligen ejercicios del catálogo de la sede (globales y propios activos) y para cada uno las series,
 * repeticiones, peso sugerido y descanso. El orden de la lista es el orden de la rutina.
 * Usa POST /entrenamiento/plantillas, que ya existe en la API.
 */

interface FilaPlantilla {
  /** Clave local para React (no se envía). */
  clave: number;
  ejercicio_id: string;
  series: string;
  reps: string;
  peso_sugerido: string;
  descanso_seg: string;
}

const DESCANSOS = [
  { value: '', label: 'Sin indicar' },
  { value: '30', label: '30 s' },
  { value: '45', label: '45 s' },
  { value: '60', label: '1 min' },
  { value: '90', label: '1 min 30 s' },
  { value: '120', label: '2 min' },
  { value: '180', label: '3 min' },
];

let siguienteClave = 1;
const filaVacia = (ejercicio_id = ''): FilaPlantilla => ({
  clave: siguienteClave++,
  ejercicio_id,
  series: '3',
  reps: '10-12',
  peso_sugerido: '',
  descanso_seg: '60',
});

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** Se llama con la plantilla creada, para refrescar la lista o asignarla enseguida. */
  onCreada: (plantilla: RutinaPlantillaResponse) => void;
}

export const PlantillaFormDrawer: React.FC<Props> = ({ isOpen, onClose, onCreada }) => {
  const { showToast } = useToast();
  const [catalogo, setCatalogo] = useState<EjercicioResponse[]>([]);
  const [cargandoCatalogo, setCargandoCatalogo] = useState(false);
  const [nombre, setNombre] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [filas, setFilas] = useState<FilaPlantilla[]>([]);
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState(false);

  // Al abrir: formulario limpio y catálogo completo de la sede.
  useEffect(() => {
    if (!isOpen) return;
    setNombre('');
    setDescripcion('');
    setErrores({});
    setFilas([filaVacia()]);
    let vigente = true;
    setCargandoCatalogo(true);
    entrenamientoService
      .getTodosLosEjercicios()
      .then((lista) => {
        if (!vigente) return;
        const ordenada = [...lista].sort((a, b) => a.nombre_es.localeCompare(b.nombre_es, 'es'));
        setCatalogo(ordenada);
      })
      .catch((err) => showToast('error', 'No se pudo cargar el catálogo', parseApiError(err)))
      .finally(() => vigente && setCargandoCatalogo(false));
    return () => {
      vigente = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Ejercicios agrupados por grupo muscular para el selector.
  const grupos = useMemo(() => {
    const mapa = new Map<string, EjercicioResponse[]>();
    for (const e of catalogo) {
      const g = textoReal(e.grupo_muscular) || 'Otros';
      if (!mapa.has(g)) mapa.set(g, []);
      mapa.get(g)!.push(e);
    }
    return [...mapa.entries()].sort(([a], [b]) => a.localeCompare(b, 'es'));
  }, [catalogo]);

  const porId = useMemo(() => new Map(catalogo.map((e) => [e.id, e])), [catalogo]);

  const cambiarFila = (clave: number, campo: keyof FilaPlantilla, valor: string) =>
    setFilas((prev) => prev.map((f) => (f.clave === clave ? { ...f, [campo]: valor } : f)));

  const mover = (indice: number, delta: number) =>
    setFilas((prev) => {
      const destino = indice + delta;
      if (destino < 0 || destino >= prev.length) return prev;
      const copia = [...prev];
      [copia[indice], copia[destino]] = [copia[destino], copia[indice]];
      return copia;
    });

  const quitar = (clave: number) => setFilas((prev) => (prev.length > 1 ? prev.filter((f) => f.clave !== clave) : prev));

  const validar = (): RutinaItemInput[] | null => {
    const e: Record<string, string> = {};
    if (nombre.trim().length < 2) e.nombre = 'Escribe un nombre de al menos 2 letras.';
    const items: RutinaItemInput[] = [];
    filas.forEach((f, i) => {
      if (!f.ejercicio_id) {
        e[`fila-${f.clave}`] = 'Elige un ejercicio.';
        return;
      }
      const series = f.series.trim() ? Number(f.series) : undefined;
      if (series !== undefined && (!Number.isInteger(series) || series < 1 || series > 50)) {
        e[`fila-${f.clave}`] = 'Las series deben ser un número entre 1 y 50.';
        return;
      }
      items.push({
        ejercicio_id: f.ejercicio_id,
        orden: i + 1,
        series,
        reps: textoReal(f.reps) ?? undefined,
        peso_sugerido: textoReal(f.peso_sugerido) ?? undefined,
        descanso_seg: f.descanso_seg ? Number(f.descanso_seg) : undefined,
      });
    });
    if (items.length === 0 && !Object.keys(e).some((k) => k.startsWith('fila-'))) e.filas = 'Agrega al menos un ejercicio.';
    setErrores(e);
    return Object.keys(e).length === 0 ? items : null;
  };

  const guardar = async () => {
    const items = validar();
    if (!items) return;
    setGuardando(true);
    try {
      const creada = await entrenamientoService.crearPlantilla({
        nombre: nombre.trim(),
        descripcion: textoReal(descripcion) ?? undefined,
        items,
      });
      showToast('success', 'Plantilla creada', `«${creada.nombre}» quedó lista para asignar.`);
      onCreada(creada);
    } catch (err) {
      showToast('error', 'No se pudo crear la plantilla', parseApiError(err));
    } finally {
      setGuardando(false);
    }
  };

  const totalSeries = filas.reduce((acc, f) => acc + (Number(f.series) || 0), 0);

  return (
    <Drawer
      isOpen={isOpen}
      onClose={onClose}
      title="Nueva plantilla"
      subtitle="Arma la rutina una vez y asígnala a los deportistas que quieras."
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={guardando}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={guardar} isLoading={guardando} leftIcon={<Layers size={16} />}>
            Crear plantilla
          </Button>
        </>
      }
    >
      <Input
        label="Nombre de la plantilla *"
        placeholder="Ej. Fuerza · tren superior"
        value={nombre}
        onChange={(e) => setNombre(e.target.value)}
        error={errores.nombre}
        maxLength={150}
      />
      <Textarea
        label="Descripción u objetivo"
        placeholder="Ej. 3 días por semana, enfocada en ganar fuerza."
        value={descripcion}
        onChange={(e) => setDescripcion(e.target.value)}
        rows={2}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', margin: '18px 0 10px' }}>
        <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>Ejercicios</h3>
        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          {filas.length} {filas.length === 1 ? 'ejercicio' : 'ejercicios'}
          {totalSeries > 0 ? ` · ${totalSeries} series` : ''}
        </span>
      </div>

      {cargandoCatalogo ? (
        <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>Cargando el catálogo de ejercicios…</p>
      ) : catalogo.length === 0 ? (
        <p style={{ fontSize: '0.875rem', color: 'var(--text-muted)' }}>
          No hay ejercicios activos en la sede. Crea uno con «Nuevo ejercicio» o actívalos en el catálogo.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filas.map((f, i) => {
            const ej = porId.get(f.ejercicio_id);
            const error = errores[`fila-${f.clave}`];
            return (
              <div
                key={f.clave}
                style={{
                  border: `1px solid ${error ? 'var(--danger)' : 'var(--border-color)'}`,
                  borderRadius: 'var(--radius-sm)',
                  padding: 12,
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div
                    style={{
                      width: 24,
                      fontWeight: 700,
                      fontSize: '0.85rem',
                      color: 'var(--text-muted)',
                      textAlign: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {i + 1}
                  </div>
                  <ImagenEjercicio url={ej?.archivo_url} nombre={ej?.nombre_es || 'Ejercicio'} tamano={44} />
                  <select
                    aria-label={`Ejercicio ${i + 1}`}
                    className="form-select"
                    value={f.ejercicio_id}
                    onChange={(e) => cambiarFila(f.clave, 'ejercicio_id', e.target.value)}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <option value="">Elige un ejercicio…</option>
                    {grupos.map(([grupo, lista]) => (
                      <optgroup key={grupo} label={grupo}>
                        {lista.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.nombre_es}
                            {textoReal(e.equipo) ? ` · ${e.equipo}` : ''}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label="Subir"
                      title="Subir"
                      disabled={i === 0}
                      onClick={() => mover(i, -1)}
                    >
                      <ArrowUp size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label="Bajar"
                      title="Bajar"
                      disabled={i === filas.length - 1}
                      onClick={() => mover(i, 1)}
                    >
                      <ArrowDown size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label="Quitar ejercicio"
                      title="Quitar"
                      disabled={filas.length === 1}
                      onClick={() => quitar(f.clave)}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '80px 1fr 1fr 1fr',
                    gap: 10,
                    marginTop: 10,
                    paddingLeft: 36,
                  }}
                >
                  <Input
                    label="Series"
                    type="number"
                    min={1}
                    max={50}
                    value={f.series}
                    onChange={(e) => cambiarFila(f.clave, 'series', e.target.value)}
                  />
                  <Input
                    label="Repeticiones"
                    placeholder="10-12, al fallo, 45 s"
                    value={f.reps}
                    maxLength={50}
                    onChange={(e) => cambiarFila(f.clave, 'reps', e.target.value)}
                  />
                  <Input
                    label="Peso sugerido"
                    placeholder="20 kg, RPE 8"
                    value={f.peso_sugerido}
                    maxLength={50}
                    onChange={(e) => cambiarFila(f.clave, 'peso_sugerido', e.target.value)}
                  />
                  <div className="form-group">
                    <label className="form-label" htmlFor={`descanso-${f.clave}`}>
                      Descanso
                    </label>
                    <select
                      id={`descanso-${f.clave}`}
                      className="form-select"
                      value={f.descanso_seg}
                      onChange={(e) => cambiarFila(f.clave, 'descanso_seg', e.target.value)}
                    >
                      {DESCANSOS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {error && <span className="form-error-msg" style={{ paddingLeft: 36 }}>{error}</span>}
              </div>
            );
          })}

          {errores.filas && <span className="form-error-msg">{errores.filas}</span>}

          <Button
            variant="outline"
            leftIcon={<Plus size={16} />}
            onClick={() => setFilas((prev) => [...prev, filaVacia()])}
            style={{ alignSelf: 'flex-start' }}
          >
            Agregar ejercicio
          </Button>
        </div>
      )}
    </Drawer>
  );
};
