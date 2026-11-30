/**
 * RecordingChip — non-interactive "Gravando · 01:23" status, shown in the
 * note toolbar while the ControlBar (and its record control) is hidden.
 */

import { Waveform } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Chip } from '../../ui';
import { useElapsed } from './useElapsed';

export function RecordingChip({ startedAt }: { startedAt: number | null }) {
  const { t } = useTranslation('notes');
  const elapsed = useElapsed(startedAt);
  return (
    <Chip
      label={t('record.recordingChip', { elapsed })}
      icon={<Waveform size={16} weight="regular" />}
      size="medium"
      chipStyle="filled"
    />
  );
}
