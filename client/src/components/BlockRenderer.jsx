import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  Copy,
  Info,
  List,
  Lock,
  Plus,
  Quote,
  Trash2,
} from 'lucide-react';
import {
  BLOCK_TYPES,
  CODE_LANGUAGES,
  CONTAINER_TYPES,
  QUICK_ADD_OPTIONS,
  getConvertibleBlockTypes,
} from '../types/ast.js';
import {
  classifyAstBlockBlur,
  formatSelectionRangeLabel,
  getAstNavigationIntent,
} from '../types/cursorBounds.js';

const HEADING_STYLES = {
  1: 'font-editorial text-[1.75rem] sm:text-[2.1rem] font-semibold leading-[1.18] tracking-[-0.025em] text-ink',
  2: 'font-editorial text-[1.375rem] sm:text-[1.6rem] font-medium leading-[1.24] tracking-[-0.018em] text-ink',
  3: 'font-editorial text-[1.15rem] sm:text-[1.25rem] font-semibold leading-[1.3] tracking-[-0.01em] text-ink',
};

const TYPE_LABELS = {
  [BLOCK_TYPES.HEADING]: 'Heading',
  [BLOCK_TYPES.PARAGRAPH]: 'Paragraph',
  [BLOCK_TYPES.CODE]: 'Code',
  [BLOCK_TYPES.CALLOUT]: 'Callout',
  [BLOCK_TYPES.QUOTE]: 'Quote',
  [BLOCK_TYPES.LIST]: 'List',
  [BLOCK_TYPES.LIST_ITEM]: 'List Item',
};

const TYPE_SHORT_TAGS = {
  [BLOCK_TYPES.HEADING]: 'H',
  [BLOCK_TYPES.PARAGRAPH]: 'P',
  [BLOCK_TYPES.CODE]: 'CODE',
  [BLOCK_TYPES.CALLOUT]: 'NOTE',
  [BLOCK_TYPES.QUOTE]: 'QUOTE',
  [BLOCK_TYPES.LIST]: 'LIST',
  [BLOCK_TYPES.LIST_ITEM]: 'ITEM',
};

function formatRemoteSelectionBadge(collab) {
  const sel = collab.selection;
  if (!sel) return collab.name;
  if (sel.start === sel.end) {
    return `${collab.name} · ${sel.line}:${sel.column}`;
  }
  return `${collab.name} · [${sel.start}..${sel.end}]`;
}

