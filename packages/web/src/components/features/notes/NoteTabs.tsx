/**
 * NoteTabs — "Notas | Resumo | Transcrição" switcher: the DS SegmentedControl
 * in compact mode (Littlebird style: the active tab shows icon + label, the
 * others are icon-only with a tooltip), with tab semantics over the panels.
 */

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl, type SegmentedControlItem } from '../../ui';
import { NOTE_TABS, noteTabId, noteTabPanelId, type NoteTab } from './noteTabConfig';

export interface NoteTabsProps {
  value: NoteTab;
  onChange: (tab: NoteTab) => void;
}

export function NoteTabs({ value, onChange }: NoteTabsProps) {
  const { t } = useTranslation('notes');
  const items = useMemo<ReadonlyArray<SegmentedControlItem<NoteTab>>>(
    () =>
      NOTE_TABS.map((tab) => ({
        value: tab.id,
        label: t(tab.labelKey),
        icon: tab.icon,
        id: noteTabId(tab.id),
        panelId: noteTabPanelId(tab.id),
      })),
    [t],
  );
  return (
    <SegmentedControl
      items={items}
      value={value}
      onChange={onChange}
      aria-label={t('tabs.ariaLabel')}
      display="compact"
      semantics="tabs"
    />
  );
}
