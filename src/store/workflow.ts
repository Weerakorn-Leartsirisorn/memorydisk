import { create } from 'zustand';
import { decodeImageFile } from '../adapters/imageDecoder';
import {
  createObjectUrl,
  revokeAllObjectUrls,
  revokeObjectUrl,
} from '../adapters/objectUrls';
import { encodeImageFile } from '../adapters/webpEncoder';
import {
  compressDraft,
  type CompressionFailure,
  type CompressionPassRecord,
  type CompressionResult,
  type CompressionStage,
  type CompressionSuccess,
  type ImageEncoder,
} from '../core/compression';
import {
  createDiskDraft,
  type DiskDraft,
  type MemoryItem,
  type TitleError,
} from '../core/disk';
import {
  createMemoryId,
  fitAcceptedToDraft,
  importImageBatch,
  validateCaption,
  validateDescription,
  validateDraftStory,
  type ImageDecoder,
  type ImportBatchResult,
  type ImportProgress,
} from '../core/importer';
import {
  applyReviewDecisions,
  type ApplyReviewResult,
  type ReviewDecisions,
  type ReviewProposals,
} from '../core/curationReview';

export type StepId = 'library' | 'create' | 'import' | 'curate' | 'write' | 'view';

export interface StepInfo {
  readonly id: StepId;
  readonly label: string;
  readonly optional?: boolean;
}

/** Workflow order: Library -> Create disk -> Import -> (AI review) -> Writer -> Viewer. */
export const STEPS: readonly StepInfo[] = [
  { id: 'library', label: 'Library' },
  { id: 'create', label: 'Create disk' },
  { id: 'import', label: 'Import' },
  { id: 'curate', label: 'AI review', optional: true },
  { id: 'write', label: 'Writer' },
  { id: 'view', label: 'Viewer' },
];

export function stepLabel(id: StepId): string {
  return STEPS.find((step) => step.id === id)?.label ?? id;
}

export type WriterStatus = 'idle' | 'running' | 'ready' | 'error' | 'canceled';

/**
 * Writer session tied to a specific draft id and revision. Binary archives
 * and encoded bytes stay as binary objects; they are never serialized.
 */
export interface WriterSession {
  readonly status: WriterStatus;
  readonly draftId: string | null;
  readonly draftRevision: number;
  readonly stage: CompressionStage | null;
  /** One-based pass number currently running, when known. */
  readonly currentPass: number | null;
  readonly passes: readonly CompressionPassRecord[];
  /** Only a complete, validated archive is ever exposed here. */
  readonly result: CompressionSuccess | null;
  readonly error: CompressionFailure | null;
}

export const initialWriterSession: WriterSession = {
  status: 'idle',
  draftId: null,
  draftRevision: 0,
  stage: null,
  currentPass: null,
  passes: [],
  result: null,
  error: null,
};

export interface StartWriteOptions {
  /** Injectable encoder for tests; production uses the browser adapter. */
  readonly encoder?: ImageEncoder;
}

export interface AddImportOptions {
  /** Injectable so tests can use a deterministic decoder. */
  readonly decoder?: ImageDecoder;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: ImportProgress) => void;
  readonly createId?: () => string;
}

