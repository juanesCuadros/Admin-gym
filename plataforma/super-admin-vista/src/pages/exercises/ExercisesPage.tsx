import React, { useState } from 'react';
import { PageContainer } from '@/components/layout/PageContainer';
import { PageHeader } from '@/components/layout/PageHeader';
import { FilterBar } from '@/components/forms/FilterBar';
import { SearchInput } from '@/components/forms/SearchInput';
import { Select } from '@/components/forms/Select';
import { DataTable, ColumnDef } from '@/components/data/DataTable';
import { StatusBadge } from '@/components/data/StatusBadge';
import { Button } from '@/components/actions/Button';
import { RowMenu } from '@/components/actions/RowMenu';
import { ExerciseModal } from '@/components/business/ExerciseModal';
import { DatasetImportModal } from '@/components/business/DatasetImportModal';
import { useExercises } from '@/hooks/useExercises';
import { useToast } from '@/hooks/useToast';
import { Exercise } from '@/types/exercise.types';
import { Dumbbell, PlusCircle, Upload } from 'lucide-react';

export const ExercisesPage: React.FC = () => {
  const {
    exercises,
    isLoading,
    error,
    search,
    setSearch,
    grupoMuscular,
    setGrupoMuscular,
    categoria,
    setCategoria,
    activo,
    setActivo,
    refetch,
    toggleStatus,
  } = useExercises();

  const { success, error: toastError } = useToast();

  const [selectedExercise, setSelectedExercise] = useState<Exercise | null>(null);
  const [isExerciseModalOpen, setIsExerciseModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  const handleToggle = async (exercise: Exercise) => {
    try {
      const next = !exercise.activo;
      await toggleStatus(exercise.id, next);
      success(`Ejercicio "${exercise.nombre_es}" ${next ? 'activado' : 'desactivado'}.`);
    } catch {
      toastError('No se pudo modificar el estado del ejercicio.');
    }
  };

  const hayFiltros = !!(search || grupoMuscular || categoria || activo !== undefined);

  const columns: ColumnDef<Exercise>[] = [
    {
      id: 'media',
      header: '',
      width: '56px',
      render: (row) => (
        <div
          style={{
            width: '40px',
            height: '40px',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--color-bg-subtle)',
            border: '1px solid var(--color-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          {row.archivo_url ? (
            <img
              src={row.archivo_url}
              alt={row.nombre_es}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          ) : (
            <Dumbbell size={18} color="var(--color-text-tertiary)" />
          )}
        </div>
      ),
    },
    {
      id: 'nombre',
      header: 'Ejercicio',
      render: (row) => (
        <div>
          <div style={{ color: 'var(--color-text-primary)' }}>
            {row.nombre_es}
          </div>
          {row.nombre_en && (
            <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
              {row.nombre_en}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'grupo_muscular',
      header: 'Grupo muscular',
      render: (row) => <span>{row.grupo_muscular || 'General'}</span>,
    },
    {
      id: 'equipo',
      header: 'Equipamiento',
      render: (row) => (
        <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
          {row.equipo || 'Libre'}
        </span>
      ),
    },
    {
      id: 'categoria',
      header: 'Categoría',
      render: (row) => (
        <span style={{ color: 'var(--color-text-secondary)' }}>
          {row.categoria || 'Fuerza'}
        </span>
      ),
    },
    {
      id: 'activo',
      header: 'Estado',
      render: (row) => (
        <StatusBadge
          status={row.activo ? 'activo' : 'cancelado'}
          label={row.activo ? 'Activo' : 'Inactivo'}
          size="sm"
        />
      ),
    },
    {
      id: 'version',
      header: 'Versión',
      render: (row) => (
        <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-tertiary)' }}>
          v{row.version}
        </span>
      ),
    },
    {
      id: 'acciones',
      header: '',
      align: 'right',
      render: (row) => (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px' }}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSelectedExercise(row);
              setIsExerciseModalOpen(true);
            }}
          >
            Editar
          </Button>
          <RowMenu
            etiqueta={row.nombre_es}
            items={[
              row.activo
                ? { label: 'Desactivar ejercicio', onClick: () => handleToggle(row), destructive: true }
                : { label: 'Activar ejercicio', onClick: () => handleToggle(row) },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Catálogo de ejercicios"
        subtitle="Ejercicios compartidos por todos los gimnasios de la red."
        actions={
          <div style={{ display: 'flex', gap: '10px' }}>
            <Button
              variant="secondary"
              onClick={() => setIsImportModalOpen(true)}
              leftIcon={<Upload size={16} />}
            >
              Importar ejercicios
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setSelectedExercise(null);
                setIsExerciseModalOpen(true);
              }}
              leftIcon={<PlusCircle size={16} />}
            >
              Nuevo ejercicio
            </Button>
          </div>
        }
      />

      {/* Filter Bar */}
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Nombre o equipamiento"
          style={{ maxWidth: '320px' }}
        />

        <div style={{ width: '200px' }}>
          <Select
            value={grupoMuscular}
            aria-label="Grupo muscular"
            onChange={(e) => setGrupoMuscular(e.target.value)}
            options={[
              { value: '', label: 'Todos los músculos' },
              { value: 'Pecho', label: 'Pecho' },
              { value: 'Espalda', label: 'Espalda' },
              { value: 'Piernas', label: 'Piernas' },
              { value: 'Hombros', label: 'Hombros' },
              { value: 'Bíceps', label: 'Bíceps' },
              { value: 'Tríceps', label: 'Tríceps' },
              { value: 'Core', label: 'Core / Abdomen' },
            ]}
          />
        </div>

        <div style={{ width: '200px' }}>
          <Select
            value={categoria}
            aria-label="Categoría"
            onChange={(e) => setCategoria(e.target.value)}
            options={[
              { value: '', label: 'Todas las categorías' },
              { value: 'Fuerza', label: 'Fuerza' },
              { value: 'Hipertrofia', label: 'Hipertrofia' },
              { value: 'Cardio', label: 'Cardio' },
              { value: 'Movilidad', label: 'Movilidad' },
              { value: 'Funcional', label: 'Funcional' },
            ]}
          />
        </div>

        <div style={{ width: '180px' }}>
          <Select
            value={activo === undefined ? '' : String(activo)}
            aria-label="Estado"
            onChange={(e) => {
              const val = e.target.value;
              setActivo(val === '' ? undefined : val === 'true');
            }}
            options={[
              { value: '', label: 'Todos los estados' },
              { value: 'true', label: 'Solo activos' },
              { value: 'false', label: 'Solo inactivos' },
            ]}
          />
        </div>
      </FilterBar>

      {/* Exercises Table */}
      <DataTable
        columns={columns}
        data={exercises}
        keyExtractor={(e) => e.id}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        emptyTitle={hayFiltros ? 'Sin resultados' : 'Aún no hay ejercicios'}
        emptyDescription={
          hayFiltros
            ? 'Ningún ejercicio coincide con la búsqueda o los filtros.'
            : 'Importa un listado inicial (por ejemplo, de Wger) para empezar el catálogo.'
        }
        emptyAction={
          hayFiltros ? undefined : (
            <Button variant="secondary" size="sm" onClick={() => setIsImportModalOpen(true)} leftIcon={<Upload size={14} />}>
              Importar ejercicios
            </Button>
          )
        }
      />

      {/* Modals */}
      <ExerciseModal
        isOpen={isExerciseModalOpen}
        onClose={() => {
          setIsExerciseModalOpen(false);
          setSelectedExercise(null);
        }}
        exercise={selectedExercise}
        onSuccess={refetch}
      />

      <DatasetImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={refetch}
      />
    </PageContainer>
  );
};
