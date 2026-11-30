/**
 * NoteTranscriptTab — consent notice, mic picker, audio file upload and the
 * live transcript.
 */

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { Microphone, UploadSimple } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { RecorderStatus } from './useNoteRecorder';
import { Button, Tooltip } from '../../ui';
import type { NoteTranscriptSegment } from '../../../lib/notesApi';
import { MicPicker } from './MicPicker';
import { AUDIO_IMPORT_ACCEPT, type AudioImportState } from './audioFileImport';
import microphoneIllustration from '../../../assets/illustrations/microphone.webp';
import microphoneIllustration2x from '../../../assets/illustrations/microphone@2x.webp';
import { NoteEmptyState, type NoteEmptyStateIllustration } from './NoteEmptyState';
import { useFormat } from '../../../i18n';
import styles from './NoteTranscriptTab.module.css';

const MICROPHONE_ILLUSTRATION: NoteEmptyStateIllustration = {
  src: microphoneIllustration,
  src2x: microphoneIllustration2x,
  width: 64,
  height: 96,
};

/** Distance from the bottom (px) that still counts as "following" the transcript. */
const FOLLOW_THRESHOLD_PX = 160;

/**
 * The element that actually scrolls: MainLayout's body on desktop, the
 * document on mobile (there the body grows with its content).
 */
function getScroller(container: HTMLElement | null): HTMLElement | null {
  if (container && container.scrollHeight > container.clientHeight + 1) return container;
  return (document.scrollingElement as HTMLElement | null) ?? container;
}

export interface NoteTranscriptTabProps {
  segments: NoteTranscriptSegment[];
  /** The microphone is capturing audio for this note */
  isListening: boolean;
  /** Segments of this note still uploading / transcribing */
  pendingUploads: number;
  canRecord: boolean;
  /** Browser can capture the microphone (the "Gravar" shortcut says why not) */
  recordingSupported: boolean;
  /** Recorder state for this note (the shortcut shows a spinner while asking) */
  recorderStatus: RecorderStatus;
  /** Same action as the ControlBar's "Gravar" */
  onStartRecording: () => void;
  /** The page's scroll container (MainLayout body) */
  scrollContainerRef: RefObject<HTMLDivElement>;
  /** Can add audio files (write access) */
  canImportAudio: boolean;
  /** Upload is unavailable right now (e.g. recording) — shown as the reason */
  importDisabledReason?: string;
  /** File import running for this note */
  audioImport: AudioImportState | null;
  onImportAudio: (file: File) => void;
  onCancelImport: () => void;
}