export interface WorkflowState {
  step: StepId;
  /** Text for the aria-live region; set on every navigation. */
  announcement: string;
  /** Session-only draft. Binary files are references, never JSON/localStorage. */
  draft: DiskDraft | null;
  /** Monotonic revision; every content edit invalidates older write results. */
  revision: number;
  writer: WriterSession;
  /**
   * The draft revision whose verified archive was saved to the library or
   * downloaded. Any later edit bumps `revision` and makes the draft unsaved again.
   */
  savedMark: { readonly draftId: string; readonly revision: number } | null;
  /** 'disabled' once the server reports AI is not configured, for this session. */
  aiAvailability: 'unknown' | 'disabled';
  navigate: (step: StepId) => void;
  /** Validates and stores a draft, then moves to Import. Returns an error code on failure. */
  startDraft: (title: string, color: string) => TitleError | null;
  /** Decodes a batch and atomically appends accepted items to the draft. */
  addImportBatch: (
    files: readonly File[],
    options?: AddImportOptions,
  ) => Promise<ImportBatchResult>;
  /** Returns false when the update exceeds the format's character limit. */
  updateDescription: (value: string) => boolean;
  updateStory: (value: string) => boolean;
  updateCaption: (id: string, value: string) => boolean;
  toggleSelected: (id: string) => void;
  togglePinned: (id: string) => void;
  moveMemory: (id: string, direction: -1 | 1) => void;
  removeMemory: (id: string) => void;
  /** Starts a real write tied to the current draft revision. */
  startWrite: (options?: StartWriteOptions) => Promise<void>;
  /** Aborts the active write; never exposes a partial archive. */
  cancelWrite: () => void;
  /** Forgets writer state without touching the draft. */
  clearWriter: () => void;
  /** Records that the current writer archive (for the unchanged draft) was saved or exported. */
  markArchiveSaved: () => void;
  /** Discards the draft and releases every preview object URL it owns. */
  clearDraft: () => void;
  setAiDisabled: () => void;
  /**
   * Applies only explicitly accepted AI review decisions to the current
   * draft. Returns null when there is no draft.
   */
  applyCurationReview: (
    proposals: ReviewProposals,
    decisions: ReviewDecisions,
  ) => ApplyReviewResult | null;
}

export const initialWorkflowState = {
  step: 'library' as StepId,
  announcement: '',
  draft: null as DiskDraft | null,
  revision: 0,
  writer: initialWriterSession,
  savedMark: null as { readonly draftId: string; readonly revision: number } | null,
  aiAvailability: 'unknown' as 'unknown' | 'disabled',
};

/**
 * True when the draft holds work that exists nowhere else: content was entered
 * and the current revision has not been saved to the library or exported.
 */
export function hasUnsavedWork(
  state: Pick<WorkflowState, 'draft' | 'revision' | 'savedMark'>,
): boolean {
  const { draft, savedMark } = state;
  if (draft === null) return false;
  const hasContent =
    draft.memories.length > 0 || draft.description.trim() !== '' || draft.story.trim() !== '';
  if (!hasContent) return false;
  return !(
    savedMark !== null && savedMark.draftId === draft.id && savedMark.revision === state.revision
  );
}

interface ActiveWrite {
  readonly token: number;
  readonly controller: AbortController;
  /** A previous successful archive for this same unchanged draft. */
  readonly previousResult: CompressionSuccess | null;
}

let activeWrite: ActiveWrite | null = null;
let nextWriteToken = 1;

type WorkflowSet = (partial: Partial<WorkflowState>) => void;

function abortActiveWrite(): void {
  if (activeWrite === null) return;
  activeWrite.controller.abort();
  activeWrite = null;
}

/**
 * Applies a content edit, bumps the revision, and invalidates any write that
 * was running or completed against older content.
 */
function commitDraftEdit(
  set: WorkflowSet,
  get: () => WorkflowState,
  draft: DiskDraft,
): void {
  abortActiveWrite();
  set({ draft, revision: get().revision + 1, writer: initialWriterSession });
}

function stagePass(stage: CompressionStage): number | null {
  return 'pass' in stage ? stage.pass : null;
}

function revokeDraftPreviews(draft: DiskDraft | null): void {
  if (draft === null) return;
  for (const memory of draft.memories) revokeObjectUrl(memory.previewUrl);
}

function replaceMemory(
  memories: readonly MemoryItem[],
  id: string,
  update: (memory: MemoryItem) => MemoryItem,
): MemoryItem[] {
  return memories.map((memory) => (memory.id === id ? update(memory) : memory));
}

