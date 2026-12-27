import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Dumbbell,
  Plus,
  Layers,
  UserCheck,
  CheckCircle,
  Filter,
  Play,
  FileText,
} from 'lucide-react';
import { entrenamientoService } from '../../api/entrenamiento.service';
import { deportistasService } from '../../api/deportistas.service';
import { useToast } from '../../contexts/ToastContext';
import { parseApiError } from '../../api/client';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Input, Select, Textarea } from '../../components/ui/Input';
import { Badge } from '../../components/ui/Badge';
import { ImagenEjercicio } from '../../components/ui/ImagenEjercicio';
import { Modal } from '../../components/ui/Modal';
import { Drawer } from '../../components/ui/Drawer';
import { PlantillaFormDrawer } from './PlantillaFormDrawer';
import { textoReal, urlReal } from '../../utils/formato';
import {
  EjercicioResponse,
  RutinaPlantillaListItemResponse,
  RutinaPlantillaResponse,
  CrearEjercicioPropioRequest,
} from '../../types/entrenamiento.types';

// Mismas listas que el catálogo global del Super Admin, para que los filtros y la app coincidan.
const GRUPOS_MUSCULARES = ['Pecho', 'Espalda', 'Piernas', 'Hombros', 'Bíceps', 'Tríceps', 'Core', 'Cuerpo Completo'];
const EQUIPOS = ['Barra', 'Mancuernas', 'Polea', 'Máquina', 'Peso Corporal', 'Kettlebell', 'Banda Elástica', 'Otro'];
const CATEGORIAS = ['Fuerza', 'Hipertrofia', 'Cardio', 'Movilidad', 'Funcional'];

const EJERCICIO_VACIO: CrearEjercicioPropioRequest = {
  nombre_es: '',
  nombre_en: '',
  grupo_muscular: 'Pecho',
  equipo: 'Mancuernas',
  categoria: 'Fuerza',
  instrucciones: '',
  archivo_url: '',
};

/** Descanso en segundos → «1 min 30 s». */
const descansoTexto = (seg?: number | null): string | null => {
  if (!seg || seg <= 0) return null;
  if (seg < 60) return `${seg} s`;
  const m = Math.floor(seg / 60);
  const r = seg % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
};

type TabEntrenamiento = 'ejercicios' | 'plantillas';

