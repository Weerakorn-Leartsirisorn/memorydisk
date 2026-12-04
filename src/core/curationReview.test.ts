import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CurationSuggestions } from './curation';
import {
  applyReviewDecisions,
  deriveProposals,
  initialDecisions,
  mergeStory,
  type Decision,
  type ReviewDecisions,
} from './curationReview';
import type { DiskDraft, MemoryItem } from './disk';

function memory(id: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id,
    file: new File(['x'], `${id}.png`, { type: 'image/png' }),
    previewUrl: `blob:${id}`,
    caption: '',
    pinned: false,
    selected: true,
    width: 10,
    height: 10,
    format: 'png',
    byteSize: 1,
    ...overrides,
  };
}

function draft(memories: MemoryItem[], extra: Partial<DiskDraft> = {}): DiskDraft {
  return {
    id: 'draft',
    title: 'Summer',
    color: '#69BEC8',
    createdAt: '2026-01-01T00:00:00.000Z',
    description: 'My own notes',
    story: '',
    memories,
    ...extra,
  };
}

const idMap = new Map([
  ['img-01', 'a'],
  ['img-02', 'b'],
  ['img-03', 'c'],
]);

const suggestions: CurationSuggestions = {
  selection: [
    { id: 'img-01', keep: false, reason: 'Blurry.' },
    { id: 'img-02', keep: false, reason: 'Duplicate.' },
    { id: 'img-03', keep: true, reason: 'Great.' },
  ],
  similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Same scene.' }],
  captions: [{ id: 'img-03', caption: 'Sunset.' }],
  story: 'A day at the sea.',
};

describe('deriveProposals', () => {
  it('marks pinned items as force-kept and unpinned drops as needing review', () => {
    const current = draft([memory('a', { pinned: true }), memory('b'), memory('c')]);
    const proposals = deriveProposals(current, idMap, suggestions);
    expect(proposals.selection.map((item) => [item.memoryId, item.kind])).toEqual([
      ['a', 'pinned-keep'],
      ['b', 'deselect'],
      ['c', 'keep'],
    ]);
    expect(proposals.similarGroups[0]?.memoryIds).toEqual(['a', 'b']);
    const decisions = initialDecisions(proposals);
    expect(decisions.selection).toEqual({ b: 'pending' });
    expect(decisions.captions.c).toEqual({ decision: 'pending', text: 'Sunset.' });
    expect(decisions.story.decision).toBe('pending');
  });
});

describe('applyReviewDecisions', () => {
  it('applies nothing when every decision is pending (nothing auto-applied)', () => {
    const current = draft([memory('a', { pinned: true }), memory('b'), memory('c')]);
    const proposals = deriveProposals(current, idMap, suggestions);
    const result = applyReviewDecisions(current, proposals, initialDecisions(proposals));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.draft.memories).toEqual(current.memories);
    expect(result.value.draft.story).toBe('');
    expect(result.value.deselectedIds).toEqual([]);
    expect(result.value.protectedPinnedIds).toEqual(['a']);
  });

  it('applies accepted and edited items only, keeps notes, and appends to an existing story', () => {
    const current = draft([memory('a', { pinned: true }), memory('b'), memory('c')], {
      story: 'My story.',
    });
    const proposals = deriveProposals(current, idMap, suggestions);
    const decisions: ReviewDecisions = {
      selection: { b: 'accepted' },
      captions: { c: { decision: 'accepted', text: 'Edited sunset.' } },
      story: { decision: 'accepted', text: 'AI story.' },
    };
    const result = applyReviewDecisions(current, proposals, decisions);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.value.draft.memories.map((item) => [item.id, item]));
    expect(byId.get('a')?.selected).toBe(true);
    expect(byId.get('b')?.selected).toBe(false);
    expect(byId.get('c')?.caption).toBe('Edited sunset.');
    expect(result.value.draft.memories).toHaveLength(3);
    expect(result.value.draft.description).toBe('My own notes');
    expect(result.value.draft.story).toBe('My story.\n\nAI story.');
  });

  it('re-checks pins at apply time and rejects over-long story text', () => {
    const before = draft([memory('a'), memory('b'), memory('c')]);
    const proposals = deriveProposals(before, idMap, suggestions);
    const pinnedLater = draft([memory('a'), memory('b', { pinned: true }), memory('c')]);
    const result = applyReviewDecisions(pinnedLater, proposals, {
      ...initialDecisions(proposals),
      selection: { a: 'accepted', b: 'accepted' },
    });
    expect(result.ok && result.value.draft.memories.find((m) => m.id === 'b')?.selected).toBe(
      true,
    );
    const tooLong = applyReviewDecisions(before, proposals, {
      ...initialDecisions(proposals),
      story: { decision: 'accepted', text: 'x'.repeat(8001) },
    });
    expect(tooLong).toEqual({ ok: false, error: 'story-too-long' });
  });

  it('mergeStory never replaces user text', () => {
    expect(mergeStory('', ' AI ')).toBe('AI');
    expect(mergeStory('Mine\n', 'AI')).toBe('Mine\n\nAI');
    expect(mergeStory('Mine', '   ')).toBe('Mine');
  });

  /**
   * Property: no pinned item loss and no silent removal.
   * **Validates: Requirements 2.3, 3.3, 4.3**
   */
  it('property: pinned stay selected, nothing is removed, only accepted items are deselected', () => {
    const decisionArb = fc.constantFrom<Decision>('pending', 'accepted', 'rejected');
    const itemArb = fc.record({ pinned: fc.boolean(), keep: fc.boolean(), decision: decisionArb });
    fc.assert(
      fc.property(
        fc.array(itemArb, { minLength: 1, maxLength: 20 }),
        fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
        (items, pinLater) => {
          const ids = items.map((_, index) => `m${index}`);
          const map = new Map(ids.map((id, index) => [`img-${String(index + 1).padStart(2, '0')}`, id]));
          const initial = draft(items.map((item, index) => memory(ids[index]!, { pinned: item.pinned })));
          const proposals = deriveProposals(initial, map, {
            selection: items.map((item, index) => ({
              id: `img-${String(index + 1).padStart(2, '0')}`,
              keep: item.keep,
              reason: 'r',
            })),
            similarGroups: [],
            captions: [],
            story: '',
          });
          const selection: Record<string, Decision> = {};
          items.forEach((item, index) => {
            selection[ids[index]!] = item.decision;
          });
          // Pins may change between request and apply.
          const current = draft(
            initial.memories.map((m, index) => ({ ...m, pinned: m.pinned || pinLater[index] === true })),
          );
          const result = applyReviewDecisions(current, proposals, {
            selection,
            captions: {},
            story: { decision: 'pending', text: '' },
          });
          if (!result.ok) return false;
          const after = result.value.draft.memories;
          if (after.length !== current.memories.length) return false;
          return after.every((m, index) => {
            const before = current.memories[index]!;
            if (m.id !== before.id) return false;
            if (before.pinned && !m.selected) return false;
            if (before.selected && !m.selected) {
              return items[index]!.decision === 'accepted' && !items[index]!.keep;
            }
            return m.selected === before.selected;
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});
