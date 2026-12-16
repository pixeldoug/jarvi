import { Editor } from '@tiptap/react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  CaretDown,
  CheckSquare,
  Code,
  CodeBlock,
  DotsThree,
  ImageSquare,
  LinkSimple,
  ListBullets,
  ListNumbers,
  Paperclip,
  Sparkle,
  TextB,
  TextItalic,
  TextStrikethrough,
  TextUnderline,
} from '@phosphor-icons/react';
import { useState, useRef, useEffect, useCallback, useReducer, MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isComposing } from '../../../lib/keyboard';
import { Button } from '../Button';
import { ListItem } from '../ListItem';
import { toast } from '../Sonner';
import type { TextRewriteAction } from '../../../lib/aiApi';
import { AI_REWRITE_ACTIONS, aiRewriteUnavailableReason, runAiRewrite } from './aiRewrite';
import styles from './RichTextEditor.module.css';

interface EditorToolbarProps {
  editor: Editor;
  onImageUpload: () => void;
  onFileUpload: () => void;
}

// Labels: `ui:editorToolbar.headings.<key>`, resolved in render.
const HEADING_OPTIONS = [
  { key: 'text', level: 0, shortcut: '⌘⌥0', className: styles.headingNormal },
  { key: 'h1', level: 1, shortcut: '⌘⌥1', className: styles.headingH1 },
  { key: 'h2', level: 2, shortcut: '⌘⌥2', className: styles.headingH2 },
  { key: 'h3', level: 3, shortcut: '⌘⌥3', className: styles.headingH3 },
] as const;

const ICON_SIZE = 20;

function normalizeUrl(value: string): string {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) ? value : `https://${value}`;
}

