/**
 * CategoriesPage - SettingsDialog
 *
 * Manage categories that appear in the sidebar.
 * Features: create, rename (inline), delete, toggle sidebar visibility, drag-to-reorder.
 *
 * Figma: https://figma.com/design/TM2wS5y3DkyW9bvfP7xzHK/JarviDS-App
 * Node: 40001329-122264
 */

import { useState, useCallback, useRef } from 'react';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { Check, X } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { isComposing } from '../../../../../lib/keyboard';
import { useCategories } from '../../../../../contexts/CategoryContext';
import { CategoryRow } from '../../../../ui/CategoryRow';
import { PrimaryButton } from '../../../../ui';
import { toast } from '../../../../ui/Sonner';
import { getCategoryLabel } from '../../../tasks/CategoryPicker/categoryLabels';
import styles from './CategoriesPage.module.css';

// ============================================================================
// COMPONENT
// ============================================================================

export function CategoriesPage({ hideHeader = false }: { hideHeader?: boolean } = {}) {
  const { t } = useTranslation(['settings', 'common', 'taskDetails']);
  const { categories, createCategory, updateCategory, deleteCategory, reorderCategories, isLoading } = useCategories();

  // Local order: mirrors the server order; updated optimistically on drag
  const [orderedIds, setOrderedIds] = useState<string[]>([]);

  // Inline editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  // Label the edit started from: a default name ("Trabalho") is shown and
  // edited in the current language, and only saved when actually changed.
  const [editInitialValue, setEditInitialValue] = useState('');

  // Inline creation
  const [isCreating, setIsCreating] = useState(false);
  const [createValue, setCreateValue] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const createInputRef = useRef<HTMLInputElement>(null);

  // Derive final sorted list: orderedIds first, then any new items appended
  const sortedCategories = orderedIds.length
    ? [
        ...orderedIds
          .map((id) => categories.find((c) => c.id === id))
          .filter(Boolean) as typeof categories,
        ...categories.filter((c) => !orderedIds.includes(c.id)),
      ]
    : categories;

  // ── Visibility ──────────────────────────────────────────────────────────

  const isVisible = useCallback(
    (category: typeof categories[number]) => category.visible !== false,
    [],
  );

  const handleToggleVisibility = useCallback((id: string, currentVisible: boolean) => {
    void updateCategory(id, { visible: !currentVisible });
  }, [updateCategory]);

  // ── Edit ────────────────────────────────────────────────────────────────

  const handleEditStart = useCallback((id: string, currentLabel: string) => {
    setEditingId(id);
    setEditValue(currentLabel);
    setEditInitialValue(currentLabel);
  }, []);

  const handleEditSave = useCallback(async () => {
    if (!editingId) return;
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== editInitialValue) {
      try {
        await updateCategory(editingId, { name: trimmed });
      } catch {
        // Keep editing state on error
        return;
      }
    }
    setEditingId(null);
    setEditValue('');
  }, [editingId, editValue, editInitialValue, updateCategory]);

  const handleEditCancel = useCallback(() => {
    setEditingId(null);
    setEditValue('');
  }, []);

  // ── Delete ──────────────────────────────────────────────────────────────

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        await deleteCategory(id);
        setOrderedIds((prev) => prev.filter((oid) => oid !== id));
      } catch {
        toast.error(t('settings:categories.toast.deleteFailed'));
      }
    },
    [deleteCategory, t],
  );

  // ── Create ──────────────────────────────────────────────────────────────

  const handleCreateSave = useCallback(async () => {
    const trimmed = createValue.trim();
    if (!trimmed) {
      setIsCreating(false);
      setCreateValue('');
      return;
    }
    setIsSaving(true);
    try {
      await createCategory({ name: trimmed });
      toast.success(t('settings:categories.toast.created'));
    } catch (err: any) {
      const msg = err?.status === 409
        ? t('settings:categories.toast.duplicate')
        : t('settings:categories.toast.createFailed');
      toast.error(msg);
      setIsSaving(false);
      return;
    } finally {
      setIsSaving(false);
      setIsCreating(false);
      setCreateValue('');
    }
  }, [createValue, createCategory, t]);

  const handleCreateCancel = useCallback(() => {
    setIsCreating(false);
    setCreateValue('');
  }, []);

  // ── DnD ─────────────────────────────────────────────────────────────────

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const currentIds = sortedCategories.map((c) => c.id);
      const oldIndex = currentIds.indexOf(String(active.id));
      const newIndex = currentIds.indexOf(String(over.id));
      const newIds = arrayMove(currentIds, oldIndex, newIndex);

      // Optimistic local update
      setOrderedIds(newIds);
      // Persist to server (context also updates cache optimistically)
      void reorderCategories(newIds);
    },
    [sortedCategories, reorderCategories],
  );

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className={styles.page}>
      {/* Page header */}
      <div className={styles.header}>
        {!hideHeader && (
          <div className={styles.headerText}>
            <h1 className={styles.title}>{t('settings:categories.title')}</h1>
            <p className={styles.subtitle}>
              {t('settings:categories.subtitle')}
            </p>
          </div>
        )}
        <PrimaryButton
          onClick={() => {
            setIsCreating(true);
            setCreateValue('');
          }}
          disabled={isCreating}
        >
          {t('settings:categories.newCategory')}
        </PrimaryButton>
      </div>

      {/* List */}
      <div className={styles.list}>
        {/* Inline creation row */}
        {isCreating && (
          <div className={`${styles.newRow} ${isSaving ? styles.saving : ''}`}>
            <span className={styles.newRowHash}>#</span>
            <input
              ref={createInputRef}
              type="text"
              autoFocus
              placeholder={t('settings:categories.namePlaceholder')}
              aria-label={t('taskDetails:category.picker.nameTitle')}
              value={createValue}
              onChange={(e) => setCreateValue(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (isComposing(e)) return;
                if (e.key === 'Enter') { e.preventDefault(); void handleCreateSave(); }
                if (e.key === 'Escape') { e.preventDefault(); handleCreateCancel(); }
              }}
              className={styles.newRowInput}
              disabled={isSaving}
            />
            <div className={styles.newRowActions}>
              <button
                type="button"
                className={`${styles.newRowBtn} ${styles.newRowBtnSave}`}
                onMouseDown={(e) => { e.preventDefault(); void handleCreateSave(); }}
                title={t('common:actions.save')}
                disabled={isSaving || !createValue.trim()}
              >
                <Check size={16} weight="bold" />
              </button>
              <button
                type="button"
                className={styles.newRowBtn}
                onMouseDown={(e) => { e.preventDefault(); handleCreateCancel(); }}
                title={t('common:actions.cancel')}
                disabled={isSaving}
              >
                <X size={16} weight="bold" />
              </button>
            </div>
          </div>
        )}

        {/* Sortable category rows */}
        {isLoading ? (
          <p className={styles.emptyText}>{t('settings:categories.loading')}</p>
        ) : sortedCategories.length === 0 && !isCreating ? (
          <p className={styles.emptyText}>
            {t('settings:categories.empty')}
          </p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={sortedCategories.map((c) => c.id)}
              strategy={verticalListSortingStrategy}
            >
              {sortedCategories.map((category) => (
                <CategoryRow
                  key={category.id}
                  id={category.id}
                  label={getCategoryLabel(category.name)}
                  visible={isVisible(category)}
                  editing={editingId === category.id}
                  editValue={editValue}
                  onEditChange={setEditValue}
                  onEditSave={() => void handleEditSave()}
                  onEditCancel={handleEditCancel}
                  onEdit={() => handleEditStart(category.id, getCategoryLabel(category.name))}
                  onDelete={() => void handleDelete(category.id)}
                  onToggleVisibility={() => handleToggleVisibility(category.id, isVisible(category))}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>
    </div>
  );
}