export function NoteTranscriptTab({
  segments,
  isListening,
  pendingUploads,
  canRecord,
  recordingSupported,
  recorderStatus,
  onStartRecording,
  scrollContainerRef,
  canImportAudio,
  importDisabledReason,
  audioImport,
  onImportAudio,
  onCancelImport,
}: NoteTranscriptTabProps) {
  const { t } = useTranslation(['notes', 'common']);
  const { formatTime } = useFormat();
  const isFollowingRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

  let statusLabel: string | null = null;
  if (audioImport?.phase === 'decoding') {
    statusLabel = t('transcript.status.reading');
  } else if (audioImport) {
    const done = Math.max(audioImport.sentChunks - pendingUploads, 0);
    statusLabel = t('transcript.status.transcribingFile', { done, total: audioImport.totalChunks });
  } else if (pendingUploads > 0) {
    statusLabel = t('transcript.status.transcribing');
  } else if (isListening) {
    statusLabel = t('transcript.status.listening');
  }

  const importDisabled = !!importDisabledReason || !!audioImport;
  const openFilePicker = () => fileInputRef.current?.click();
  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // the same file can be picked again
    if (file) onImportAudio(file);
  };

  // Track whether the user sits near the bottom of the page. Document
  // scrolling fires on window, so listen there too.
  useEffect(() => {
    const container = scrollContainerRef.current;
    const update = () => {
      const scroller = getScroller(scrollContainerRef.current);
      if (!scroller) return;
      const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      isFollowingRef.current = distance < FOLLOW_THRESHOLD_PX;
    };
    update();
    container?.addEventListener('scroll', update, { passive: true });
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      container?.removeEventListener('scroll', update);
      window.removeEventListener('scroll', update);
    };
  }, [scrollContainerRef]);

  // Opening the tab mid-recording jumps to the latest text.
  useLayoutEffect(() => {
    const scroller = getScroller(scrollContainerRef.current);
    if (!scroller || !isListening) return;
    scroller.scrollTop = scroller.scrollHeight;
    isFollowingRef.current = true;
    // Only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the newest segment in view while the user is following along. Only
  // when a segment or the status actually changes: opening the tab (and
  // StrictMode's effect replay) must not move the header — the mid-recording
  // jump above covers that case.
  const followedRef = useRef({ count: segments.length, status: statusLabel });
  useEffect(() => {
    const followed = followedRef.current;
    if (followed.count === segments.length && followed.status === statusLabel) return;
    followedRef.current = { count: segments.length, status: statusLabel };
    const scroller = getScroller(scrollContainerRef.current);
    if (!scroller || !isFollowingRef.current) return;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
  }, [segments.length, statusLabel, scrollContainerRef]);

  const isEmpty = segments.length === 0 && !statusLabel;

  const uploadButton = (compact: boolean) => {
    const button = (
      <Button
        variant={compact ? 'ghost' : 'secondary'}
        size={compact ? 'small' : 'medium'}
        icon={UploadSimple}
        iconPosition="left"
        disabled={importDisabled}
        onClick={openFilePicker}
      >
        {t('transcript.upload')}
      </Button>
    );
    return importDisabledReason ? (
      <Tooltip label={importDisabledReason} position="top">
        {button}
      </Tooltip>
    ) : (
      button
    );
  };

  // Empty-state shortcut to the ControlBar's "Gravar" (same recorder, so the
  // bar switches to "Parar" too).
  const recordShortcut = (() => {
    const button = (
      <Button
        variant="primary"
        size="medium"
        icon={Microphone}
        iconPosition="left"
        loading={recorderStatus === 'requesting'}
        disabled={!canRecord || recorderStatus !== 'idle' || !!audioImport}
        onClick={onStartRecording}
      >
        {t('record.start')}
      </Button>
    );
    return recordingSupported ? (
      button
    ) : (
      <Tooltip label={t('record.unsupported')} position="top">
        {button}
      </Tooltip>
    );
  })();

  return (
    <div className={styles.transcript}>
      {canImportAudio && (
        <input
          ref={fileInputRef}
          type="file"
          accept={AUDIO_IMPORT_ACCEPT}
          className={styles.fileInput}
          onChange={handleFileChange}
          tabIndex={-1}
          aria-hidden="true"
        />
      )}

      <div className={styles.topRow}>
        <p className={styles.consent}>{t('transcript.consent')}</p>
        <div className={styles.topActions}>
          {canImportAudio && !isEmpty && uploadButton(true)}
          {canRecord && <MicPicker />}
        </div>
      </div>

      {isEmpty ? (
        <NoteEmptyState
          compact
          icon={Microphone}
          illustration={MICROPHONE_ILLUSTRATION}
          description={
            canImportAudio
              ? t('transcript.empty.withUpload')
              : t('transcript.empty.recordOnly')
          }
          action={
            canImportAudio ? (
              <>
                {recordShortcut}
                {uploadButton(false)}
              </>
            ) : undefined
          }
          helper={canImportAudio ? importDisabledReason ?? t('audioImport.hint') : undefined}
        />
      ) : (
        <ol className={styles.segments}>
          {segments.map((segment) => (
            <li key={segment.id} className={styles.segment}>
              <time className={styles.time} dateTime={segment.recorded_at}>
                {formatTime(segment.recorded_at, 'clock')}
              </time>
              <p className={styles.text}>{segment.text}</p>
            </li>
          ))}
          {statusLabel && (
            <li className={styles.status} aria-live="polite">
              <span className={styles.statusDot} aria-hidden="true" />
              {statusLabel}
              {audioImport && audioImport.sentChunks < audioImport.totalChunks && (
                <Button variant="ghost" size="small" onClick={onCancelImport}>
                  {t('common:actions.cancel')}
                </Button>
              )}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
