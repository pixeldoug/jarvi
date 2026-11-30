import { useEditor, EditorContent } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import Typography from '@tiptap/extension-typography';
import { UploadSimple } from '@phosphor-icons/react';
import { useEffect, useRef, useCallback, useState, DragEvent, ClipboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './RichTextEditor.module.css';
import { i18n, formatNumber, useFormat, useLocale } from '../../../i18n';
import { Button } from '../Button/Button';
import { EditorToolbar } from './EditorToolbar';
import { SlashCommandExtension } from './SlashCommandMenu';
import { AttachmentRefNode } from './AttachmentRefNode';
import { AttachmentViewer } from '../AttachmentViewer';
import { AttachmentSection } from './AttachmentSection';
import { isSafeAttachmentUrl } from '../../../utils/attachmentUrl';
import {
  dataUrlInfo,
  imageFileToDataUrl,
  readFileAsDataUrl,
} from '../../../utils/imageCompression';

const MAX_FILE_SIZE_MB = 5;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
const FEEDBACK_TIMEOUT_MS = 4000;

type FeedbackTone = 'info' | 'success' | 'error';

interface FeedbackState {
  tone: FeedbackTone;
  message: string;
}

interface AttachmentFile {
  id: string;
  name: string;
  ext: string;
  mimeType: string;
  size: number;
  uploadedAt: Date;
  previewUrl: string;
}

/** Size in the active language (`1,5 KB` / `1.5 KB`). Call when shown. */
function formatFileSize(bytes: number): string {
  const oneDecimal = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (bytes < 1024) return i18n.t('ui:richTextEditor.fileSize.bytes', { size: formatNumber(bytes) });
  if (bytes < 1024 * 1024) {
    return i18n.t('ui:richTextEditor.fileSize.kilobytes', { size: formatNumber(bytes / 1024, oneDecimal) });
  }
  return i18n.t('ui:richTextEditor.fileSize.megabytes', { size: formatNumber(bytes / (1024 * 1024), oneDecimal) });
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/');
}

export interface RichTextEditorProps {
  content: string;
  onChange: (json: string) => void;
  onBlur?: () => void;
  onSave?: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
  placeholder?: string;
  readOnly?: boolean;
  metaEnd?: ReactNode;
  /**
   * `document`: page-like typography, no internal scroll (grows with content,
   * the page scrolls) and a tall click-to-type area. Default: compact field.
   */
  variant?: 'default' | 'document';
  /** Accessible name of the editable area (fixed at mount, like `placeholder`) */
  ariaLabel?: string;
  /** Focus the editor (caret at the end) once after mount */
  autoFocus?: boolean;
}

interface SerializedAttachment {
  id: string;
  name: string;
  ext: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  previewData: string; // base64 data URL
}

function parseContentAndAttachments(raw: string): {
  content: object | string;
  attachments: AttachmentFile[];
} {
  if (!raw) return { content: '', attachments: [] };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.type === 'doc') {
      const serialized: SerializedAttachment[] = Array.isArray(parsed._attachments) ? parsed._attachments : [];
      // Shared notes carry other users' JSON: drop previews that aren't plain data/blob URLs.
      const attachments: AttachmentFile[] = serialized.filter(a => isSafeAttachmentUrl(a?.previewData)).map(a => ({
        id: a.id,
        name: a.name,
        ext: a.ext,
        mimeType: a.mimeType,
        size: a.size,
        uploadedAt: new Date(a.uploadedAt),
        previewUrl: a.previewData,
      }));
      const { _attachments: _removed, ...doc } = parsed;
      return { content: doc, attachments };
    }
    return { content: raw, attachments: [] };
  } catch {
    return { content: raw, attachments: [] };
  }
}

function serializeWithAttachments(
  editorJson: object,
  attachments: AttachmentFile[],
): string {
  const combined: Record<string, unknown> = { ...editorJson };
  if (attachments.length > 0) {
    combined._attachments = attachments.map(a => ({
      id: a.id,
      name: a.name,
      ext: a.ext,
      mimeType: a.mimeType,
      size: a.size,
      uploadedAt: a.uploadedAt.toISOString(),
      previewData: a.previewUrl,
    } satisfies SerializedAttachment));
  }
  return JSON.stringify(combined);
}

