import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installObjectUrlStubs } from '../../tests/objectUrlStubs';
import { TINY_WEBP_BYTES } from '../../tests/fixtures/webp';
import { targetDimensions, type ImageEncoder } from '../core/compression';
import type { MemoryItem } from '../core/disk';
import { hasUnsavedWork, initialWorkflowState, useWorkflowStore } from './workflow';

let urls: ReturnType<typeof installObjectUrlStubs>;

const fastEncoder: ImageEncoder = async (_file, options) => {
  const target = targetDimensions(16, 8, options.maxEdge);
  return {
    id: options.id,
    bytes: TINY_WEBP_BYTES,
    width: target.width,
    height: target.height,
    byteSize: TINY_WEBP_BYTES.byteLength,
  };
};

function memory(overrides: Partial<MemoryItem> = {}): MemoryItem {
  const file = new File([new Uint8Array([1, 2, 3, 4])], 'photo.jpg', {
    type: 'image/jpeg',
  });
  return {
    id: 'memory-1',
    file,
    previewUrl: 'blob:preview-1',
    caption: 'Caption',
    pinned: false,
    selected: true,
    width: 16,
    height: 8,
    format: 'jpeg',
    byteSize: file.size,
    ...overrides,
  };
}

function seedDraft(memories: readonly MemoryItem[]): void {
  expect(useWorkflowStore.getState().startDraft('Trip', '#A58CDA')).toBeNull();
  const draft = useWorkflowStore.getState().draft;
  if (draft === null) throw new Error('Expected a draft');
  useWorkflowStore.setState({ draft: { ...draft, memories } });
}

beforeEach(() => {
  urls = installObjectUrlStubs();
  useWorkflowStore.getState().clearDraft();
  useWorkflowStore.setState({ ...initialWorkflowState });
});

afterEach(() => {
  useWorkflowStore.getState().clearDraft();
  urls.restore();
});

