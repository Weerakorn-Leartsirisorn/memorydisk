import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installObjectUrlStubs } from '../../tests/objectUrlStubs';
import { draftTotals, type DecodedImage, type ImageDecoder } from '../core/importer';
import { initialWorkflowState, useWorkflowStore } from './workflow';

const decoder: ImageDecoder = async () => ({ width: 12, height: 8 });
let urls: ReturnType<typeof installObjectUrlStubs>;

function file(name: string, bytes = 10): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' });
}

function startDraft() {
  expect(useWorkflowStore.getState().startDraft('Trip', '#A58CDA')).toBeNull();
  const draft = useWorkflowStore.getState().draft;
  if (draft === null) throw new Error('Expected a draft');
  return draft;
}

async function addImages(names: readonly string[]) {
  const files = names.map((name) => file(name));
  const result = await useWorkflowStore.getState().addImportBatch(files, { decoder });
  expect(result.canceled).toBe(false);
  return result;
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

describe('workflow draft editing', () => {
  it('adds decoded images with generated safe ids and source metadata', async () => {
    startDraft();
    const result = await addImages(['one.jpg', 'two.jpg']);
    const draft = useWorkflowStore.getState().draft;

    expect(result.accepted).toHaveLength(2);
    expect(draft?.memories.map((memory) => memory.file.name)).toEqual(['one.jpg', 'two.jpg']);
    expect(draft?.memories[0]).toMatchObject({
      caption: '',
      pinned: false,
      selected: true,
      width: 12,
      height: 8,
      format: 'jpeg',
      byteSize: 10,
    });
    expect(draft?.memories[0]?.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    expect(draft?.memories[0]?.id).not.toBe(draft?.memories[1]?.id);
  });

  it('updates description and story while enforcing code-point limits', () => {
    startDraft();
    const store = useWorkflowStore.getState();

    expect(store.updateDescription('A summer worth remembering.')).toBe(true);
    expect(store.updateStory('We walked along the beach.')).toBe(true);
    expect(useWorkflowStore.getState().draft).toMatchObject({
      description: 'A summer worth remembering.',
      story: 'We walked along the beach.',
    });

    expect(store.updateDescription('a'.repeat(1001))).toBe(false);
    expect(store.updateStory('a'.repeat(8001))).toBe(false);
    expect(useWorkflowStore.getState().draft?.description).toBe('A summer worth remembering.');
  });

  it('updates captions and rejects over-limit captions without losing the old value', async () => {
    startDraft();
    await addImages(['one.jpg']);
    const id = useWorkflowStore.getState().draft?.memories[0]?.id;
    if (id === undefined) throw new Error('Expected memory');

    expect(useWorkflowStore.getState().updateCaption(id, 'First day.')).toBe(true);
    expect(useWorkflowStore.getState().draft?.memories[0]?.caption).toBe('First day.');
    expect(useWorkflowStore.getState().updateCaption(id, '😀'.repeat(501))).toBe(false);
    expect(useWorkflowStore.getState().draft?.memories[0]?.caption).toBe('First day.');
  });

  it('pins and selects, prevents unselecting pinned items, and allows unselect after unpin', async () => {
    startDraft();
    await addImages(['one.jpg']);
    const id = useWorkflowStore.getState().draft?.memories[0]?.id;
    if (id === undefined) throw new Error('Expected memory');
    const store = useWorkflowStore.getState();

    store.toggleSelected(id);
    expect(useWorkflowStore.getState().draft?.memories[0]?.selected).toBe(false);

    store.togglePinned(id);
    expect(useWorkflowStore.getState().draft?.memories[0]).toMatchObject({
      pinned: true,
      selected: true,
    });

    store.toggleSelected(id);
    expect(useWorkflowStore.getState().draft?.memories[0]?.selected).toBe(true);

    store.togglePinned(id);
    store.toggleSelected(id);
    expect(useWorkflowStore.getState().draft?.memories[0]).toMatchObject({
      pinned: false,
      selected: false,
    });
  });

  it('reorders with move actions and computes aggregate source/selected totals', async () => {
    startDraft();
    await addImages(['one.jpg', 'two.jpg', 'three.jpg']);
    const ids = useWorkflowStore.getState().draft?.memories.map((memory) => memory.id) ?? [];
    const second = ids[1];
    if (second === undefined) throw new Error('Expected second memory');

    useWorkflowStore.getState().toggleSelected(second);
    useWorkflowStore.getState().moveMemory(second, -1);
    const reordered = useWorkflowStore.getState().draft?.memories ?? [];
    expect(reordered.map((memory) => memory.id)).toEqual([ids[1], ids[0], ids[2]]);
    expect(draftTotals(useWorkflowStore.getState().draft)).toEqual({
      count: 3,
      byteSize: 30,
      selectedCount: 2,
      selectedByteSize: 20,
    });
  });

  it('revokes the preview URL on removal', async () => {
    startDraft();
    await addImages(['one.jpg']);
    const memory = useWorkflowStore.getState().draft?.memories[0];
    if (memory === undefined) throw new Error('Expected memory');

    useWorkflowStore.getState().removeMemory(memory.id);
    expect(useWorkflowStore.getState().draft?.memories).toEqual([]);
    expect(urls.revoke).toHaveBeenCalledWith(memory.previewUrl);
  });

  it('revokes old previews when a new draft replaces the draft', async () => {
    startDraft();
    await addImages(['one.jpg']);
    const oldUrl = useWorkflowStore.getState().draft?.memories[0]?.previewUrl;
    if (oldUrl === undefined) throw new Error('Expected preview URL');

    startDraft();
    expect(urls.revoke).toHaveBeenCalledWith(oldUrl);
    expect(useWorkflowStore.getState().draft?.memories).toEqual([]);
  });

  it('clears the draft and revokes all previews', async () => {
    startDraft();
    await addImages(['one.jpg']);
    const previewUrl = useWorkflowStore.getState().draft?.memories[0]?.previewUrl;
    if (previewUrl === undefined) throw new Error('Expected preview URL');

    useWorkflowStore.getState().clearDraft();
    expect(useWorkflowStore.getState().draft).toBeNull();
    expect(urls.revoke).toHaveBeenCalledWith(previewUrl);
  });

  it('leaves committed items untouched when a later batch is canceled', async () => {
    startDraft();
    await addImages(['committed.jpg']);
    const before = useWorkflowStore.getState().draft?.memories;
    const controller = new AbortController();
    let calls = 0;

    const cancelingDecoder: ImageDecoder = () => {
      calls += 1;
      if (calls === 2) controller.abort();
      return Promise.resolve({ width: 5, height: 5 } satisfies DecodedImage);
    };

    const result = await useWorkflowStore.getState().addImportBatch(
      [file('pending-1.jpg'), file('pending-2.jpg')],
      { decoder: cancelingDecoder, signal: controller.signal },
    );

    expect(result.canceled).toBe(true);
    expect(useWorkflowStore.getState().draft?.memories).toEqual(before);
    expect(useWorkflowStore.getState().draft?.memories.map((memory) => memory.file.name)).toEqual([
      'committed.jpg',
    ]);
  });
});