function readFileAsBase64(file: File): Promise<string> {
  return readFileAsDataUrl(file);
}

// Override TaskItem to use inline styles so the flex row layout can never be
// broken by external CSS or CSS Module scoping issues.
// Also adds a `subtaskId` attribute so the parent can track which editor task
// item corresponds to which persisted sub-task, and, for a note summary's next
// steps, its stable `stepId` (`data-step-id`), the `taskId` of the task created
// from it (`data-task-id`) and `reviewOf`, the linked step a regeneration could
// not tell it apart from (`data-review-of`). The server owns all three.
const InlineTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      subtaskId: {
        default: null,
        parseHTML: element => element.getAttribute('data-subtask-id') || null,
        renderHTML: attributes => {
          if (!attributes.subtaskId) return {};
          return { 'data-subtask-id': attributes.subtaskId };
        },
      },
      taskId: {
        default: null,
        // Enter on a linked item starts a new, unlinked one (at the item's
        // start, see the Enter shortcut below).
        keepOnSplit: false,
        parseHTML: element => element.getAttribute('data-task-id') || null,
        renderHTML: attributes => {
          if (!attributes.taskId) return {};
          return { 'data-task-id': attributes.taskId };
        },
      },
      stepId: {
        default: null,
        // A split starts a new step (the Enter shortcut keeps the id on the text).
        keepOnSplit: false,
        parseHTML: element => element.getAttribute('data-step-id') || null,
        renderHTML: attributes => {
          if (!attributes.stepId) return {};
          return { 'data-step-id': attributes.stepId };
        },
      },
      reviewOf: {
        default: null,
        keepOnSplit: false,
        parseHTML: element => element.getAttribute('data-review-of') || null,
        renderHTML: attributes => {
          if (!attributes.reviewOf) return {};
          return { 'data-review-of': attributes.reviewOf };
        },
      },
    };
  },

  addKeyboardShortcuts() {
    const shortcuts = this.parent?.() ?? {};
    return {
      ...shortcuts,
      // Enter at the very start of a linked item (`taskId`) or a summary step
      // (`stepId`) adds an empty item above it instead of splitting: a split
      // keeps the attrs on the empty half, so the link, the step's identity and
      // its checked state would leave the text.
      Enter: (props) => {
        const { $from, empty } = this.editor.state.selection;
        const item = $from.depth >= 2 ? $from.node(-1) : null;
        if (
          empty &&
          item?.type.name === this.name &&
          (item.attrs.taskId || item.attrs.stepId) &&
          $from.parentOffset === 0 &&
          $from.parent.content.size > 0 &&
          $from.index(-1) === 0
        ) {
          const blank = item.type.createAndFill();
          if (blank) {
            const at = $from.before(-1);
            return this.editor.commands.command(({ tr }) => {
              tr.insert(at, blank).scrollIntoView();
              return true;
            });
          }
        }
        return shortcuts.Enter ? shortcuts.Enter(props) : false;
      },
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'li',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        'data-type': 'taskItem',
        'data-checked': node.attrs.checked,
        ...(node.attrs.subtaskId ? { 'data-subtask-id': node.attrs.subtaskId } : {}),
        ...(node.attrs.taskId ? { 'data-task-id': node.attrs.taskId } : {}),
        ...(node.attrs.stepId ? { 'data-step-id': node.attrs.stepId } : {}),
        ...(node.attrs.reviewOf ? { 'data-review-of': node.attrs.reviewOf } : {}),
        style: [
          'display:flex',
          'flex-direction:row',
          'align-items:flex-start',
          'gap:8px',
          'margin:2px 0',
          'padding:0',
          'list-style:none',
        ].join(';'),
      }),
      [
        'label',
        {
          contenteditable: 'false',
          style: 'flex-shrink:0;display:flex;padding-top:2px;cursor:pointer;',
        },
        [
          'input',
          {
            type: 'checkbox',
            style: 'width:14px;height:14px;margin:0;accent-color:var(--semantic-control-border-active);cursor:pointer;',
            ...(node.attrs.checked ? { checked: 'checked' } : {}),
          },
        ],
      ],
      ['div', { style: 'flex:1;min-width:0;' }, 0],
    ];
  },
}).configure({ nested: false });

