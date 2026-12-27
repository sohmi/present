import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { BlockRenderer } from '../../components/BlockRenderer';
import { Brand } from '../../components/Brand';
import { ApiError } from '../../lib/api';
import {
  BLOCK_META,
  BLOCK_TYPES,
  DEFAULT_BLOCK_CONFIGS,
  blockSummary,
  type Block,
  type BlockConfig,
  type BlockType,
} from '../../lib/blocks';
import {
  isStaleDraftError,
  useAddBlock,
  useDeleteBlock,
  useExperience,
  usePublishExperience,
  useReorderBlocks,
  useUpdateBlock,
} from '../../lib/experiences';
import { BlockConfigForm } from './BlockConfigForm';

const secondaryButtonClass =
  'inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-cream px-4 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50';

const primaryButtonClass =
  'inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-5 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60';

interface SortableBlockCardProps {
  block: Block;
  index: number;
  total: number;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onMove: (index: number, direction: -1 | 1) => void;
}

function SortableBlockCard({
  block,
  index,
  total,
  selected,
  disabled,
  onSelect,
  onMove,
}: SortableBlockCardProps) {
  const meta = BLOCK_META[block.type];
  const summary = blockSummary(block);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
    disabled,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onMove(index, -1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onMove(index, 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect();
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      tabIndex={0}
      aria-label={`${meta.label} block: ${summary}. Position ${index + 1} of ${total}.`}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      className={`rounded-card border bg-surface p-4 shadow-soft transition-colors duration-150 sm:p-5 ${
        selected ? 'border-primary ring-2 ring-primary-soft' : 'border-line hover:border-primary/60'
      } ${isDragging ? 'z-20 opacity-80 shadow-card' : ''}`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Drag to reorder ${meta.label.toLowerCase()} block: ${summary}`}
          disabled={disabled}
          className="mt-0.5 inline-flex min-h-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-card border border-line bg-cream px-2.5 text-sm font-bold text-ink-muted transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50 active:cursor-grabbing"
        >
          <span aria-hidden="true" className="tracking-tighter">
            ⋮⋮
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-pill bg-neutral-soft px-2 text-xs font-bold text-neutral-ink">
              {index + 1}
            </span>
            <span
              className={`inline-flex rounded-pill px-2.5 py-1 text-xs font-bold ${meta.badge}`}
            >
              {meta.label}
            </span>
          </div>
          <p className="mt-2 break-words font-display text-lg font-bold">{summary}</p>
          {selected ? (
            <div className="mt-3" data-testid={`canvas-preview-${block.id}`}>
              <BlockRenderer block={block} compact />
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap gap-1.5">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onMove(index, -1);
            }}
            disabled={disabled || index === 0}
            aria-label={`Move ${meta.label.toLowerCase()} block up`}
            className="inline-flex min-h-9 items-center justify-center rounded-pill border border-line bg-cream px-3 text-xs font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            Move up
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onMove(index, 1);
            }}
            disabled={disabled || index === total - 1}
            aria-label={`Move ${meta.label.toLowerCase()} block down`}
            className="inline-flex min-h-9 items-center justify-center rounded-pill border border-line bg-cream px-3 text-xs font-bold text-ink transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            Move down
          </button>
        </div>
      </div>
      <p className="mt-3 text-xs font-semibold text-ink-muted">
        Select the card and press Arrow Up or Arrow Down to reorder from the keyboard.
      </p>
    </li>
  );
}

function EditorShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Brand />
          <Link to="/dashboard" className={secondaryButtonClass}>
            Back to dashboard
          </Link>
        </div>
      </header>
      {children}
    </div>
  );
}

export function Editor() {
  const { id } = useParams<{ id: string }>();
  const experienceQuery = useExperience(id);
  const addBlockMutation = useAddBlock(id ?? '');
  const updateBlockMutation = useUpdateBlock();
  const deleteBlockMutation = useDeleteBlock();
  const reorderBlocksMutation = useReorderBlocks(id ?? '');
  const publishMutation = usePublishExperience(id ?? '');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (experienceQuery.isPending) {
    return (
      <EditorShell>
        <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
          <p role="status" className="text-ink-muted">
            Loading experience…
          </p>
        </main>
      </EditorShell>
    );
  }

  if (experienceQuery.isError) {
    return (
      <EditorShell>
        <main className="mx-auto w-full max-w-shell px-5 py-10 sm:px-8">
          <div
            role="alert"
            className="rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            <p>
              {experienceQuery.error instanceof ApiError
                ? experienceQuery.error.message
                : 'Could not load this experience.'}
            </p>
            <button
              type="button"
              onClick={() => void experienceQuery.refetch()}
              className="mt-3 inline-flex min-h-10 items-center justify-center rounded-pill border border-line bg-surface px-4 text-sm font-bold text-ink hover:border-primary"
            >
              Try again
            </button>
          </div>
        </main>
      </EditorShell>
    );
  }

  const experience = experienceQuery.data;
  const blocks = experience.blocks;
  const activeBlock = blocks.find((block) => block.id === selectedId) ?? blocks[0] ?? null;
  const busy =
    addBlockMutation.isPending ||
    updateBlockMutation.isPending ||
    deleteBlockMutation.isPending ||
    reorderBlocksMutation.isPending ||
    publishMutation.isPending;

  const beginAction = () => {
    setActionError(null);
    setStaleNotice(null);
    setNotice(null);
  };

  const handleMutationError = (error: unknown, fallback: string) => {
    if (isStaleDraftError(error)) {
      setStaleNotice(
        'This experience changed in another tab or request. The latest version has been loaded.',
      );
      return;
    }
    setActionError(error instanceof ApiError ? error.message : fallback);
  };

  const handleAddBlock = async (type: BlockType) => {
    if (busy) {
      return;
    }
    beginAction();
    setConfirmingDeleteId(null);
    const existingIds = new Set(blocks.map((block) => block.id));
    try {
      const updated = await addBlockMutation.mutateAsync({
        draftVersion: experience.draft_version,
        type,
        config: DEFAULT_BLOCK_CONFIGS[type],
      });
      const added = updated.blocks.find((block) => !existingIds.has(block.id));
      if (added) {
        setSelectedId(added.id);
      }
      setNotice(`${BLOCK_META[type].label} block added.`);
    } catch (error) {
      handleMutationError(error, 'Could not add the block.');
    }
  };

  const handleSaveBlock = async (config: BlockConfig): Promise<boolean> => {
    if (!activeBlock || busy) {
      return false;
    }
    beginAction();
    try {
      await updateBlockMutation.mutateAsync({
        blockId: activeBlock.id,
        draftVersion: experience.draft_version,
        config,
      });
      setNotice('Block changes saved.');
      return true;
    } catch (error) {
      handleMutationError(error, 'Could not save the block.');
      return false;
    }
  };

  const handleDeleteBlock = async () => {
    if (!activeBlock || busy) {
      return;
    }
    beginAction();
    try {
      await deleteBlockMutation.mutateAsync({
        blockId: activeBlock.id,
        draftVersion: experience.draft_version,
      });
      setSelectedId(null);
      setConfirmingDeleteId(null);
      setNotice('Block removed.');
    } catch (error) {
      setConfirmingDeleteId(null);
      handleMutationError(error, 'Could not remove the block.');
    }
  };

  const handleReorder = async (blockIds: string[]) => {
    if (busy) {
      return;
    }
    beginAction();
    try {
      await reorderBlocksMutation.mutateAsync({
        draftVersion: experience.draft_version,
        blockIds,
      });
      setNotice('Block order saved.');
    } catch (error) {
      handleMutationError(error, 'Could not reorder the blocks.');
    }
  };

  const moveBlock = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (busy || targetIndex < 0 || targetIndex >= blocks.length) {
      return;
    }
    const ordered = arrayMove(blocks, index, targetIndex).map((block) => block.id);
    void handleReorder(ordered);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) {
      return;
    }
    const oldIndex = blocks.findIndex((block) => block.id === active.id);
    const newIndex = blocks.findIndex((block) => block.id === over.id);
    if (oldIndex < 0 || newIndex < 0) {
      return;
    }
    const ordered = arrayMove(blocks, oldIndex, newIndex).map((block) => block.id);
    void handleReorder(ordered);
  };

  const handlePublish = async () => {
    if (busy) {
      return;
    }
    beginAction();
    try {
      const updated = await publishMutation.mutateAsync(experience.draft_version);
      setNotice(`Published revision ${updated.published_revision}.`);
    } catch (error) {
      handleMutationError(error, 'Could not publish the experience.');
    }
  };

  return (
    <EditorShell>
      <main className="mx-auto w-full max-w-shell px-5 pb-16 pt-7 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
              Experience editor
            </p>
            <h1 className="mt-1 break-words font-display text-3xl font-extrabold sm:text-4xl">
              {experience.title}
            </h1>
            {experience.description ? (
              <p className="mt-2 max-w-2xl text-ink-muted">{experience.description}</p>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-bold">
              <span className="rounded-pill bg-neutral-soft px-3 py-1 text-neutral-ink">
                Draft v{experience.draft_version}
              </span>
              {experience.published_revision > 0 ? (
                <span className="rounded-pill bg-green-soft px-3 py-1 text-green-ink">
                  Published revision {experience.published_revision}
                </span>
              ) : (
                <span className="rounded-pill bg-sunflower-soft px-3 py-1 text-sunflower-ink">
                  Not published yet
                </span>
              )}
              {experience.blocks.length === 0 ? (
                <span className="text-ink-muted">Add at least one block to publish.</span>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to={`/experiences/${experience.id}/preview`} className={secondaryButtonClass}>
              Preview
            </Link>
            <button
              type="button"
              onClick={() => void handlePublish()}
              disabled={busy || blocks.length === 0}
              title={blocks.length === 0 ? 'Add at least one block before publishing.' : undefined}
              className={primaryButtonClass}
            >
              {publishMutation.isPending ? 'Publishing…' : 'Publish'}
            </button>
          </div>
        </div>

        {actionError ? (
          <div
            role="alert"
            className="mt-5 rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            {actionError}
          </div>
        ) : null}
        {staleNotice ? (
          <div
            role="alert"
            className="mt-5 rounded-card border border-sunflower bg-sunflower-soft px-4 py-3 text-sm font-semibold text-sunflower-ink"
          >
            {staleNotice}
          </div>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="mt-5 rounded-card border border-green bg-green-soft px-4 py-3 text-sm font-semibold text-green-ink"
          >
            {notice}
          </p>
        ) : null}

        <div className="mt-6 grid gap-5 lg:grid-cols-[15rem_minmax(0,1fr)_20rem] lg:items-start">
          <aside
            aria-labelledby="block-library-heading"
            className="rounded-card border border-line bg-surface p-5 shadow-soft"
          >
            <h2 id="block-library-heading" className="font-display text-xl font-bold">
              Block library
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Add a block to the end of your draft. Every change is saved immediately.
            </p>
            <div className="mt-4 space-y-3">
              {BLOCK_TYPES.map((type) => {
                const meta = BLOCK_META[type];
                const isAdding =
                  addBlockMutation.isPending && addBlockMutation.variables?.type === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => void handleAddBlock(type)}
                    disabled={busy}
                    className="w-full rounded-card border border-t-4 border-line bg-cream p-4 text-left transition-colors duration-150 hover:border-primary disabled:cursor-not-allowed disabled:opacity-50"
                    data-block-add={type}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-display text-base font-bold">Add {meta.label}</span>
                      <span
                        aria-hidden="true"
                        className="grid h-7 w-7 place-items-center rounded-pill bg-surface text-base font-bold text-ink shadow-soft"
                      >
                        +
                      </span>
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-ink-muted">
                      {isAdding ? 'Adding…' : meta.blurb}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-5 rounded-card bg-cream px-3 py-2 text-xs leading-relaxed text-ink-muted">
              Reorder blocks by dragging the grip, with the Move up / Move down buttons, or by
              focusing a card and pressing Arrow Up / Arrow Down.
            </p>
          </aside>

          <section aria-labelledby="canvas-heading" className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="canvas-heading" className="font-display text-xl font-bold">
                Canvas
              </h2>
              <p className="text-xs font-semibold text-ink-muted">
                {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}
              </p>
            </div>

            {blocks.length === 0 ? (
              <div className="mt-3 rounded-card border border-dashed border-line bg-surface p-8 text-center">
                <p className="font-display text-lg font-bold">Your canvas is empty</p>
                <p className="mt-1 text-sm text-ink-muted">
                  Add a Welcome, Content, Poll, or Emoji battle block from the library to get
                  started.
                </p>
              </div>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
              >
                <SortableContext
                  items={blocks.map((block) => block.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <ul aria-label="Draft blocks" className="mt-3 space-y-3">
                    {blocks.map((block, index) => (
                      <SortableBlockCard
                        key={block.id}
                        block={block}
                        index={index}
                        total={blocks.length}
                        selected={activeBlock?.id === block.id}
                        disabled={busy}
                        onSelect={() => {
                          setSelectedId(block.id);
                          setConfirmingDeleteId(null);
                        }}
                        onMove={moveBlock}
                      />
                    ))}
                  </ul>
                </SortableContext>
              </DndContext>
            )}
          </section>

          <aside
            aria-labelledby="configure-heading"
            className="rounded-card border border-line bg-surface p-5 shadow-soft lg:sticky lg:top-5"
          >
            <h2 id="configure-heading" className="font-display text-xl font-bold">
              Configure block
            </h2>
            {activeBlock ? (
              <>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex rounded-pill px-2.5 py-1 text-xs font-bold ${BLOCK_META[activeBlock.type].badge}`}
                  >
                    {BLOCK_META[activeBlock.type].label}
                  </span>
                  <span className="text-xs font-semibold text-ink-muted">
                    Block {activeBlock.position + 1} of {blocks.length}
                  </span>
                </div>
                <BlockConfigForm
                  key={`${activeBlock.id}:${JSON.stringify(activeBlock.config)}`}
                  block={activeBlock}
                  disabled={busy}
                  saving={
                    updateBlockMutation.isPending &&
                    updateBlockMutation.variables?.blockId === activeBlock.id
                  }
                  onSave={handleSaveBlock}
                />

                <div className="mt-6 border-t border-line pt-4">
                  {confirmingDeleteId === activeBlock.id ? (
                    <div>
                      <p className="text-sm font-semibold">
                        Remove this {BLOCK_META[activeBlock.type].label.toLowerCase()} block? The
                        remaining blocks will close the gap.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDeleteBlock()}
                          disabled={busy}
                          className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary-strong px-4 text-sm font-bold text-white transition-colors duration-150 hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deleteBlockMutation.isPending ? 'Removing…' : 'Confirm remove'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          disabled={busy}
                          className={secondaryButtonClass}
                        >
                          Keep block
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteId(activeBlock.id)}
                      disabled={busy}
                      className={secondaryButtonClass}
                    >
                      Remove block
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p className="mt-3 text-sm text-ink-muted">
                Add a block, then select it on the canvas to configure its content here.
              </p>
            )}
          </aside>
        </div>
      </main>
    </EditorShell>
  );
}
