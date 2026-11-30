/**
 * TaskDescriptionVersionsDialog — "Versões anteriores" of a task description.
 *
 * Lists what the description said before each change made by the AI (or before
 * a restore). Picking a version shows it in the same dialog, read-only, with
 * "Restaurar esta versão": one overlay, the content swaps (compliance.md).
 * Restoring keeps the current text as a version too, so nothing is lost.
 */

import { useEffect, useState } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useFormat } from '../../../../i18n';
import { Button, Dialog, ListItem } from '../../../ui';
import { RichTextEditor } from '../../../ui/RichTextEditor/RichTextEditor';
import type {
  TaskDescriptionVersion,
  TaskDescriptionVersionSource,
} from '../../../../lib/taskDescriptionVersionsApi';
import styles from './TaskDescriptionVersionsDialog.module.css';

const SOURCES: TaskDescriptionVersionSource[] = ['agent_web', 'agent_whatsapp', 'mcp', 'restore'];

/** The row's second line: what this version has, or still lacks, compared with what came next. */
function describeVersion(version: TaskDescriptionVersion, t: TFunction<'taskDetails'>): string {
  const { change } = version;
  if (!change) return version.preview || t('descriptionVersions.emptyVersion');
  const text = t(change.kind === 'had' ? 'descriptionVersions.had' : 'descriptionVersions.lacked', { line: change.line });
  return change.more > 0 ? t('descriptionVersions.more', { text, count: change.more }) : text;
}

const noop = () => {};

export interface TaskDescriptionVersionsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Newest first */
  versions: TaskDescriptionVersion[];
  /** The version being restored */
  restoringId: string | null;
  /** Resolves to whether the restore worked (the dialog closes when it did) */
  onRestore: (versionId: string) => Promise<boolean>;
}

export function TaskDescriptionVersionsDialog({
  isOpen,
  onClose,
  versions,
  restoringId,
  onRestore,
}: TaskDescriptionVersionsDialogProps) {
  const { t } = useTranslation('taskDetails');
  const { formatDate } = useFormat();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // "19 Nov, 14:32" (en "Nov 19, 2:32 PM"), with the year when it isn't this one.
  const formatVersionDate = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return formatDate(date, {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: 'numeric',
      minute: '2-digit',
    });
  };
  const sourceLabel = (source: TaskDescriptionVersionSource) =>
    t(`descriptionVersions.sources.${SOURCES.includes(source) ? source : 'agent_web'}`);
  const selected = versions.find((version) => version.id === selectedId) ?? null;
  const isRestoring = restoringId !== null;

  // Always opens on the list.
  useEffect(() => {
    if (!isOpen) setSelectedId(null);
  }, [isOpen]);

  const handleRestore = async () => {
    if (!selected) return;
    if (await onRestore(selected.id)) onClose();
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={isRestoring ? noop : onClose}
      width="lg"
      showCloseButton={!isRestoring}
      contentClassName={styles.dialogContent}
    >
      {selected ? (
        <div className={styles.body}>
          <div className={styles.textBlock}>
            <h2 className={styles.title}>{t('descriptionVersions.versionOf', { date: formatVersionDate(selected.created_at) })}</h2>
            <p className={styles.description}>{sourceLabel(selected.source)}.</p>
          </div>

          {selected.preview ? (
            <div className={styles.preview}>
              <RichTextEditor
                key={selected.id}
                content={selected.description}
                onChange={noop}
                readOnly
                variant="document"
                placeholder=""
                ariaLabel={t('descriptionVersions.previewAria')}
              />
            </div>
          ) : (
            <p className={styles.empty}>{t('descriptionVersions.emptyVersion')}</p>
          )}

          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setSelectedId(null)} disabled={isRestoring}>
              {t('descriptionVersions.back')}
            </Button>
            <Button variant="primary" onClick={() => void handleRestore()} loading={isRestoring}>
              {t('descriptionVersions.restore')}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          <div className={styles.textBlock}>
            <h2 className={styles.title}>{t('descriptionVersions.title')}</h2>
            <p className={styles.description}>{t('descriptionVersions.description')}</p>
          </div>

          {versions.length === 0 ? (
            <p className={styles.empty}>{t('descriptionVersions.empty')}</p>
          ) : (
            <div className={styles.list} role="list">
              {versions.map((version) => (
                <div key={version.id} role="listitem">
                  <ListItem
                    label={formatVersionDate(version.created_at)}
                    description={describeVersion(version, t)}
                    trailing={<CaretRight size={16} weight="regular" aria-hidden="true" />}
                    className={styles.row}
                    onClick={() => setSelectedId(version.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