export function RichTextEditor({
  content,
  onChange,
  onBlur,
  onSave,
  onCancel,
  placeholder,
  readOnly = false,
  metaEnd,
  variant = 'default',
  ariaLabel,
  autoFocus = false,
}: RichTextEditorProps) {
  const { t } = useTranslation(['ui', 'common']);
  const { formatDate } = useFormat();
  const locale = useLocale();
  const onChangeRef = useRef(onChange);
  const onBlurRef = useRef(onBlur);
  onChangeRef.current = onChange;
  onBlurRef.current = onBlur;
  // Read by the editor's placeholder / aria-label (configured once at mount),
  // so a new prop or a language switch shows up without rebuilding the editor.
  const placeholderRef = useRef(placeholder);
  const ariaLabelRef = useRef(ariaLabel);
  placeholderRef.current = placeholder;
  ariaLabelRef.current = ariaLabel;

  const wrapperRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const initialParsed = useRef(parseContentAndAttachments(content));
  const [attachments, setAttachments] = useState<AttachmentFile[]>(
    () => initialParsed.current.attachments,
  );
  const [viewedAttachment, setViewedAttachment] = useState<AttachmentFile | null>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const dragCounterRef = useRef(0);

  // Opens the attachment referenced by an inline chip (attachmentRef NodeView).
  const handleOpenAttachmentRef = useCallback((attachmentId: string) => {
    const match = attachmentsRef.current.find((a) => a.id === attachmentId);
    if (match) setViewedAttachment(match);
  }, []);

  const publishFeedback = useCallback((message: string, tone: FeedbackTone = 'info') => {
    setFeedback({ tone, message });
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => {
      setFeedback(null);
    }, FEEDBACK_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: {
          HTMLAttributes: { class: 'code-block' },
        },
      }),
      Underline,
      TaskList,
      InlineTaskItem,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
      }),
      Image.configure({ HTMLAttributes: { class: 'editor-image' } }),
      Placeholder.configure({
        placeholder: () => placeholderRef.current ?? i18n.t('ui:richTextEditor.placeholder'),
      }),
      Typography,
      SlashCommandExtension,
      AttachmentRefNode.configure({ onOpen: handleOpenAttachmentRef }),
    ],
    content: initialParsed.current.content || '',
    editable: !readOnly,
    onUpdate: ({ editor }) => {
      const json = serializeWithAttachments(editor.getJSON(), attachmentsRef.current);
      // Keep lastContentRef in sync so the external-content sync effect
      // does not call setContent() (and reset the cursor) for changes that
      // originated from the editor itself.
      lastContentRef.current = json;
      onChangeRef.current(json);
    },
    onBlur: ({ event }) => {
      const nextFocused = event.relatedTarget as Node | null;
      const movedWithinEditor = !!nextFocused && !!wrapperRef.current?.contains(nextFocused);

      // Only trigger parent blur when focus actually leaves the editor shell.
      if (!movedWithinEditor) {
        onBlurRef.current?.();
      }
    },
    editorProps: {
      attributes: () => ({
        class: 'prosemirror-editor',
        'aria-label': ariaLabelRef.current ?? i18n.t('ui:richTextEditor.ariaLabel'),
        'aria-multiline': 'true',
        'aria-readonly': readOnly ? 'true' : 'false',
        spellcheck: 'true',
      }),
    },
  });

  // Sync external content changes (e.g. task switch)
  const lastContentRef = useRef(content);
  useEffect(() => {
    if (!editor) return;
    if (content === lastContentRef.current) return;
    lastContentRef.current = content;

    const { content: parsed, attachments: parsedAttachments } = parseContentAndAttachments(content);
    if (parsed) {
      editor.commands.setContent(parsed as object, { emitUpdate: false });
    } else {
      editor.commands.clearContent(false);
    }
    setAttachments(parsedAttachments);
  }, [content, editor]);

  // Language switch: a no-op transaction redraws the placeholder and the
  // aria-label (no doc change, so no onUpdate / onChange).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    try {
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
    } catch {
      // View not mounted yet: it reads the current language when it mounts.
    }
  }, [locale, editor]);

  // Focus once after mount (caret at the end). Selection-only transaction, so
  // it does not emit onUpdate / onChange.
  const hasAutoFocusedRef = useRef(false);
  useEffect(() => {
    if (!autoFocus || !editor || hasAutoFocusedRef.current) return;
    hasAutoFocusedRef.current = true;
    editor.commands.focus('end');
  }, [autoFocus, editor]);

  // Update editable state — pass false so setEditable does not emit onUpdate,
  // which would call onChange with the current (possibly empty) doc and
  // kick off a spurious debounced save that overwrites real task content.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly, false);
  }, [readOnly, editor]);

  const insertFile = useCallback(async (file: File) => {
    if (!editor) return;
    if (!editor.isEditable) return;

    if (file.size > MAX_FILE_SIZE_BYTES) {
      publishFeedback(
        i18n.t('ui:richTextEditor.fileTooLarge', { name: file.name, limit: MAX_FILE_SIZE_MB }),
        'error',
      );
      return;
    }

    try {
      if (isImageFile(file)) {
        // Compress/resize before embedding so the inline image data URL stays
        // small (avoids bloating the saved document + downstream payloads).
        const src = await imageFileToDataUrl(file);
        editor.chain().focus().setImage({ src, alt: file.name }).run();
        publishFeedback(i18n.t('ui:richTextEditor.imageInserted', { name: file.name }), 'success');
      } else {
        const src = await readFileAsBase64(file);
        // Insert non-image files as a downloadable link with file info
        const sizeLabel = formatFileSize(file.size);
        editor
          .chain()
          .focus()
          .insertContent({
            type: 'paragraph',
            content: [
              {
                type: 'text',
                marks: [{ type: 'link', attrs: { href: src, title: `${file.name} (${sizeLabel})` } }],
                text: i18n.t('ui:richTextEditor.inlineAttachment', { name: file.name, size: sizeLabel }),
              },
            ],
          })
          .run();
        publishFeedback(i18n.t('ui:richTextEditor.fileAttached', { name: file.name }), 'success');
      }
    } catch {
      publishFeedback(i18n.t('ui:richTextEditor.attachFailed', { name: file.name }), 'error');
    }
  }, [editor, publishFeedback]);

  const handleImageUpload = useCallback(() => {
    if (readOnly) return;

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/gif';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file || !editor) return;
      void insertFile(file);
    };
    input.click();
  }, [editor, insertFile, readOnly]);

  const addFilesAsAttachments = useCallback(async (files: File[]) => {
    if (!files.length) return;
    const newAttachments: AttachmentFile[] = await Promise.all(
      files.map(async file => {
        const dotIdx = file.name.lastIndexOf('.');
        const name = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
        const ext = dotIdx > 0 ? file.name.slice(dotIdx) : '';
        const isImage = file.type.startsWith('image/');
        const previewUrl = isImage
          ? await imageFileToDataUrl(file)
          : await readFileAsBase64(file);
        const { mimeType, size } = isImage
          ? dataUrlInfo(previewUrl)
          : { mimeType: file.type, size: file.size };
        return {
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name,
          ext,
          mimeType,
          size,
          uploadedAt: new Date(),
          previewUrl,
        };
      }),
    );
    setAttachments(prev => {
      const next = [...prev, ...newAttachments];
      if (editor) {
        const json = serializeWithAttachments(editor.getJSON(), next);
        lastContentRef.current = json;
        onChangeRef.current(json);
      }
      return next;
    });
  }, [editor]);

  const handleFileUpload = useCallback(() => {
    if (readOnly) return;

    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = () => {
      void addFilesAsAttachments(Array.from(input.files ?? []));
    };
    input.click();
  }, [addFilesAsAttachments, readOnly]);

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments(prev => {
      const next = prev.filter(a => a.id !== id);
      if (editor) {
        const json = serializeWithAttachments(editor.getJSON(), next);
        lastContentRef.current = json;
        onChangeRef.current(json);
      }
      return next;
    });
  }, [editor]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLDivElement>) => {
    if (readOnly) return;

    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;

    e.preventDefault();
    void addFilesAsAttachments(files);
  }, [addFilesAsAttachments, readOnly]);

  const handleDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (readOnly) return;

    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragging(true);
    }
  }, [readOnly]);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (readOnly) return;

    dragCounterRef.current -= 1;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, [readOnly]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (readOnly) return;

    e.dataTransfer.dropEffect = 'copy';
  }, [readOnly]);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (readOnly) return;

    dragCounterRef.current = 0;
    setIsDragging(false);

    const files = Array.from(e.dataTransfer.files);
    void addFilesAsAttachments(files);
  }, [addFilesAsAttachments, readOnly]);

  const handleSaveClick = useCallback(() => {
    if (!onSave) return;
    void Promise.resolve(onSave());
  }, [onSave]);

  const handleCancelClick = useCallback(() => {
    if (!onCancel) return;
    void Promise.resolve(onCancel());
  }, [onCancel]);

  if (!editor) return null;

  const wrapperClassName = [
    styles.wrapper,
    readOnly ? styles.readOnly : '',
  ].filter(Boolean).join(' ');

  const containerClassName = [
    styles.editorContainer,
    variant === 'document' ? styles.document : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={containerClassName}>
      {!readOnly && (
        <BubbleMenu
          editor={editor}
          shouldShow={({ state }) => !state.selection.empty}
        >
          <EditorToolbar
            editor={editor}
            onImageUpload={handleImageUpload}
            onFileUpload={handleFileUpload}
          />
        </BubbleMenu>
      )}
      <div
        ref={wrapperRef}
        className={wrapperClassName}
        role="group"
        aria-label={ariaLabel ?? t('richTextEditor.groupLabel')}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <div className={styles.editorArea} onPaste={handlePaste} data-has-actions={!readOnly && (onSave || onCancel)}>
          <EditorContent editor={editor} />
        </div>
        {!readOnly && (onSave || onCancel) && (
          <div className={styles.editorActions}>
            <Button
              variant="secondary"
              size="small"
              onClick={handleCancelClick}
              disabled={!onCancel}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              size="small"
              onClick={handleSaveClick}
              disabled={!onSave}
            >
              {t('common:actions.save')}
            </Button>
          </div>
        )}
        {feedback && (
          <p
            className={`${styles.feedback} ${
              feedback.tone === 'error'
                ? styles.feedbackError
                : feedback.tone === 'success'
                  ? styles.feedbackSuccess
                  : styles.feedbackInfo
            }`}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
            aria-live={feedback.tone === 'error' ? 'assertive' : 'polite'}
          >
            {feedback.message}
          </p>
        )}
        {isDragging && (
          <div className={styles.dropOverlay}>
            <div className={styles.dropOverlayContent}>
              <UploadSimple size={40} weight="regular" />
              <span>{t('richTextEditor.dropToAttach')}</span>
            </div>
          </div>
        )}
      </div>

      {attachments.length > 0 && (
        <AttachmentSection
          attachments={attachments}
          onRemove={handleRemoveAttachment}
          onOpen={setViewedAttachment}
          readOnly={readOnly}
          endSlot={metaEnd}
        />
      )}
      {attachments.length === 0 && metaEnd && (
        <div className={styles.attachmentMetaRow}>
          <div />
          <div className={styles.attachmentMetaEnd}>{metaEnd}</div>
        </div>
      )}

      {viewedAttachment && (
        <AttachmentViewer
          attachment={{
            id: viewedAttachment.id,
            name: viewedAttachment.name,
            ext: viewedAttachment.ext,
            mimeType: viewedAttachment.mimeType,
            previewUrl: viewedAttachment.previewUrl,
            subtitle: formatDate(viewedAttachment.uploadedAt, 'dayMonthShortYear'),
          }}
          onClose={() => setViewedAttachment(null)}
          onRemove={() => handleRemoveAttachment(viewedAttachment.id)}
        />
      )}
    </div>
  );
}
