import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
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
} from '../types/ast.js';
import { getAstNavigationIntent } from '../types/cursorBounds.js';

const HEADING_STYLES = {
  1: 'text-2xl sm:text-3xl font-bold tracking-tight text-slate-900',
  2: 'text-xl sm:text-2xl font-semibold tracking-tight text-slate-900',
  3: 'text-lg font-semibold text-slate-800',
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

function formatRemoteSelectionBadge(collab) {
  const sel = collab.selection;
  if (!sel) return collab.name;
  if (sel.start === sel.end) {
    return `${collab.name} · Ln ${sel.line}:${sel.column}`;
  }
  return `${collab.name} · [${sel.start}..${sel.end}]`;
}

function BlockRenderer({
  node,
  depth = 0,
  parentType = null,
  locks = {},
  currentUserId = '',
  activeSelection = null,
  collaborators = [],
  newlyCreatedIdRef,
  registerBlockInputRef,
  onUpdate,
  onAddAfter,
  onAddChild,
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

  function handleFieldBlur() {
    isVerticalKeyNavRef.current = false;
    onBlurBlock?.(node.blockId);
  }

  function handleTextareaKeyDown(e) {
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
    return {
      ref: textareaRef,
      readOnly: isLockedByOther,
      value: node.content,
      'aria-label': ariaLabel,
      onFocus: handleFieldFocus,
      onBlur: handleFieldBlur,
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
          placeholder={`Heading ${headingLevel}`}
          className={`auto-grow-textarea w-full resize-none overflow-hidden bg-transparent border-0 p-0 focus:outline-none placeholder:text-slate-300 ${HEADING_STYLES[headingLevel]}`}
        />
      );
    }

    if (node.type === BLOCK_TYPES.CODE) {
      return (
        <div className="code-surface rounded-lg border border-slate-800 shadow-xs overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800 bg-slate-950/60">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-indigo-400" aria-hidden="true" />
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
                className="rounded bg-slate-800 px-2 py-0.5 text-xs font-medium text-indigo-200 border border-slate-700 disabled:opacity-60"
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
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
              aria-label="Copy code snippet"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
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
            className="auto-grow-textarea w-full resize-none overflow-hidden bg-transparent px-4 py-3 font-mono text-sm leading-6 text-slate-100 border-0 focus:outline-none placeholder:text-slate-500"
          />
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.CALLOUT) {
      return (
        <div className="rounded-lg border border-indigo-200 border-l-4 border-l-indigo-500 bg-indigo-50/55 p-4">
          <div className="flex items-start gap-2.5">
            <Info
              className="w-4 h-4 text-indigo-600 mt-1 shrink-0"
              aria-hidden="true"
            />
            <textarea
              {...getTextareaProps('Callout block')}
              rows={1}
              placeholder="Callout summary or architectural note..."
              className="auto-grow-textarea w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-sm sm:text-base font-medium leading-relaxed text-slate-800 focus:outline-none placeholder:text-indigo-300"
            />
          </div>
          {renderNestedChildren('border-indigo-200')}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.QUOTE) {
      return (
        <div className="rounded-r-lg border-l-4 border-slate-300 bg-slate-100/70 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Quote
              className="w-4 h-4 text-slate-400 mt-1 shrink-0"
              aria-hidden="true"
            />
            <textarea
              {...getTextareaProps('Quote block')}
              rows={1}
              placeholder="Quoted rationale or reference..."
              className="auto-grow-textarea w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-base italic leading-relaxed text-slate-700 focus:outline-none placeholder:text-slate-400"
            />
          </div>
          {renderNestedChildren('border-slate-300')}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.LIST) {
      return (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 mb-2">
            <List className="w-3.5 h-3.5" aria-hidden="true" />
            <span>List container</span>
          </div>
          {renderNestedChildren('border-slate-200', true)}
        </div>
      );
    }

    if (node.type === BLOCK_TYPES.LIST_ITEM) {
      return (
        <div className="flex items-start gap-2.5">
          <span
            className="mt-2.5 h-1.5 w-1.5 rounded-full bg-slate-400 shrink-0"
            aria-hidden="true"
          />
          <div className="flex-1 min-w-0">
            <textarea
              {...getTextareaProps('List item block')}
              rows={1}
              placeholder="List item..."
              className="auto-grow-textarea w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-base leading-relaxed text-slate-700 focus:outline-none placeholder:text-slate-300"
            />
            {node.children?.length > 0 && renderNestedChildren('border-slate-200')}
          </div>
        </div>
      );
    }

    return (
      <textarea
        {...getTextareaProps('Paragraph block')}
        rows={1}
        placeholder="Write specification text..."
        className="auto-grow-textarea w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-base leading-relaxed text-slate-700 focus:outline-none placeholder:text-slate-300"
      />
    );
  }

  function renderNestedChildren(borderColorClass, listMode = false) {
    const childAddOptions = listMode
      ? [{ type: BLOCK_TYPES.LIST_ITEM, label: 'List Item' }]
      : QUICK_ADD_OPTIONS.slice(0, 4);

    return (
      <div className={`mt-3 pl-4 border-l-2 ${borderColorClass} space-y-2`}>
        {node.children?.map((child) => (
          <BlockRenderer
            key={child.blockId}
            node={child}
            depth={depth + 1}
            parentType={node.type}
            locks={locks}
            currentUserId={currentUserId}
            activeSelection={activeSelection}
            collaborators={collaborators}
            newlyCreatedIdRef={newlyCreatedIdRef}
            registerBlockInputRef={registerBlockInputRef}
            onUpdate={onUpdate}
            onAddAfter={onAddAfter}
            onAddChild={onAddChild}
            onDelete={onDelete}
            onFocusBlock={onFocusBlock}
            onBlurBlock={onBlurBlock}
            onSelectionChange={onSelectionChange}
            onNavigateAcrossBlocks={onNavigateAcrossBlocks}
          />
        ))}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-[11px] font-medium text-slate-400 mr-1">
            Nest inside:
          </span>
          {childAddOptions.map((opt) => (
            <button
              key={opt.type}
              type="button"
              onClick={() => onAddChild(node.blockId, opt.type)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-700 transition-colors"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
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

  return (
    <div
      style={
        isLockedByOther
          ? { borderColor: lockInfo.color }
          : isActiveBlock || isLockedBySelf
            ? { borderColor: '#818cf8' }
            : undefined
      }
      className={`group relative rounded-xl border px-3 py-2.5 transition-colors ${
        isLockedByOther
          ? 'bg-amber-50/40'
          : isActiveBlock
            ? 'bg-white ring-1 ring-indigo-100'
            : 'border-transparent hover:border-slate-200/80 focus-within:border-indigo-200/80 bg-white/70 hover:bg-white focus-within:bg-white'
      }`}
      data-block-id={node.blockId}
      data-block-type={node.type}
      data-active-node={isActiveBlock ? 'true' : undefined}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
            {TYPE_LABELS[node.type] || node.type}
            {node.type === BLOCK_TYPES.HEADING ? ` H${headingLevel}` : ''}
          </span>
          <span className="text-[11px] font-mono text-slate-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
            #{node.order}
          </span>
          {isActiveBlock && (
            <span className="inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-700 border border-indigo-200">
              {activeSelection.isCollapsed
                ? `Ln ${activeSelection.line}:${activeSelection.column}`
                : `[${activeSelection.start}..${activeSelection.end}]`}
            </span>
          )}
          {node.type === BLOCK_TYPES.HEADING && (
            <div
              className="flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 p-0.5 opacity-60 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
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
                  className={`rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                    headingLevel === lvl
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  H{lvl}
                </button>
              ))}
            </div>
          )}
          {isLockedByOther && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-white shadow-2xs"
              style={{ backgroundColor: lockInfo.color }}
            >
              <Lock className="w-3 h-3" aria-hidden="true" />
              <span>Editing: {lockInfo.name}</span>
            </span>
          )}
          {remotePresence.map((collab) => (
            <span
              key={collab.socketId || collab.userId}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium bg-white"
              style={{
                borderColor: collab.color || '#4f46e5',
                color: collab.color || '#4f46e5',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: collab.color || '#4f46e5' }}
                aria-hidden="true"
              />
              <span>{formatRemoteSelectionBadge(collab)}</span>
            </span>
          ))}
        </div>

        <button
          type="button"
          disabled={isLockedByOther}
          onClick={() => onDelete(node.blockId)}
          aria-label={`Delete ${TYPE_LABELS[node.type] || 'block'} block`}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-400 hover:bg-rose-50 hover:text-rose-600 opacity-50 group-hover:opacity-100 group-focus-within:opacity-100 disabled:opacity-30 disabled:pointer-events-none transition-all"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Delete</span>
        </button>
      </div>

      <div>{renderEditorInput()}</div>

      {!isContainer && node.children?.length > 0 && (
        <div className="mt-2 pl-4 border-l-2 border-slate-200 space-y-2">
          {node.children.map((child) => (
            <BlockRenderer
              key={child.blockId}
              node={child}
              depth={depth + 1}
              parentType={node.type}
              locks={locks}
              currentUserId={currentUserId}
              activeSelection={activeSelection}
              collaborators={collaborators}
              newlyCreatedIdRef={newlyCreatedIdRef}
              registerBlockInputRef={registerBlockInputRef}
              onUpdate={onUpdate}
              onAddAfter={onAddAfter}
              onAddChild={onAddChild}
              onDelete={onDelete}
              onFocusBlock={onFocusBlock}
              onBlurBlock={onBlurBlock}
              onSelectionChange={onSelectionChange}
              onNavigateAcrossBlocks={onNavigateAcrossBlocks}
            />
          ))}
        </div>
      )}

      <div className="mt-2.5 pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5 opacity-45 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
        {siblingAddOptions.map((opt) => (
          <button
            key={opt.type}
            type="button"
            onClick={() => onAddAfter(node.blockId, opt.type)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 transition-colors"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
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
    prev.onDelete === next.onDelete &&
    prev.onFocusBlock === next.onFocusBlock &&
    prev.onBlurBlock === next.onBlurBlock &&
    prev.onSelectionChange === next.onSelectionChange &&
    prev.onNavigateAcrossBlocks === next.onNavigateAcrossBlocks
  );
}

export default memo(BlockRenderer, areBlockPropsEqual);