export const useWorkflowStore = create<WorkflowState>()((set, get) => ({
  ...initialWorkflowState,

  navigate: (step) => set({ step, announcement: `Showing ${stepLabel(step)}.` }),

  startDraft: (title, color) => {
    const result = createDiskDraft(title, color, { id: crypto.randomUUID(), now: new Date() });
    if (!result.ok) return result.error;

    // A validated replacement is explicit; release the prior draft's URLs.
    revokeDraftPreviews(get().draft);
    abortActiveWrite();
    set({
      draft: result.draft,
      revision: get().revision + 1,
      writer: initialWriterSession,
      step: 'import',
      announcement: `Draft disk "${result.draft.title}" created. Showing Import.`,
    });
    return null;
  },

  addImportBatch: async (files, options = {}) => {
    const draft = get().draft;
    if (draft === null || files.length === 0) {
      return { accepted: [], rejected: [], canceled: false };
    }

    const draftId = draft.id;
    const baseMemories = draft.memories;
    const result = await importImageBatch(files, {
      existing: baseMemories,
      decoder: options.decoder ?? decodeImageFile,
      createPreviewUrl: createObjectUrl,
      revokePreviewUrl: revokeObjectUrl,
      createId: options.createId ?? createMemoryId,
      signal: options.signal,
      onProgress: options.onProgress,
    });

    const current = get().draft;
    if (result.canceled || current === null || current.id !== draftId) {
      // The batch was canceled or the draft was replaced while decoding.
      for (const item of result.accepted) revokeObjectUrl(item.previewUrl);
      return { ...result, accepted: [], canceled: true };
    }

    let accepted = result.accepted;
    let rejected = result.rejected;

    if (current.memories !== baseMemories) {
      // Explicit edits made while decoding keep their place. Re-check only
      // the incoming items against the current quota.
      const fit = fitAcceptedToDraft(current.memories, accepted);
      const acceptedSet = new Set(fit.accepted);
      for (const item of accepted) {
        if (!acceptedSet.has(item)) revokeObjectUrl(item.previewUrl);
      }
      accepted = fit.accepted;
      rejected = [...rejected, ...fit.rejected];
    }

    if (accepted.length > 0) {
      commitDraftEdit(set, get, {
        ...current,
        memories: [...current.memories, ...accepted],
      });
    }

    return { accepted, rejected, canceled: false };
  },

  updateDescription: (value) => {
    const draft = get().draft;
    if (draft === null || !validateDescription(value)) return false;
    if (draft.description === value) return true;
    commitDraftEdit(set, get, { ...draft, description: value });
    return true;
  },

  updateStory: (value) => {
    const draft = get().draft;
    if (draft === null || !validateDraftStory(value)) return false;
    if (draft.story === value) return true;
    commitDraftEdit(set, get, { ...draft, story: value });
    return true;
  },

  updateCaption: (id, value) => {
    const draft = get().draft;
    if (draft === null || !validateCaption(value)) return false;
    const memory = draft.memories.find((item) => item.id === id);
    if (memory === undefined) return false;
    if (memory.caption === value) return true;
    commitDraftEdit(set, get, {
      ...draft,
      memories: replaceMemory(draft.memories, id, (item) => ({
        ...item,
        caption: value,
      })),
    });
    return true;
  },

  toggleSelected: (id) => {
    const draft = get().draft;
    if (draft === null) return;
    const memory = draft.memories.find((item) => item.id === id);
    if (memory === undefined || memory.pinned) return;
    commitDraftEdit(set, get, {
      ...draft,
      memories: replaceMemory(draft.memories, id, (item) => ({
        ...item,
        selected: !item.selected,
      })),
    });
  },

  togglePinned: (id) => {
    const draft = get().draft;
    if (draft === null) return;
    if (!draft.memories.some((memory) => memory.id === id)) return;
    commitDraftEdit(set, get, {
      ...draft,
      memories: replaceMemory(draft.memories, id, (memory) => {
        const pinned = !memory.pinned;
        // Pinning always restores selection; unpinning leaves selection as-is.
        return { ...memory, pinned, selected: pinned ? true : memory.selected };
      }),
    });
  },

  moveMemory: (id, direction) => {
    const draft = get().draft;
    if (draft === null) return;
    const index = draft.memories.findIndex((memory) => memory.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= draft.memories.length) return;

    const memories = [...draft.memories];
    const current = memories[index];
    const other = memories[target];
    if (current === undefined || other === undefined) return;
    memories[index] = other;
    memories[target] = current;
    commitDraftEdit(set, get, { ...draft, memories });
  },

  removeMemory: (id) => {
    const draft = get().draft;
    if (draft === null) return;
    const memory = draft.memories.find((item) => item.id === id);
    if (memory === undefined) return;
    revokeObjectUrl(memory.previewUrl);
    commitDraftEdit(set, get, {
      ...draft,
      memories: draft.memories.filter((item) => item.id !== id),
    });
  },

  startWrite: async (options = {}) => {
    const draft = get().draft;
    if (draft === null) return;

    // Starting a new write always supersedes an in-flight one.
    abortActiveWrite();

    const revision = get().revision;
    const priorWriter = get().writer;
    const previousResult =
      priorWriter.result !== null &&
      priorWriter.draftId === draft.id &&
      priorWriter.draftRevision === revision
        ? priorWriter.result
        : null;

    const token = nextWriteToken;
    nextWriteToken += 1;
    const controller = new AbortController();
    activeWrite = { token, controller, previousResult };

    const isCurrent = () => activeWrite?.token === token;

    set({
      writer: {
        status: 'running',
        draftId: draft.id,
        draftRevision: revision,
        stage: null,
        currentPass: null,
        passes: [],
        // Kept only so a later failure/cancel can restore it; the UI hides
        // it while this attempt is running.
        result: previousResult,
        error: null,
      },
    });

    let result: CompressionResult;
    try {
      result = await compressDraft(draft, {
        encoder: options.encoder ?? encodeImageFile,
        signal: controller.signal,
        onStage: (stage) => {
          if (!isCurrent()) return;
          const currentPass = stagePass(stage);
          set({
            writer: {
              ...get().writer,
              stage,
              currentPass: currentPass ?? get().writer.currentPass,
            },
          });
        },
        onPass: (record) => {
          if (!isCurrent()) return;
          set({ writer: { ...get().writer, passes: [...get().writer.passes, record] } });
        },
      });
    } catch (cause) {
      result = {
        ok: false,
        error: {
          reason: 'write-failed',
          message: cause instanceof Error ? cause.message : 'The archive could not be written.',
          passes: get().writer.passes,
          smallestArchiveBytes: null,
          lastArchiveBytes: null,
          overBy: null,
          cause,
        },
      };
    }

    if (!isCurrent()) return;
    activeWrite = null;

    const current = get();
    if (current.draft?.id !== draft.id || current.revision !== revision) {
      // A draft edit already reset the session; do not resurrect stale output.
      set({ writer: initialWriterSession });
      return;
    }

    if (result.ok) {
      set({
        writer: {
          status: 'ready',
          draftId: draft.id,
          draftRevision: revision,
          stage: { type: 'ready' },
          currentPass: result.value.pass.index + 1,
          passes: result.value.passes,
          result: result.value,
          error: null,
        },
      });
      return;
    }

    const wasCanceled = result.error.reason === 'canceled';
    set({
      writer: {
        status: wasCanceled ? 'canceled' : 'error',
        draftId: draft.id,
        draftRevision: revision,
        stage: { type: wasCanceled ? 'canceled' : 'error' },
        currentPass: get().writer.currentPass,
        passes: result.error.passes,
        // A failed or canceled new attempt must not expose a partial archive.
        // A complete archive from an earlier successful run on this same
        // unchanged draft remains valid and stays available.
        result: previousResult,
        error: wasCanceled ? null : result.error,
      },
    });
  },

  cancelWrite: () => {
    activeWrite?.controller.abort();
  },

  clearWriter: () => {
    abortActiveWrite();
    set({ writer: initialWriterSession });
  },

  markArchiveSaved: () => {
    const { writer, draft, revision } = get();
    // Only an archive built from exactly the current draft content counts.
    if (
      draft === null ||
      writer.result === null ||
      writer.draftId !== draft.id ||
      writer.draftRevision !== revision
    ) {
      return;
    }
    set({ savedMark: { draftId: draft.id, revision } });
  },

  clearDraft: () => {
    abortActiveWrite();
    revokeDraftPreviews(get().draft);
    // Also drop any decode-fallback URLs that are not part of a draft.
    revokeAllObjectUrls();
    set({
      draft: null,
      revision: get().revision + 1,
      writer: initialWriterSession,
      savedMark: null,
    });
  },
  setAiDisabled: () => set({ aiAvailability: 'disabled' }),
  applyCurationReview: (proposals, decisions) => {
    const draft = get().draft;
    if (draft === null) return null;
    const result = applyReviewDecisions(draft, proposals, decisions);
    if (!result.ok) return result;
    const { value } = result;
    if (value.deselectedIds.length > 0 || value.captionIds.length > 0 || value.storyChanged) {
      commitDraftEdit(set, get, value.draft);
    }
    return result;
  },
}));