describe('writer session', () => {
  it('writes a real archive and exposes only the complete validated result', async () => {
    seedDraft([memory()]);
    const stages: string[] = [];
    const unsubscribe = useWorkflowStore.subscribe((state) => {
      if (state.writer.stage !== null) stages.push(state.writer.stage.type);
    });

    await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    unsubscribe();

    const writer = useWorkflowStore.getState().writer;
    expect(writer.status).toBe('ready');
    expect(writer.error).toBeNull();
    expect(writer.result?.archive.byteSize).toBeGreaterThan(0);
    expect(writer.result?.archive.byteSize).toBeLessThanOrEqual(1_474_560);
    expect(writer.result?.archive.bytes).toBeInstanceOf(Uint8Array);
    expect(writer.result?.encodedImages).toHaveLength(1);
    expect(writer.currentPass).toBe(1);
    expect(writer.passes.at(-1)?.status).toBe('success');
    expect(stages).toContain('validating');
    expect(stages).toContain('packaging');
    expect(stages).toContain('verifying');
    expect(stages.at(-1)).toBe('ready');
  });

  it('clears a completed result on any draft edit', async () => {
    seedDraft([memory()]);
    await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    const revision = useWorkflowStore.getState().revision;
    expect(useWorkflowStore.getState().writer.result).not.toBeNull();

    expect(useWorkflowStore.getState().updateCaption('memory-1', 'Edited')).toBe(true);

    const state = useWorkflowStore.getState();
    expect(state.revision).toBe(revision + 1);
    expect(state.writer.status).toBe('idle');
    expect(state.writer.result).toBeNull();
    expect(state.writer.passes).toEqual([]);
  });

  it('invalidates the result for selection, pin, order, removal, notes, and replacement drafts', async () => {
    seedDraft([
      memory(),
      memory({ id: 'memory-2', file: new File([new Uint8Array(2)], 'two.jpg') }),
    ]);
    const actions: Array<() => void> = [
      () => useWorkflowStore.getState().updateDescription('Notes'),
      () => useWorkflowStore.getState().updateStory('Story'),
      () => useWorkflowStore.getState().toggleSelected('memory-1'),
      () => useWorkflowStore.getState().togglePinned('memory-1'),
      () => useWorkflowStore.getState().moveMemory('memory-1', 1),
      () => useWorkflowStore.getState().removeMemory('memory-1'),
      () => useWorkflowStore.getState().startDraft('Replacement', '#69BEC8'),
    ];

    for (const edit of actions) {
      await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
      expect(useWorkflowStore.getState().writer.result).not.toBeNull();
      edit();
      expect(useWorkflowStore.getState().writer.status).toBe('idle');
      expect(useWorkflowStore.getState().writer.result).toBeNull();
      // Re-seed because one action may have removed/replaced draft content.
      const current = useWorkflowStore.getState().draft;
      if (current === null || current.memories.length === 0) {
        seedDraft([
          memory(),
          memory({ id: 'memory-2', file: new File([new Uint8Array(2)], 'two.jpg') }),
        ]);
      }
    }
  });

  it('starting a new write aborts the prior encoder', async () => {
    seedDraft([memory()]);
    let firstSignal: AbortSignal | undefined;
    let rejectFirst: ((error: Error) => void) | undefined;

    const pendingEncoder: ImageEncoder = (_file, options) => {
      firstSignal = options.signal;
      return new Promise((_resolve, reject) => {
        rejectFirst = reject;
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Writing was canceled.', 'AbortError')),
          { once: true },
        );
      });
    };

    const first = useWorkflowStore.getState().startWrite({ encoder: pendingEncoder });
    await vi.waitFor(() => expect(firstSignal).toBeDefined());
    const second = useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    await second;
    await first;

    expect(firstSignal?.aborted).toBe(true);
    expect(rejectFirst).toBeDefined();
    const writer = useWorkflowStore.getState().writer;
    expect(writer.status).toBe('ready');
    expect(writer.result?.archive.byteSize).toBeGreaterThan(0);
  });

  it('cancel does not expose a partial archive', async () => {
    seedDraft([memory()]);
    const pendingEncoder: ImageEncoder = (_file, options) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Writing was canceled.', 'AbortError')),
          { once: true },
        );
      });

    const writing = useWorkflowStore.getState().startWrite({ encoder: pendingEncoder });
    await vi.waitFor(() => expect(useWorkflowStore.getState().writer.status).toBe('running'));
    useWorkflowStore.getState().cancelWrite();
    await writing;

    const writer = useWorkflowStore.getState().writer;
    expect(writer.status).toBe('canceled');
    expect(writer.result).toBeNull();
    expect(writer.passes).toEqual([]);
  });

  it('cancel restores a previous successful archive for the unchanged draft', async () => {
    seedDraft([memory()]);
    await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    const previous = useWorkflowStore.getState().writer.result;
    expect(previous).not.toBeNull();

    const pendingEncoder: ImageEncoder = (_file, options) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Writing was canceled.', 'AbortError')),
          { once: true },
        );
      });

    const writing = useWorkflowStore.getState().startWrite({ encoder: pendingEncoder });
    await vi.waitFor(() => expect(useWorkflowStore.getState().writer.status).toBe('running'));
    useWorkflowStore.getState().cancelWrite();
    await writing;

    const writer = useWorkflowStore.getState().writer;
    expect(writer.status).toBe('canceled');
    expect(writer.result).toBe(previous);
    expect(writer.result?.archive.byteSize).toBeLessThanOrEqual(1_474_560);
  });

  it('does nothing when there is no draft', async () => {
    await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    expect(useWorkflowStore.getState().writer.status).toBe('idle');
  });
});

describe('unsaved-draft guard', () => {
  it('is unsaved before a save, clean after a save of the same revision, and unsaved again after an edit', async () => {
    seedDraft([memory()]);
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(true);

    await useWorkflowStore.getState().startWrite({ encoder: fastEncoder });
    // A finished write alone is not a save.
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(true);

    useWorkflowStore.getState().markArchiveSaved();
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(false);

    expect(useWorkflowStore.getState().updateCaption('memory-1', 'Edited after save')).toBe(true);
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(true);
  });

  it('ignores a save mark when no archive exists for the current revision', () => {
    seedDraft([memory()]);
    useWorkflowStore.getState().markArchiveSaved();
    expect(useWorkflowStore.getState().savedMark).toBeNull();
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(true);
  });

  it('is clean for an empty draft and after the draft is cleared', () => {
    expect(useWorkflowStore.getState().startDraft('Trip', '#A58CDA')).toBeNull();
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(false);
    seedDraft([memory()]);
    useWorkflowStore.getState().clearDraft();
    expect(hasUnsavedWork(useWorkflowStore.getState())).toBe(false);
  });
});