export function EditorToolbar({ editor, onImageUpload, onFileUpload }: EditorToolbarProps) {
  const { t } = useTranslation(['ui', 'common']);
  const [showHeadingMenu, setShowHeadingMenu] = useState(false);
  const [showLinkDialog, setShowLinkDialog] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkPopoverPos, setLinkPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const [headingMenuPos, setHeadingMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [moreMenuPos, setMoreMenuPos] = useState<{ top: number; right: number } | null>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const headingDropdownRef = useRef<HTMLDivElement>(null);
  const linkWrapperRef = useRef<HTMLDivElement>(null);
  const linkDialogRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuDropdownRef = useRef<HTMLDivElement>(null);
  const [showAiMenu, setShowAiMenu] = useState(false);
  const [aiMenuPos, setAiMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const aiRef = useRef<HTMLDivElement>(null);
  const aiMenuRef = useRef<HTMLDivElement>(null);

  // Re-render on every editor transaction (including selection-only changes) so
  // that isActive() and can() always reflect the current selection state.
  const [, forceUpdate] = useReducer(x => x + 1, 0);
  useEffect(() => {
    editor.on('transaction', forceUpdate);
    return () => { editor.off('transaction', forceUpdate); };
  }, [editor]);

  const canUndo = editor.can().chain().focus().undo().run();
  const canRedo = editor.can().chain().focus().redo().run();

  const toolbarButtonClassName = useCallback((isActive = false, isDisabled = false) => {
    return [
      styles.floatingToolbarBtn,
      isActive ? styles.floatingToolbarBtnActive : '',
      isDisabled ? styles.floatingToolbarBtnDisabled : '',
    ].filter(Boolean).join(' ');
  }, []);

  const handleToolbarMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-allow-focus="true"]')) return;
    event.preventDefault();
  }, []);

  const closeLinkDialog = useCallback(() => {
    setShowLinkDialog(false);
    setLinkPopoverPos(null);
  }, []);

  // Close popovers on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        headingRef.current && !headingRef.current.contains(target) &&
        headingDropdownRef.current && !headingDropdownRef.current.contains(target)
      ) {
        setShowHeadingMenu(false);
      }
      if (
        linkWrapperRef.current && !linkWrapperRef.current.contains(target) &&
        linkDialogRef.current && !linkDialogRef.current.contains(target)
      ) {
        closeLinkDialog();
      }
      if (
        moreMenuRef.current && !moreMenuRef.current.contains(target) &&
        moreMenuDropdownRef.current && !moreMenuDropdownRef.current.contains(target)
      ) {
        setShowMoreMenu(false);
      }
      if (
        aiRef.current && !aiRef.current.contains(target) &&
        aiMenuRef.current && !aiMenuRef.current.contains(target)
      ) {
        setShowAiMenu(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [closeLinkDialog]);

  // Keyboard dismiss for toolbar popovers
  useEffect(() => {
    if (!showHeadingMenu && !showLinkDialog && !showMoreMenu && !showAiMenu) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setShowHeadingMenu(false);
      closeLinkDialog();
      setShowMoreMenu(false);
      setShowAiMenu(false);
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [showHeadingMenu, showLinkDialog, showMoreMenu, showAiMenu, closeLinkDialog]);

  // Focus link input when dialog opens.
  useEffect(() => {
    if (!showLinkDialog) return;
    const timeout = window.setTimeout(() => {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timeout);
  }, [showLinkDialog]);

  const applyHeading = useCallback((level: number) => {
    if (level === 0) {
      editor.chain().focus().setParagraph().run();
    } else {
      editor.chain().focus().toggleHeading({ level: level as 1|2|3 }).run();
    }
    setShowHeadingMenu(false);
  }, [editor]);

  const applyUndo = useCallback(() => {
    editor.chain().focus().undo().run();
  }, [editor]);

  const applyRedo = useCallback(() => {
    editor.chain().focus().redo().run();
  }, [editor]);

  const applyLink = useCallback(() => {
    const url = linkUrl.trim();
    if (!url) {
      editor.chain().focus().unsetLink().run();
    } else {
      const href = normalizeUrl(url);
      editor.chain().focus().setLink({ href }).run();
    }
    setLinkUrl('');
    closeLinkDialog();
  }, [editor, linkUrl, closeLinkDialog]);

  const removeLink = useCallback(() => {
    editor.chain().focus().unsetLink().run();
    setLinkUrl('');
    closeLinkDialog();
  }, [editor, closeLinkDialog]);

  const openLinkDialog = useCallback(() => {
    const existing = editor.getAttributes('link').href as string | undefined;
    setLinkUrl(existing ?? '');
    setShowHeadingMenu(false);
    setShowMoreMenu(false);

    const { view } = editor;
    const { from, to } = view.state.selection;
    const startCoords = view.coordsAtPos(from);
    const endCoords = view.coordsAtPos(to);
    const left = Math.min(startCoords.left, endCoords.left);
    setLinkPopoverPos({ top: startCoords.bottom + 8, left });

    setShowLinkDialog(true);
  }, [editor]);

  const aiUnavailableReason = aiRewriteUnavailableReason(editor);

  const applyAiRewrite = useCallback(async (action: TextRewriteAction) => {
    setShowAiMenu(false);
    setAiBusy(true);
    const outcome = await runAiRewrite(editor, action);
    setAiBusy(false);
    if (!outcome.ok) {
      toast.error(outcome.message);
      return;
    }
    toast.success(t('editorToolbar.ai.textUpdated'), {
      hasButton: true,
      duration: 6000,
      action: {
        label: t('common:actions.undo'),
        onClick: () => {
          if (!editor.isDestroyed) editor.chain().focus().undo().run();
        },
      },
    });
  }, [editor, t]);

  const executeAndCloseMoreMenu = useCallback((action: () => void) => {
    action();
    setShowMoreMenu(false);
  }, []);

  const overflowButtonClassName = (isActive = false, isDisabled = false) =>
    [
      styles.moreMenuItem,
      isActive ? styles.moreMenuItemActive : '',
      isDisabled ? styles.moreMenuItemDisabled : '',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    // Prevent mousedown from stealing focus away from the editor while still
    // allowing focus inside the link input.
    <div
      className={styles.floatingToolbar}
      onMouseDown={handleToolbarMouseDown}
      role="toolbar"
      aria-label={t('editorToolbar.label')}
    >
      {/* Font / Heading picker */}
      <div className={styles.headingPickerWrapper} ref={headingRef}>
        <button
          type="button"
          className={`${styles.fontPickerBtn} ${editor.isActive('heading') ? styles.fontPickerBtnActive : ''}`}
          onClick={() => {
            const rect = headingRef.current?.getBoundingClientRect();
            if (rect) setHeadingMenuPos({ top: rect.bottom + 4, left: rect.left });
            setShowHeadingMenu(v => !v);
            closeLinkDialog();
            setShowMoreMenu(false);
          }}
          title={t('editorToolbar.headingLevel')}
          aria-label={t('editorToolbar.headingLevel')}
          aria-expanded={showHeadingMenu}
          aria-haspopup="menu"
        >
          <span>Aa</span>
          <CaretDown size={16} weight="bold" />
        </button>
      </div>

      {showHeadingMenu && headingMenuPos && createPortal(
        <div
          className={styles.headingDropdown}
          ref={headingDropdownRef}
          style={{ top: headingMenuPos.top, left: headingMenuPos.left }}
          role="menu"
          aria-label={t('editorToolbar.headingLevels')}
          data-allow-focus="true"
        >
          {HEADING_OPTIONS.map(opt => {
            const isActive = opt.level === 0
              ? editor.isActive('paragraph') && !editor.isActive('heading')
              : editor.isActive('heading', { level: opt.level });

            return (
              <button
                key={opt.level}
                type="button"
                className={`${styles.headingItem} ${isActive ? styles.headingItemActive : ''}`}
                onClick={() => applyHeading(opt.level)}
                role="menuitemradio"
                aria-checked={isActive}
                data-allow-focus="true"
              >
                <span className={opt.className}>{t(`editorToolbar.headings.${opt.key}`)}</span>
                <span className={styles.headingItemShortcut}>{opt.shortcut}</span>
              </button>
            );
          })}
        </div>,
        document.body,
      )}

      <div className={styles.floatingToolbarDivider} />

      {/* AI actions on the selection (dark tokens, like the toolbar) */}
      <div ref={aiRef} data-theme="dark">
        <Button
          variant="ghost"
          size="small"
          icon={Sparkle}
          iconPosition="left"
          active={showAiMenu}
          disabled={!!aiUnavailableReason}
          loading={aiBusy}
          onClick={() => {
            if (aiBusy || aiUnavailableReason) return;
            const rect = aiRef.current?.getBoundingClientRect();
            if (rect) setAiMenuPos({ top: rect.bottom + 4, left: rect.left });
            setShowAiMenu(v => !v);
            setShowHeadingMenu(false);
            setShowMoreMenu(false);
            closeLinkDialog();
          }}
          title={aiUnavailableReason ?? t('editorToolbar.ai.improveWithAi')}
          aria-haspopup="menu"
          aria-expanded={showAiMenu}
          aria-busy={aiBusy || undefined}
        >
          {aiBusy ? t('editorToolbar.ai.improving') : t('editorToolbar.ai.improve')}
        </Button>
      </div>

      {showAiMenu && aiMenuPos && createPortal(
        <div
          className={styles.moreMenu}
          ref={aiMenuRef}
          style={{ top: aiMenuPos.top, left: aiMenuPos.left }}
          role="menu"
          aria-label={t('editorToolbar.ai.improveWithAi')}
          // Dark like the toolbar it opens from (semantic tokens resolve to dark)
          data-theme="dark"
          // Keep the editor focused (and its selection) while picking an action
          onMouseDown={(event) => event.preventDefault()}
        >
          {AI_REWRITE_ACTIONS.map((action) => (
            <ListItem
              key={action}
              label={t(`aiRewrite.actions.${action}`)}
              onClick={() => void applyAiRewrite(action)}
              buttonProps={{ role: 'menuitem' }}
            />
          ))}
        </div>,
        document.body,
      )}

      <div className={styles.floatingToolbarDivider} />

      {/* Bold */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('bold'))}
        onClick={() => editor.chain().focus().toggleBold().run()}
        title={t('editorToolbar.boldTitle')}
        aria-label={t('editorToolbar.bold')}
        aria-pressed={editor.isActive('bold')}
      >
        <TextB size={ICON_SIZE} weight="regular" />
      </button>

      {/* Italic */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('italic'))}
        onClick={() => editor.chain().focus().toggleItalic().run()}
        title={t('editorToolbar.italicTitle')}
        aria-label={t('editorToolbar.italic')}
        aria-pressed={editor.isActive('italic')}
      >
        <TextItalic size={ICON_SIZE} weight="regular" />
      </button>

      {/* Strikethrough */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('strike'))}
        onClick={() => editor.chain().focus().toggleStrike().run()}
        title={t('editorToolbar.strike')}
        aria-label={t('editorToolbar.strike')}
        aria-pressed={editor.isActive('strike')}
      >
        <TextStrikethrough size={ICON_SIZE} weight="regular" />
      </button>

      <div className={styles.floatingToolbarDivider} />

      {/* Link */}
      <div className={styles.linkDialogAnchor} ref={linkWrapperRef}>
        <button
          type="button"
          className={toolbarButtonClassName(editor.isActive('link'))}
          onClick={openLinkDialog}
          title={t('editorToolbar.link')}
          aria-label={t('editorToolbar.link')}
          aria-expanded={showLinkDialog}
          aria-haspopup="dialog"
          aria-pressed={editor.isActive('link')}
        >
          <LinkSimple size={ICON_SIZE} weight="regular" />
        </button>
      </div>

      {showLinkDialog && linkPopoverPos && createPortal(
        <div
          className={styles.linkPopover}
          ref={linkDialogRef}
          style={{ top: linkPopoverPos.top, left: linkPopoverPos.left }}
          data-allow-focus="true"
          role="dialog"
          aria-label={t('editorToolbar.insertLink')}
        >
          <p className={styles.linkPopoverLabel}>{t('editorToolbar.pasteLink')}</p>
          <input
            ref={linkInputRef}
            className={styles.linkInput}
            type="url"
            value={linkUrl}
            onChange={e => setLinkUrl(e.target.value)}
            placeholder="https://..."
            aria-label={t('editorToolbar.linkUrl')}
            data-allow-focus="true"
            onKeyDown={e => {
              if (isComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                closeLinkDialog();
              }
            }}
          />
          <div className={styles.linkActions} data-allow-focus="true">
            {editor.isActive('link') && (
              <button type="button" className={styles.linkSecondaryBtn} onClick={removeLink} data-allow-focus="true">
                {t('editorToolbar.removeLink')}
              </button>
            )}
            <button type="button" className={styles.linkConfirmBtn} onClick={applyLink} data-allow-focus="true">
              {t('editorToolbar.applyLink')}
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* Ordered list */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('orderedList'))}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        title={t('editorToolbar.orderedList')}
        aria-label={t('editorToolbar.orderedList')}
        aria-pressed={editor.isActive('orderedList')}
      >
        <ListNumbers size={ICON_SIZE} weight="regular" />
      </button>

      {/* Bullet list */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('bulletList'))}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        title={t('editorToolbar.bulletList')}
        aria-label={t('editorToolbar.bulletList')}
        aria-pressed={editor.isActive('bulletList')}
      >
        <ListBullets size={ICON_SIZE} weight="regular" />
      </button>

      <div className={styles.floatingToolbarDivider} />

      <button
        type="button"
        className={toolbarButtonClassName()}
        onClick={onFileUpload}
        title={t('editorToolbar.attachFile')}
        aria-label={t('editorToolbar.attachFile')}
      >
        <Paperclip size={ICON_SIZE} weight="regular" />
      </button>

      {/* Task list */}
      <button
        type="button"
        className={toolbarButtonClassName(editor.isActive('taskList'))}
        onClick={() => editor.chain().focus().toggleTaskList().run()}
        title={t('editorToolbar.taskList')}
        aria-label={t('editorToolbar.taskList')}
        aria-pressed={editor.isActive('taskList')}
      >
        <CheckSquare size={ICON_SIZE} weight="regular" />
      </button>

      <div className={styles.moreMenuAnchor} ref={moreMenuRef}>
        <button
          type="button"
          className={toolbarButtonClassName(showMoreMenu)}
          onClick={() => {
            const rect = moreMenuRef.current?.getBoundingClientRect();
            if (rect) setMoreMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
            setShowMoreMenu(v => !v);
            setShowHeadingMenu(false);
            closeLinkDialog();
          }}
          title={t('common:actions.moreOptions')}
          aria-label={t('common:actions.moreOptions')}
          aria-haspopup="menu"
          aria-expanded={showMoreMenu}
        >
          <DotsThree size={ICON_SIZE} weight="bold" />
        </button>
      </div>

      {showMoreMenu && moreMenuPos && createPortal(
        <div
          className={styles.moreMenu}
          ref={moreMenuDropdownRef}
          style={{ top: moreMenuPos.top, right: moreMenuPos.right }}
          role="menu"
          aria-label={t('editorToolbar.moreFormatting')}
          data-allow-focus="true"
        >
          <button
            type="button"
            className={overflowButtonClassName(false, !canUndo)}
            onClick={() => executeAndCloseMoreMenu(applyUndo)}
            disabled={!canUndo}
            role="menuitem"
            data-allow-focus="true"
          >
            <ArrowCounterClockwise size={ICON_SIZE} weight="regular" />
            <span>{t('common:actions.undo')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName(false, !canRedo)}
            onClick={() => executeAndCloseMoreMenu(applyRedo)}
            disabled={!canRedo}
            role="menuitem"
            data-allow-focus="true"
          >
            <ArrowClockwise size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.redo')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName(editor.isActive('underline'))}
            onClick={() => executeAndCloseMoreMenu(() => editor.chain().focus().toggleUnderline().run())}
            role="menuitemcheckbox"
            aria-checked={editor.isActive('underline')}
            data-allow-focus="true"
          >
            <TextUnderline size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.underline')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName(editor.isActive('strike'))}
            onClick={() => executeAndCloseMoreMenu(() => editor.chain().focus().toggleStrike().run())}
            role="menuitemcheckbox"
            aria-checked={editor.isActive('strike')}
            data-allow-focus="true"
          >
            <TextStrikethrough size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.strike')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName(editor.isActive('code'))}
            onClick={() => executeAndCloseMoreMenu(() => editor.chain().focus().toggleCode().run())}
            role="menuitemcheckbox"
            aria-checked={editor.isActive('code')}
            data-allow-focus="true"
          >
            <Code size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.inlineCode')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName(editor.isActive('codeBlock'))}
            onClick={() => executeAndCloseMoreMenu(() => editor.chain().focus().toggleCodeBlock().run())}
            role="menuitemcheckbox"
            aria-checked={editor.isActive('codeBlock')}
            data-allow-focus="true"
          >
            <CodeBlock size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.codeBlock')}</span>
          </button>
          <button
            type="button"
            className={overflowButtonClassName()}
            onClick={() => executeAndCloseMoreMenu(onImageUpload)}
            role="menuitem"
            data-allow-focus="true"
          >
            <ImageSquare size={ICON_SIZE} weight="regular" />
            <span>{t('editorToolbar.insertImage')}</span>
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
