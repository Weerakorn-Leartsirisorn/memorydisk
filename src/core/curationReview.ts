import type { CurationSuggestions } from './curation';
import type { DiskDraft, MemoryItem } from './disk';
import { validateCaption, validateDraftStory } from './importer';

/**
 * Human review of AI suggestions. Everything here is pure: proposals are
 * derived from validated suggestions, and only decisions the user explicitly
 * accepted are ever applied. Pinned memories are never deselected, memories
 * are never removed from the draft, and the user's description is never
 * touched.
 */

export type Decision = 'pending' | 'accepted' | 'rejected';

export type SelectionProposalKind =
  /** AI agrees with the current selection; informational only. */
  | 'keep'
  /** AI suggests deselecting; requires an explicit per-item accept. */
  | 'deselect'
  /** AI suggested deselecting a pinned memory; it is force-kept. */
  | 'pinned-keep';

export interface SelectionProposal {
  readonly memoryId: string;
  readonly thumbId: string;
  readonly kind: SelectionProposalKind;
  readonly reason: string;
}

export interface CaptionProposal {
  readonly memoryId: string;
  readonly thumbId: string;
  readonly suggested: string;
}

export interface SimilarGroupProposal {
  readonly memoryIds: readonly string[];
  readonly note: string;
}

export interface ReviewProposals {
  readonly selection: readonly SelectionProposal[];
  readonly captions: readonly CaptionProposal[];
  readonly similarGroups: readonly SimilarGroupProposal[];
  readonly story: string;
}

export interface TextDecision {
  readonly decision: Decision;
  /** Final text; starts as the suggestion and may be edited by the user. */
  readonly text: string;
}

export interface ReviewDecisions {
  readonly selection: Readonly<Record<string, Decision>>;
  readonly captions: Readonly<Record<string, TextDecision>>;
  readonly story: TextDecision;
}

/** Maps thumbnail ids (sent to the AI) back to local memory ids. */
export type ThumbnailIdMap = ReadonlyMap<string, string>;

function findMemory(draft: DiskDraft, id: string): MemoryItem | undefined {
  return draft.memories.find((memory) => memory.id === id);
}

export function deriveProposals(
  draft: DiskDraft,
  idMap: ThumbnailIdMap,
  suggestions: CurationSuggestions,
): ReviewProposals {
  const selection: SelectionProposal[] = [];
  for (const item of suggestions.selection) {
    const memoryId = idMap.get(item.id);
    const memory = memoryId === undefined ? undefined : findMemory(draft, memoryId);
    if (memory === undefined || memoryId === undefined) continue;
    let kind: SelectionProposalKind;
    if (item.keep) kind = 'keep';
    else if (memory.pinned) kind = 'pinned-keep';
    else kind = 'deselect';
    selection.push({ memoryId, thumbId: item.id, kind, reason: item.reason });
  }

  const captions: CaptionProposal[] = [];
  for (const item of suggestions.captions) {
    const memoryId = idMap.get(item.id);
    if (memoryId === undefined || findMemory(draft, memoryId) === undefined) continue;
    if (item.caption.trim() === '') continue;
    captions.push({ memoryId, thumbId: item.id, suggested: item.caption });
  }

  const similarGroups: SimilarGroupProposal[] = [];
  for (const group of suggestions.similarGroups) {
    const memoryIds = group.ids
      .map((id) => idMap.get(id))
      .filter((id): id is string => id !== undefined && findMemory(draft, id) !== undefined);
    if (memoryIds.length >= 2) similarGroups.push({ memoryIds, note: group.note });
  }

  return { selection, captions, similarGroups, story: suggestions.story };
}

/** Every proposal starts pending; nothing is pre-accepted. */
export function initialDecisions(proposals: ReviewProposals): ReviewDecisions {
  const selection: Record<string, Decision> = {};
  for (const item of proposals.selection) {
    if (item.kind === 'deselect') selection[item.memoryId] = 'pending';
  }
  const captions: Record<string, TextDecision> = {};
  for (const item of proposals.captions) {
    captions[item.memoryId] = { decision: 'pending', text: item.suggested };
  }
  return { selection, captions, story: { decision: 'pending', text: proposals.story } };
}

export type ApplyReviewError = 'caption-too-long' | 'story-too-long';

export interface AppliedReview {
  readonly draft: DiskDraft;
  readonly deselectedIds: readonly string[];
  readonly captionIds: readonly string[];
  readonly storyChanged: boolean;
  /** Pinned memories the AI wanted to drop; they were kept. */
  readonly protectedPinnedIds: readonly string[];
}

export type ApplyReviewResult =
  | { readonly ok: true; readonly value: AppliedReview }
  | { readonly ok: false; readonly error: ApplyReviewError; readonly memoryId?: string };

/** Story acceptance never replaces the user's own story text; it appends. */
export function mergeStory(current: string, accepted: string): string {
  const addition = accepted.trim();
  if (addition === '') return current;
  if (current.trim() === '') return addition;
  return `${current.replace(/\s+$/, '')}\n\n${addition}`;
}

/**
 * Applies only explicitly accepted decisions against the CURRENT draft.
 * Re-checks pinned state at apply time, so a memory pinned after the
 * request is still protected. The memory list keeps its length and order.
 */
export function applyReviewDecisions(
  draft: DiskDraft,
  proposals: ReviewProposals,
  decisions: ReviewDecisions,
): ApplyReviewResult {
  const deselect = new Set<string>();
  const protectedPinnedIds: string[] = [];
  for (const proposal of proposals.selection) {
    const memory = findMemory(draft, proposal.memoryId);
    if (memory === undefined) continue;
    const wantsDrop =
      proposal.kind === 'pinned-keep' ||
      (proposal.kind === 'deselect' && decisions.selection[proposal.memoryId] === 'accepted');
    if (!wantsDrop) continue;
    if (memory.pinned) {
      protectedPinnedIds.push(memory.id);
      continue;
    }
    if (proposal.kind === 'deselect' && memory.selected) deselect.add(memory.id);
  }

  const captionUpdates = new Map<string, string>();
  for (const proposal of proposals.captions) {
    const decision = decisions.captions[proposal.memoryId];
    if (decision === undefined || decision.decision !== 'accepted') continue;
    if (findMemory(draft, proposal.memoryId) === undefined) continue;
    const text = decision.text.trim();
    if (!validateCaption(text)) {
      return { ok: false, error: 'caption-too-long', memoryId: proposal.memoryId };
    }
    captionUpdates.set(proposal.memoryId, text);
  }

  let story = draft.story;
  if (decisions.story.decision === 'accepted') {
    story = mergeStory(draft.story, decisions.story.text);
    if (!validateDraftStory(story)) return { ok: false, error: 'story-too-long' };
  }

  const memories = draft.memories.map((memory) => {
    let next = memory;
    if (deselect.has(memory.id)) next = { ...next, selected: false };
    const caption = captionUpdates.get(memory.id);
    if (caption !== undefined && caption !== memory.caption) next = { ...next, caption };
    return next;
  });

  return {
    ok: true,
    value: {
      draft: { ...draft, story, memories },
      deselectedIds: [...deselect],
      captionIds: [...captionUpdates.keys()],
      storyChanged: story !== draft.story,
      protectedPinnedIds: [...new Set(protectedPinnedIds)],
    },
  };
}