export const EntrenamientoPage: React.FC<{ tabInicial?: TabEntrenamiento }> = ({ tabInicial = 'ejercicios' }) => {
  const { showToast } = useToast();
  const navigate = useNavigate();

  // La pestaña activa la decide la ruta (§B2): /entrenamiento · /entrenamiento/plantillas
  const activeTab = tabInicial;
  const setActiveTab = (tab: TabEntrenamiento) =>
    navigate(tab === 'plantillas' ? '/entrenamiento/plantillas' : '/entrenamiento');

  // Ejercicios state
  const [ejercicios, setEjercicios] = useState<EjercicioResponse[]>([]);
  const [totalEjercicios, setTotalEjercicios] = useState(0);
  const [grupoFiltro, setGrupoFiltro] = useState('');
  const [pageEjercicios, setPageEjercicios] = useState(1);
  const [isLoadingEjercicios, setIsLoadingEjercicios] = useState(false);

  // Plantillas state
  const [plantillas, setPlantillas] = useState<RutinaPlantillaListItemResponse[]>([]);
  const [isLoadingPlantillas, setIsLoadingPlantillas] = useState(false);
  const [selectedPlantilla, setSelectedPlantilla] = useState<RutinaPlantillaResponse | null>(null);

  // Modals
  const [showCrearEjercicioModal, setShowCrearEjercicioModal] = useState(false);
  const [nuevoEjercicio, setNuevoEjercicio] = useState<CrearEjercicioPropioRequest>(EJERCICIO_VACIO);
  const [erroresEjercicio, setErroresEjercicio] = useState<Record<string, string>>({});

  const [showCrearPlantillaModal, setShowCrearPlantillaModal] = useState(false);

  const [showAsignarModal, setShowAsignarModal] = useState(false);
  const [deportistasList, setDeportistasList] = useState<any[]>([]);
  const [asignarForm, setAsignarForm] = useState({ deportista_id: '', plantilla_id: '' });

  const [isProcessing, setIsProcessing] = useState(false);

  const loadEjercicios = useCallback(async () => {
    setIsLoadingEjercicios(true);
    try {
      const res = await entrenamientoService.getEjercicios({
        skip: (pageEjercicios - 1) * 12,
        limit: 12,
        grupo_muscular: grupoFiltro || undefined,
      });
      setEjercicios(res.items);
      setTotalEjercicios(res.total);
    } catch (e) {
      console.error('Error loading exercises', e);
    } finally {
      setIsLoadingEjercicios(false);
    }
  }, [pageEjercicios, grupoFiltro]);

  const loadPlantillas = useCallback(async () => {
    setIsLoadingPlantillas(true);
    try {
      const res = await entrenamientoService.getPlantillas();
      setPlantillas(res.items);
    } catch (e) {
      console.error('Error loading routine templates', e);
    } finally {
      setIsLoadingPlantillas(false);
    }
  }, []);

  useEffect(() => {
    loadEjercicios();
    loadPlantillas();
  }, [loadEjercicios, loadPlantillas]);

  const handleCrearEjercicio = async (e: React.FormEvent) => {
    e.preventDefault();
    const errores: Record<string, string> = {};
    if (nuevoEjercicio.nombre_es.trim().length < 2) errores.nombre_es = 'Escribe un nombre de al menos 2 letras.';
    if (textoReal(nuevoEjercicio.archivo_url) && !urlReal(nuevoEjercicio.archivo_url)) {
      errores.archivo_url = 'Debe ser un enlace que empiece por http:// o https://';
    }
    setErroresEjercicio(errores);
    if (Object.keys(errores).length > 0) return;

    setIsProcessing(true);
    try {
      // Los campos vacíos no se envían, así no quedan guardados como texto vacío.
      await entrenamientoService.crearEjercicio({
        nombre_es: nuevoEjercicio.nombre_es.trim(),
        nombre_en: textoReal(nuevoEjercicio.nombre_en) ?? undefined,
        grupo_muscular: textoReal(nuevoEjercicio.grupo_muscular) ?? undefined,
        equipo: textoReal(nuevoEjercicio.equipo) ?? undefined,
        categoria: textoReal(nuevoEjercicio.categoria) ?? undefined,
        instrucciones: textoReal(nuevoEjercicio.instrucciones) ?? undefined,
        archivo_url: urlReal(nuevoEjercicio.archivo_url) ?? undefined,
      });
      showToast('success', 'Ejercicio creado', 'Añadido al catálogo personalizado de tu sede');
      setShowCrearEjercicioModal(false);
      setNuevoEjercicio(EJERCICIO_VACIO);
      loadEjercicios();
    } catch (err) {
      showToast('error', 'Error al crear ejercicio', parseApiError(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleVerPlantilla = async (id: string) => {
    try {
      const data = await entrenamientoService.getPlantilla(id);
      setSelectedPlantilla(data);
    } catch (err) {
      showToast('error', 'Error al cargar plantilla', parseApiError(err));
    }
  };

  const handleOpenAsignar = async (plantillaId: string) => {
    try {
      const depRes = await deportistasService.getDeportistas({ limit: 50 });
      setDeportistasList(depRes.items);
      setAsignarForm({
        deportista_id: depRes.items[0]?.id || '',
        plantilla_id: plantillaId,
      });
      setShowAsignarModal(true);
    } catch {
      showToast('error', 'Error', 'No se pudieron cargar deportistas');
    }
  };

  const handleAsignarSubmit = async () => {
    if (!asignarForm.deportista_id || !asignarForm.plantilla_id) return;
    setIsProcessing(true);
    try {
      await entrenamientoService.asignarRutina({
        deportista_id: asignarForm.deportista_id,
        plantilla_id: asignarForm.plantilla_id,
      });
      showToast('success', 'Rutina asignada', 'El deportista ya la puede ver en su app');
      setShowAsignarModal(false);
    } catch (err) {
      showToast('error', 'Error al asignar rutina', parseApiError(err));
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Entrenamiento</h1>
          <p className="page-subtitle">
            Ejercicios y plantillas de rutina
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <Button
            variant="outline"
            leftIcon={<Plus size={16} />}
            onClick={() => {
              setNuevoEjercicio(EJERCICIO_VACIO);
              setErroresEjercicio({});
              setShowCrearEjercicioModal(true);
            }}
          >
            Nuevo ejercicio
          </Button>
          <Button
            variant="primary"
            leftIcon={<Layers size={16} />}
            onClick={() => setShowCrearPlantillaModal(true)}
          >
            Nueva plantilla
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="tabs-nav">
        <button
          className={`tab-btn ${activeTab === 'ejercicios' ? 'active' : ''}`}
          onClick={() => setActiveTab('ejercicios')}
        >
          Catálogo de Ejercicios ({totalEjercicios || ejercicios.length})
        </button>
        <button
          className={`tab-btn ${activeTab === 'plantillas' ? 'active' : ''}`}
          onClick={() => setActiveTab('plantillas')}
        >
          Plantillas de Rutina ({plantillas.length})
        </button>
      </div>

      {activeTab === 'ejercicios' ? (
        <div>
          {/* Muscle group filter toolbar */}
          <Card style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 500, color: 'var(--text-secondary)' }}>
                Grupo muscular:
              </span>
              {['', ...GRUPOS_MUSCULARES].map((grp) => (
                <button
                  key={grp}
                  onClick={() => setGrupoFiltro(grp)}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 'var(--radius-full)',
                    border: '1px solid var(--border-color)',
                    backgroundColor:
                      grupoFiltro === grp ? 'var(--primary-light)' : 'var(--bg-surface-elevated)',
                    color: grupoFiltro === grp ? 'var(--primary)' : 'var(--text-secondary)',
                    fontWeight: grupoFiltro === grp ? 700 : 500,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  {grp || 'Todos'}
                </button>
              ))}
            </div>
          </Card>

          {/* Exercises Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 18 }}>
            {ejercicios.map((ej) => (
              <div
                key={ej.id}
                className="card"
                style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
              >
                <div>
                  <div style={{ marginBottom: 12 }}>
                    <ImagenEjercicio url={urlReal(ej.archivo_url)} nombre={ej.nombre_es} bloque />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <Badge variant={ej.propio ? 'primary' : 'neutral'}>
                      {ej.propio ? 'Personalizado' : 'GymDesk'}
                    </Badge>
                    <span style={{ fontSize: '0.775rem', color: 'var(--text-muted)' }}>
                      {[textoReal(ej.equipo) || 'Libre', textoReal(ej.categoria)].filter(Boolean).join(' · ')}
                    </span>
                  </div>

                  <h3 style={{ fontSize: '1.15rem', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>
                    {ej.nombre_es}
                  </h3>

                  <div style={{ fontSize: '0.825rem', color: 'var(--text-secondary)', marginBottom: 8 }}>
                    {textoReal(ej.grupo_muscular) || 'Cuerpo completo'}
                  </div>

                  {textoReal(ej.instrucciones) && (
                    <p style={{ fontSize: '0.825rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                      {ej.instrucciones!.length > 110 ? `${ej.instrucciones!.substring(0, 110)}…` : ej.instrucciones}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
          {plantillas.map((p) => (
            <div
              key={p.id}
              className="card"
              style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <Badge variant="primary">
                    {p.total_ejercicios} {p.total_ejercicios === 1 ? 'ejercicio' : 'ejercicios'}
                  </Badge>
                  {p.version > 1 && (
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Editada</span>
                  )}
                </div>

                <h3 style={{ fontSize: '1.2rem', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>
                  {p.nombre}
                </h3>

                {textoReal(p.descripcion) && (
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: 14 }}>
                    {p.descripcion}
                  </p>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border-color)' }}>
                <Button
                  variant="outline"
                  size="sm"
                  style={{ flex: 1 }}
                  leftIcon={<FileText size={14} />}
                  onClick={() => handleVerPlantilla(p.id)}
                >
                  Ver ejercicios
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  style={{ flex: 1 }}
                  leftIcon={<UserCheck size={14} />}
                  onClick={() => handleOpenAsignar(p.id)}
                >
                  Asignar
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal: Crear Ejercicio Propio */}
      <Drawer
        isOpen={showCrearEjercicioModal}
        onClose={() => setShowCrearEjercicioModal(false)}
        title="Nuevo ejercicio"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowCrearEjercicioModal(false)}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={handleCrearEjercicio} isLoading={isProcessing}>
              Guardar ejercicio
            </Button>
          </>
        }
      >
        <form onSubmit={handleCrearEjercicio}>
          <Input
            label="Nombre del ejercicio *"
            placeholder="Ej. Press militar con barra"
            value={nuevoEjercicio.nombre_es}
            onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, nombre_es: e.target.value })}
            error={erroresEjercicio.nombre_es}
            maxLength={150}
            required
          />

          <Input
            label="Nombre en inglés"
            placeholder="Ej. Barbell Overhead Press (opcional)"
            value={nuevoEjercicio.nombre_en || ''}
            onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, nombre_en: e.target.value })}
            maxLength={150}
          />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <Select
              label="Grupo muscular"
              options={GRUPOS_MUSCULARES.map((g) => ({ value: g, label: g }))}
              value={nuevoEjercicio.grupo_muscular}
              onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, grupo_muscular: e.target.value })}
            />
            <Select
              label="Equipo"
              options={EQUIPOS.map((g) => ({ value: g, label: g }))}
              value={nuevoEjercicio.equipo}
              onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, equipo: e.target.value })}
            />
            <Select
              label="Categoría"
              options={CATEGORIAS.map((g) => ({ value: g, label: g }))}
              value={nuevoEjercicio.categoria}
              onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, categoria: e.target.value })}
            />
          </div>

          <Input
            label="Imagen o GIF (enlace)"
            placeholder="https://…/press-militar.gif"
            value={nuevoEjercicio.archivo_url || ''}
            onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, archivo_url: e.target.value })}
            error={erroresEjercicio.archivo_url}
            hint="Enlace directo a la imagen o GIF (termina en .gif, .jpg o .png). Lo ven los entrenadores y el deportista en la app."
          />
          {urlReal(nuevoEjercicio.archivo_url) && (
            <div style={{ marginBottom: 16 }}>
              <ImagenEjercicio url={urlReal(nuevoEjercicio.archivo_url)} nombre={nuevoEjercicio.nombre_es || 'Ejercicio'} bloque />
            </div>
          )}

          <Textarea
            label="Instrucciones"
            placeholder="Paso a paso de la postura y ejecución correcta…"
            value={nuevoEjercicio.instrucciones || ''}
            onChange={(e) => setNuevoEjercicio({ ...nuevoEjercicio, instrucciones: e.target.value })}
            rows={4}
          />
        </form>
      </Drawer>

      {/* Modal: Ver Ejercicios de la Plantilla */}
      <Drawer
        isOpen={!!selectedPlantilla}
        onClose={() => setSelectedPlantilla(null)}
        title={selectedPlantilla ? `Plantilla: ${selectedPlantilla.nombre}` : ''}
        size="lg"
      >
        {selectedPlantilla && (
          <div>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: 16 }}>
              {textoReal(selectedPlantilla.descripcion) || 'Sin descripción'}
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedPlantilla.items.map((item, idx) => (
                <div
                  key={item.id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--bg-surface-elevated)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <ImagenEjercicio url={urlReal(item.ejercicio_archivo_url)} nombre={item.ejercicio_nombre} tamano={52} />
                    <div>
                      <div style={{ fontWeight: 500, fontSize: '0.925rem' }}>
                        {idx + 1}. {item.ejercicio_nombre}
                      </div>
                      <div style={{ fontSize: '0.775rem', color: 'var(--text-muted)' }}>
                        {[textoReal(item.ejercicio_grupo_muscular), textoReal(item.ejercicio_equipo)].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 14, fontSize: '0.85rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <span>
                      <strong>{item.series && item.series > 0 ? item.series : '—'}</strong> series
                    </span>
                    <span>
                      <strong>{textoReal(item.reps) || '—'}</strong> reps
                    </span>
                    {textoReal(item.peso_sugerido) && (
                      <span>
                        <strong>{item.peso_sugerido}</strong>
                      </span>
                    )}
                    <span>
                      Descanso: <strong>{descansoTexto(item.descanso_seg) || '—'}</strong>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Drawer>

      {/* Formulario: Nueva plantilla */}
      <PlantillaFormDrawer
        isOpen={showCrearPlantillaModal}
        onClose={() => setShowCrearPlantillaModal(false)}
        onCreada={(creada) => {
          setShowCrearPlantillaModal(false);
          loadPlantillas();
          setActiveTab('plantillas');
          setSelectedPlantilla(creada);
        }}
      />

      {/* Modal: Asignar Rutina a Deportista */}
      <Modal
        isOpen={showAsignarModal}
        onClose={() => setShowAsignarModal(false)}
        title="Asignar rutina"
        footer={
          <>
            <Button variant="outline" onClick={() => setShowAsignarModal(false)}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={handleAsignarSubmit} isLoading={isProcessing}>
              Asignar rutina
            </Button>
          </>
        }
      >
        <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', marginBottom: 14 }}>
          Se guarda una copia de la plantilla en la ficha del deportista. Si luego editas la plantilla, esta rutina no cambia.
        </p>

        <Select
          label="Deportista *"
          options={deportistasList.map((d) => ({
            value: d.id,
            label: `${d.nombre} (${d.documento})`,
          }))}
          value={asignarForm.deportista_id}
          onChange={(e) => setAsignarForm({ ...asignarForm, deportista_id: e.target.value })}
        />
      </Modal>
    </div>
  );
};