function BlockRenderer({
  node,
  depth = 0,
  parentType = null,
  canMoveUp = false,
  canMoveDown = false,
  locks = {},
  currentUserId = '',
  activeSelection = null,
  collaborators = [],
  newlyCreatedIdRef,
  registerBlockInputRef,
  onUpdate,
  onAddAfter,
  onAddChild,
  onMoveBlock,
  onChangeBlockType,
  onDelete,
  onFocusBlock,
  onBlurBlock,
  onSelectionChange,
  onNavigateAcrossBlocks,
}) {
  const textareaRef = useRef(null);
  const lastLocalContentRef = useRef(node.content);
  const isVerticalKeyNavRef = useRef(false);
  const copyTimerRef = useRef(null);
  const [copied, setCopied] = useState(false);

  const lockInfo = locks[node.blockId] || null;
  const isLockedByOther = Boolean(lockInfo && lockInfo.userId !== currentUserId);
  const isLockedBySelf = Boolean(lockInfo && lockInfo.userId === currentUserId);
  const isActiveBlock = activeSelection?.blockId === node.blockId;

  const remotePresence = collaborators.filter(
    (user) =>
      user.userId !== currentUserId &&
      (user.selection?.blockId === node.blockId || user.activeBlockId === node.blockId)
  );

  const headingLevel = [1, 2, 3].includes(node.attributes?.level)
    ? node.attributes.level
    : 1;
  const codeLanguage = node.attributes?.language || 'javascript';
  const isContainer = CONTAINER_TYPES.has(node.type);

  useEffect(() => {
    const el = textareaRef.current;
    registerBlockInputRef?.(node.blockId, el);
    return () => {
      registerBlockInputRef?.(node.blockId, null);
    };
  }, [node.blockId, registerBlockInputRef]);

  useEffect(() => {
    if (newlyCreatedIdRef?.current === node.blockId && textareaRef.current) {
      textareaRef.current.focus();
      newlyCreatedIdRef.current = null;
    }
  }, [node.blockId, newlyCreatedIdRef]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || !isActiveBlock || typeof document === 'undefined') {
      lastLocalContentRef.current = node.content;
      return;
    }
    if (document.activeElement === el && lastLocalContentRef.current !== node.content) {
      const start = Math.min(activeSelection.start ?? 0, node.content.length);
      const end = Math.min(activeSelection.end ?? start, node.content.length);
      el.setSelectionRange(start, end, activeSelection.direction || 'none');
    }
    lastLocalContentRef.current = node.content;
  }, [node.content, isActiveBlock, activeSelection]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [node.content, headingLevel]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  async function handleCopyCode() {
    try {
      await navigator.clipboard.writeText(node.content || '');
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      setCopied(true);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  function emitSelectionFromElement(el, preservePreferredColumn = false) {
    if (!el || !onSelectionChange) return;
    onSelectionChange(
      node.blockId,
      el.selectionStart ?? 0,
      el.selectionEnd ?? 0,
      el.selectionDirection || 'none',
      { preservePreferredColumn }
    );
  }

  function handleFieldFocus(e) {
    onFocusBlock?.(node.blockId);
    emitSelectionFromElement(e.currentTarget, isVerticalKeyNavRef.current);
  }

  function handleBlockContainerBlur(e) {
    const blurInfo = classifyAstBlockBlur(node.blockId, e.target, e.relatedTarget);
    if (!blurInfo.shouldBlur) return;
    isVerticalKeyNavRef.current = false;
    onBlurBlock?.(node.blockId, blurInfo);
  }

  function handleTextareaKeyDown(e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.key === 'ArrowUp' && canMoveUp && !isLockedByOther) {
        e.preventDefault();
        isVerticalKeyNavRef.current = false;
        onMoveBlock?.(node.blockId, 'up');
        return;
      }
      if (e.key === 'ArrowDown' && canMoveDown && !isLockedByOther) {
        e.preventDefault();
        isVerticalKeyNavRef.current = false;
        onMoveBlock?.(node.blockId, 'down');
        return;
      }
    }

    const isPlainVerticalKey =
      (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey;
    isVerticalKeyNavRef.current = isPlainVerticalKey;

    const intent = getAstNavigationIntent(
      e.currentTarget.value,
      e.currentTarget.selectionStart ?? 0,
      e.currentTarget.selectionEnd ?? 0,
      e.key,
      {
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
      }
    );
    if (intent) {
      onNavigateAcrossBlocks?.(node.blockId, intent, e);
    }
  }

  function getTextareaProps(ariaLabel) {
    const accessibleLabel = isLockedByOther
      ? `${ariaLabel} (locked by ${lockInfo.name})`
      : ariaLabel;
    return {
      ref: textareaRef,
      readOnly: isLockedByOther,
      'aria-readonly': isLockedByOther || undefined,
      value: node.content,
      'aria-label': accessibleLabel,
      onFocus: handleFieldFocus,
      onPointerDown: () => {
        isVerticalKeyNavRef.current = false;
      },
      onSelect: (e) =>
        emitSelectionFromElement(e.currentTarget, isVerticalKeyNavRef.current),
      onKeyUp: (e) => {
        const isPlainVerticalKey =
          (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey;
        emitSelectionFromElement(
          e.currentTarget,
          isPlainVerticalKey || isVerticalKeyNavRef.current
        );
        if (!isPlainVerticalKey) {
          isVerticalKeyNavRef.current = false;
        }
      },
      onMouseUp: (e) => {
        isVerticalKeyNavRef.current = false;
        emitSelectionFromElement(e.currentTarget, false);
      },
      onKeyDown: handleTextareaKeyDown,
      onChange: (e) => {
        isVerticalKeyNavRef.current = false;
        const el = e.currentTarget;
        lastLocalContentRef.current = el.value;
        onUpdate(
          node.blockId,
          { content: el.value },
          el.selectionStart ?? el.value.length,
          el.selectionEnd ?? el.value.length,
          el.selectionDirection || 'none'
        );
      },
    };
  }

  function renderEditorInput() {
    if (node.type === BLOCK_TYPES.HEADING) {
      return (
        <textarea
          {...getTextareaProps(`Heading level ${headingLevel} block`)}
          rows={1}
          placeholder={`Section heading ${headingLevel}`}
          className={`auto-grow-textarea w-full resize-none overflow-hidden border-0 bg-transparent p-0 focus:outline-none placeholder:text-ink-placeholder ${HEADING_STYLES[headingLevel]}`}
        />
      );
    }

    if (node.type === BLOCK_TYPES.CODE) {
      return (
        <div className="code-surface overflow-hidden rounded-[3px] border">
          <div className="flex items-center justify-between border-b border-terminal-rule bg-terminal-bar px-3.5 py-2">
            <div className="flex items-center gap-2">
              <Code2 className="h-3.5 w-3.5 text-terminal-accent" aria-hidden="true" />
              <label htmlFor={`lang-${node.blockId}`} className="visually-hidden">
                Code language
              </label>
              <select
                id={`lang-${node.blockId}`}
                disabled={isLockedByOther}
                value={codeLanguage}
                onChange={(e) =>
                  onUpdate(node.blockId, {
                    attributes: { language: e.target.value },
                  })
                }
                className="font-technical rounded-[2px] border border-terminal-rule bg-terminal px-2 py-0.5 text-[0.75rem] font-medium text-terminal-accent disabled:opacity-60"
              >
                {CODE_LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={handleCopyCode}
              className="font-technical inline-flex items-center gap-1.5 rounded-[2px] border border-terminal-rule px-2 py-0.5 text-[0.6875rem] uppercase tracking-[0.06em] text-terminal-ink hover:border-terminal-accent hover:text-terminal-accent transition-colors"
              aria-label="Copy code snippet"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-terminal-accent" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
            <span className="visually-hidden" aria-live="polite">
              {copied ? 'Code snippet copied to clipboard' : ''}
            </span>
          </div>
          <textarea
            {...getTextareaProps('Code block')}
            rows={3}
            spellCheck={false}
            placeholder="// Write code snippet..."
            className="auto-grow-textarea font-technical w-full resize-none overflow-hidden border-0 bg-transparent px-4 py-3.5 text-[0.84rem] leading-[1.65] text-terminal-ink focus:outline-none placeholder:text-[#989386]"
          />
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.CALLOUT) {
      return (
        <div className="border-l-[3px] border-pine bg-pine-wash/55 px-4 py-3.5">
          <div className="flex items-start gap-2.5">
            <Info
              className="mt-1 h-4 w-4 shrink-0 text-pine"
              aria-hidden="true"
            />
            <textarea
              {...getTextareaProps('Callout block')}
              rows={1}
              placeholder="Architectural note or invariant..."
              className="auto-grow-textarea w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[0.9375rem] font-medium leading-[1.6] text-ink focus:outline-none placeholder:text-ink-placeholder"
            />
          </div>
          {renderNestedChildren('border-pine-line')}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.QUOTE) {
      return (
        <div className="border-l-2 border-rule-strong bg-stone/45 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Quote
              className="mt-1 h-3.5 w-3.5 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <textarea
              {...getTextareaProps('Quote block')}
              rows={1}
              placeholder="Quoted rationale or reference..."
              className="auto-grow-textarea font-editorial w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[1.0625rem] italic leading-[1.6] text-ink-soft focus:outline-none placeholder:text-ink-placeholder"
            />
          </div>
          {renderNestedChildren('border-rule-strong')}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.LIST) {
      return (
        <div className="border-l border-rule pl-4 py-1">
          <div className="mb-2 flex items-center gap-1.5 font-technical text-[0.6875rem] uppercase tracking-[0.1em] text-ink-muted">
            <List className="h-3.5 w-3.5" aria-hidden="true" />
            <span>List</span>
          </div>
          {renderNestedChildren('border-rule', true)}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.LIST_ITEM) {
      return (
        <div className="flex items-start gap-2.5">
          <span
            className="mt-[0.68rem] h-1.5 w-1.5 shrink-0 rounded-[1px] bg-ink-muted"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <textarea
              {...getTextareaProps('List item block')}
              rows={1}
              placeholder="List item..."
              className="auto-grow-textarea w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[0.96875rem] leading-[1.65] text-ink focus:outline-none placeholder:text-ink-placeholder"
            />
            {node.children?.length > 0 && renderNestedChildren('border-rule')}
          </div>
        </div>
      );
    }

    return (
      <textarea
        {...getTextareaProps('Paragraph block')}
        rows={1}
        placeholder="Write specification text..."
        className="auto-grow-textarea w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[0.96875rem] leading-[1.68] text-ink focus:outline-none placeholder:text-ink-placeholder"
      />
    );
  }

  function renderNestedChildren(borderColorClass, listMode = false) {
    const childAddOptions = listMode
      ? [{ type: BLOCK_TYPES.LIST_ITEM, label: 'List Item' }]
      : QUICK_ADD_OPTIONS.slice(0, 4);

    return (
      <div className={`mt-3 space-y-2 border-l ${borderColorClass} pl-4`}>
        {node.children?.map((child, childIdx) => (
          <BlockRenderer
            key={child.blockId}
            node={child}
            depth={depth + 1}
            parentType={node.type}
            canMoveUp={childIdx > 0}
            canMoveDown={childIdx < node.children.length - 1}
            locks={locks}
            currentUserId={currentUserId}
            activeSelection={activeSelection}
            collaborators={collaborators}
            newlyCreatedIdRef={newlyCreatedIdRef}
            registerBlockInputRef={registerBlockInputRef}
            onUpdate={onUpdate}
            onAddAfter={onAddAfter}
            onAddChild={onAddChild}
            onMoveBlock={onMoveBlock}
            onChangeBlockType={onChangeBlockType}
            onDelete={onDelete}
            onFocusBlock={onFocusBlock}
            onBlurBlock={onBlurBlock}
            onSelectionChange={onSelectionChange}
            onNavigateAcrossBlocks={onNavigateAcrossBlocks}
          />
        ))}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          <span className="mr-1 font-technical text-[0.6875rem] uppercase tracking-[0.06em] text-ink-muted">
            Nest:
          </span>
          {childAddOptions.map((opt) => (
            <button
              key={opt.type}
              type="button"
              onClick={() => onAddChild(node.blockId, opt.type)}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule bg-sheet px-2 py-0.5 text-[0.6875rem] font-medium text-ink-soft hover:border-pine hover:text-pine transition-colors"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>{opt.label}</span>
              <span className="visually-hidden">
                {` inside ${TYPE_LABELS[node.type] || node.type} block ${node.order + 1}`}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const siblingAddOptions =
    parentType === BLOCK_TYPES.LIST
      ? [{ type: BLOCK_TYPES.LIST_ITEM, label: 'List Item' }]
      : QUICK_ADD_OPTIONS.slice(0, 4);

  const showHeaderAlways =
    isActiveBlock || isLockedByOther || remotePresence.length > 0;

  return (
    <div
      style={
        isLockedByOther
          ? { borderLeftColor: lockInfo.color }
          : undefined
      }
      onBlur={handleBlockContainerBlur}
      className={`group relative border-l-2 py-2 pl-3.5 pr-1 transition-colors ${
        isLockedByOther
          ? 'bg-ochre-wash/45'
          : isActiveBlock || isLockedBySelf
            ? 'border-l-pine bg-stone/30'
            : 'border-l-transparent hover:border-l-rule'
      }`}
      data-block-id={node.blockId}
      data-block-type={node.type}
      data-active-node={isActiveBlock ? 'true' : undefined}
    >
      <div
        className={`mb-1 flex items-center justify-between gap-2 transition-opacity ${
          showHeaderAlways
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-technical text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-ink-muted">
            {node.type === BLOCK_TYPES.HEADING
              ? `H${headingLevel}`
              : TYPE_SHORT_TAGS[node.type] || node.type}
            <span className="ml-1.5 font-normal text-ink-placeholder">
              #{node.order}
            </span>
          </span>

          {isActiveBlock && (
            <span
              title={
                activeSelection.selectedLineCount > 1
                  ? formatSelectionRangeLabel(activeSelection)
                  : 'Active cursor position in AST block'
              }
              className="font-technical rounded-[2px] border border-pine-line bg-pine-wash px-1.5 py-px text-[0.6875rem] font-medium text-pine"
            >
              {activeSelection.isCollapsed
                ? `Ln ${activeSelection.line}:${activeSelection.column}`
                : `[${activeSelection.start}..${activeSelection.end}]`}
            </span>
          )}

          {node.type === BLOCK_TYPES.HEADING && (
            <div
              className="flex items-center border border-rule bg-sheet"
              role="group"
              aria-label="Heading level"
            >
              {[1, 2, 3].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  disabled={isLockedByOther}
                  aria-pressed={headingLevel === lvl}
                  onClick={() =>
                    onUpdate(node.blockId, { attributes: { level: lvl } })
                  }
                  className={`font-technical px-1.5 py-0.5 text-[0.6875rem] font-medium transition-colors disabled:opacity-50 ${
                    headingLevel === lvl
                      ? 'bg-pine text-sheet'
                      : 'text-ink-soft hover:bg-stone hover:text-ink'
                  }`}
                >
                  H{lvl}
                </button>
              ))}
            </div>
          )}

          {isLockedByOther && (
            <span
              className="font-technical inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[0.6875rem] font-medium text-sheet"
              style={{ backgroundColor: lockInfo.color }}
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              <span>{lockInfo.name}</span>
            </span>
          )}

          {remotePresence.map((collab) => (
            <span
              key={collab.socketId || collab.userId}
              className="font-technical inline-flex items-center gap-1.5 rounded-[2px] border bg-sheet px-1.5 py-0.5 text-[0.6875rem] font-medium"
              style={{
                borderColor: collab.color || '#1d4e4a',
                color: collab.color || '#1d4e4a',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-[1px]"
                style={{ backgroundColor: collab.color || '#1d4e4a' }}
                aria-hidden="true"
              />
              <span>{formatRemoteSelectionBadge(collab)}</span>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-1">
          {getConvertibleBlockTypes(node).length > 0 && onChangeBlockType && (
            <>
              <label htmlFor={`type-${node.blockId}`} className="visually-hidden">
                {`Convert ${TYPE_LABELS[node.type] || 'block'} type`}
              </label>
              <select
                id={`type-${node.blockId}`}
                disabled={isLockedByOther}
                value={node.type}
                onChange={(e) => onChangeBlockType(node.blockId, e.target.value)}
                className="font-technical rounded-[2px] border border-rule bg-sheet px-1.5 py-0.5 text-[0.6875rem] text-ink-soft hover:border-rule-strong hover:text-ink disabled:opacity-40"
              >
                {getConvertibleBlockTypes(node).map((typeOption) => (
                  <option key={typeOption} value={typeOption}>
                    {TYPE_LABELS[typeOption] || typeOption}
                  </option>
                ))}
              </select>
            </>
          )}
          <button
            type="button"
            disabled={isLockedByOther || !canMoveUp}
            onClick={() => onMoveBlock?.(node.blockId, 'up')}
            aria-label={`Move ${TYPE_LABELS[node.type] || 'block'} block up`}
            title="Move block up (Alt+Up)"
            className="inline-flex items-center rounded-[2px] border border-transparent p-0.5 text-ink-muted hover:border-rule hover:bg-stone hover:text-ink disabled:pointer-events-none disabled:opacity-30 transition-colors"
          >
            <ArrowUp className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={isLockedByOther || !canMoveDown}
            onClick={() => onMoveBlock?.(node.blockId, 'down')}
            aria-label={`Move ${TYPE_LABELS[node.type] || 'block'} block down`}
            title="Move block down (Alt+Down)"
            className="inline-flex items-center rounded-[2px] border border-transparent p-0.5 text-ink-muted hover:border-rule hover:bg-stone hover:text-ink disabled:pointer-events-none disabled:opacity-30 transition-colors"
          >
            <ArrowDown className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={isLockedByOther}
            onClick={() => onDelete(node.blockId)}
            aria-label={`Delete ${TYPE_LABELS[node.type] || 'block'} block`}
            className="inline-flex items-center gap-1 rounded-[2px] border border-transparent px-1.5 py-0.5 text-[0.6875rem] font-medium text-ink-muted hover:border-oxblood-line hover:bg-oxblood-wash hover:text-oxblood disabled:pointer-events-none disabled:opacity-30 transition-colors"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Delete</span>
          </button>
        </div>
      </div>

      <div>{renderEditorInput()}</div>

      {!isContainer && node.children?.length > 0 && (
        <div className="mt-2 space-y-2 border-l border-rule pl-4">
          {node.children.map((child, childIdx) => (
            <BlockRenderer
              key={child.blockId}
              node={child}
              depth={depth + 1}
              parentType={node.type}
              canMoveUp={childIdx > 0}
              canMoveDown={childIdx < node.children.length - 1}
              locks={locks}
              currentUserId={currentUserId}
              activeSelection={activeSelection}
              collaborators={collaborators}
              newlyCreatedIdRef={newlyCreatedIdRef}
              registerBlockInputRef={registerBlockInputRef}
              onUpdate={onUpdate}
              onAddAfter={onAddAfter}
              onAddChild={onAddChild}
              onMoveBlock={onMoveBlock}
              onChangeBlockType={onChangeBlockType}
              onDelete={onDelete}
              onFocusBlock={onFocusBlock}
              onBlurBlock={onBlurBlock}
              onSelectionChange={onSelectionChange}
              onNavigateAcrossBlocks={onNavigateAcrossBlocks}
            />
          ))}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-rule/70 pt-1.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
        <span className="mr-1 font-technical text-[0.6875rem] uppercase tracking-[0.06em] text-ink-muted">
          Insert:
        </span>
        {siblingAddOptions.map((opt) => (
          <button
            key={opt.type}
            type="button"
            onClick={() => onAddAfter(node.blockId, opt.type)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-rule bg-sheet px-2 py-0.5 text-[0.6875rem] font-medium text-ink-soft hover:border-pine hover:bg-pine-wash/50 hover:text-pine transition-colors"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>{opt.label}</span>
            <span className="visually-hidden">
              {` after ${TYPE_LABELS[node.type] || node.type} block ${node.order + 1}`}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function areBlockPropsEqual(prev, next) {
  if (prev.node !== next.node) return false;
  if (prev.depth !== next.depth) return false;
  if (prev.parentType !== next.parentType) return false;
  if (prev.canMoveUp !== next.canMoveUp) return false;
  if (prev.canMoveDown !== next.canMoveDown) return false;
  if (prev.currentUserId !== next.currentUserId) return false;

  const prevLock = prev.locks?.[prev.node.blockId];
  const nextLock = next.locks?.[next.node.blockId];
  if (prevLock !== nextLock) return false;

  const prevIsActive = prev.activeSelection?.blockId === prev.node.blockId;
  const nextIsActive = next.activeSelection?.blockId === next.node.blockId;
  if (prevIsActive !== nextIsActive) return false;
  if (
    nextIsActive &&
    (prev.activeSelection?.start !== next.activeSelection?.start ||
      prev.activeSelection?.end !== next.activeSelection?.end ||
      prev.activeSelection?.direction !== next.activeSelection?.direction)
  ) {
    return false;
  }

  const hasRemoteForNode = (list = []) =>
    list.some(
      (user) =>
        user.userId !== next.currentUserId &&
        (user.selection?.blockId === next.node.blockId ||
          user.activeBlockId === next.node.blockId)
    );
  if (
    prev.collaborators !== next.collaborators &&
    (hasRemoteForNode(prev.collaborators) || hasRemoteForNode(next.collaborators))
  ) {
    return false;
  }

  if (
    prev.node.children?.length > 0 &&
    (prev.locks !== next.locks ||
      prev.activeSelection !== next.activeSelection ||
      prev.collaborators !== next.collaborators)
  ) {
    return false;
  }

  return (
    prev.registerBlockInputRef === next.registerBlockInputRef &&
    prev.onUpdate === next.onUpdate &&
    prev.onAddAfter === next.onAddAfter &&
    prev.onAddChild === next.onAddChild &&
    prev.onMoveBlock === next.onMoveBlock &&
    prev.onChangeBlockType === next.onChangeBlockType &&
    prev.onDelete === next.onDelete &&
    prev.onFocusBlock === next.onFocusBlock &&
    prev.onBlurBlock === next.onBlurBlock &&
    prev.onSelectionChange === next.onSelectionChange &&
    prev.onNavigateAcrossBlocks === next.onNavigateAcrossBlocks
  );
}

export default memo(BlockRenderer, areBlockPropsEqual);
