import { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchCurationStatus,
  requestCuration,
  type CurationClientError,
} from '../../adapters/curateClient';
import { createObjectUrl, revokeObjectUrl } from '../../adapters/objectUrls';
import { memoriesForCuration, prepareCurationThumbnails } from '../../adapters/thumbnails';
import type { ImageEncoder } from '../../core/compression';
import { CAPTION_MAX_LENGTH, STORY_MAX_LENGTH } from '../../core/constants';
import { buildCurationRequest, type PreparedThumbnail } from '../../core/curation';
import {
  deriveProposals,
  initialDecisions,
  type AppliedReview,
  type Decision,
  type ReviewDecisions,
  type ReviewProposals,
} from '../../core/curationReview';
import { formatByteCount, type MemoryItem } from '../../core/disk';
import { useWorkflowStore } from '../../store/workflow';

interface CuratorScreenProps {
  /** Test seam for thumbnail encoding; production uses the canvas WebP encoder. */
  readonly encoder?: ImageEncoder;
  /** Test seam for the /api/curate transport; production uses window.fetch. */
  readonly fetchImpl?: typeof fetch;
}

interface Prepared {
  readonly thumbnails: readonly PreparedThumbnail[];
  readonly urls: ReadonlyMap<string, string>;
  readonly omittedCount: number;
  readonly revision: number;
}

type Phase =
  | { readonly name: 'intro' }
  | { readonly name: 'preparing' }
  | { readonly name: 'preview' }
  | { readonly name: 'refused' }
  | { readonly name: 'sending' }
  | {
      readonly name: 'review';
      readonly model: string;
      readonly proposals: ReviewProposals;
      readonly decisions: ReviewDecisions;
    }
  | { readonly name: 'applied'; readonly summary: AppliedReview }
  | { readonly name: 'error'; readonly error: CurationClientError };

function DecisionButtons({
  decision,
  label,
  onChange,
}: {
  readonly decision: Decision;
  readonly label: string;
  readonly onChange: (decision: Decision) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={`Decision: ${label}`}>
      <button
        type="button"
        className={`btn ${decision === 'accepted' ? 'btn-primary' : ''}`}
        aria-pressed={decision === 'accepted'}
        aria-label={`Accept: ${label}`}
        onClick={() => onChange(decision === 'accepted' ? 'pending' : 'accepted')}
      >
        Accept
      </button>
      <button
        type="button"
        className="btn"
        aria-pressed={decision === 'rejected'}
        aria-label={`Reject: ${label}`}
        onClick={() => onChange(decision === 'rejected' ? 'pending' : 'rejected')}
      >
        Reject
      </button>
      <span className="self-center text-sm text-ink-soft" aria-hidden="true">
        {decision === 'pending' ? 'Not decided' : decision === 'accepted' ? 'Accepted' : 'Rejected'}
      </span>
    </div>
  );
}

function ManualFallback() {
  const navigate = useWorkflowStore((state) => state.navigate);
  return (
    <div className="flex flex-wrap gap-3">
      <button type="button" className="btn" onClick={() => navigate('write')}>
        Continue to writer
      </button>
      <button type="button" className="btn" onClick={() => navigate('import')}>
        Back to import
      </button>
    </div>
  );
}

export function CuratorScreen({ encoder, fetchImpl }: CuratorScreenProps = {}) {
  const draft = useWorkflowStore((state) => state.draft);
  const revision = useWorkflowStore((state) => state.revision);
  const aiAvailability = useWorkflowStore((state) => state.aiAvailability);
  const setAiDisabled = useWorkflowStore((state) => state.setAiDisabled);
  const applyCurationReview = useWorkflowStore((state) => state.applyCurationReview);
  const navigate = useWorkflowStore((state) => state.navigate);

  const [phase, setPhase] = useState<Phase>({ name: 'intro' });
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [includeText, setIncludeText] = useState(true);
  const [applyError, setApplyError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const urlsRef = useRef<string[]>([]);
  const mountedRef = useRef(true);

  const releaseUrls = () => {
    for (const url of urlsRef.current) revokeObjectUrl(url);
    urlsRef.current = [];
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      for (const url of urlsRef.current) revokeObjectUrl(url);
      urlsRef.current = [];
    };
  }, []);

  const request = useMemo(() => {
    if (prepared === null || draft === null) return null;
    return buildCurationRequest(prepared.thumbnails, draft, includeText);
  }, [prepared, draft, includeText]);

  // A phase change removes the button that was just pressed; move focus to the new content.
  useEffect(() => {
    const ids: Record<string, string> = {
      preview: '#consent-heading',
      review: '#review-heading',
      refused: '[data-testid="ai-refused"]',
      error: '[data-testid="ai-error"]',
      applied: '[data-testid="review-summary"]',
    };
    const selector = ids[phase.name];
    if (selector !== undefined) document.querySelector<HTMLElement>(selector)?.focus();
  }, [phase.name]);

  if (draft === null) {
    return (
      <div className="space-y-4 p-4 sm:p-6">
        <h1 className="m-0 text-2xl font-bold">AI review (optional)</h1>
        <p className="m-0">Create a disk and import photos before asking for AI suggestions.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('create')}>
          Create disk
        </button>
      </div>
    );
  }

  const memoryById = new Map<string, MemoryItem>(draft.memories.map((memory) => [memory.id, memory]));
  const nameOf = (memoryId: string) => memoryById.get(memoryId)?.file.name ?? 'removed image';
  const { included } = memoriesForCuration(draft.memories);
  const aiDisabled = aiAvailability === 'disabled';
  const busy = phase.name === 'preparing' || phase.name === 'sending';

  async function prepare() {
    if (draft === null || busy) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    releaseUrls();
    setPrepared(null);
    setApplyError('');
    setPhase({ name: 'preparing' });
    const startRevision = revision;
    try {
      const set = await prepareCurationThumbnails(draft.memories, {
        signal: controller.signal,
        encoder,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      const urls = new Map<string, string>();
      for (const thumbnail of set.thumbnails) {
        const copy = new Uint8Array(thumbnail.bytes);
        const url = createObjectUrl(new Blob([copy], { type: 'image/webp' }));
        urlsRef.current.push(url);
        urls.set(thumbnail.thumbId, url);
      }
      setPrepared({ ...set, urls, revision: startRevision });
      setPhase({ name: 'preview' });
    } catch {
      if (!mountedRef.current) return;
      setPhase(
        controller.signal.aborted
          ? { name: 'intro' }
          : {
              name: 'error',
              error: {
                kind: 'invalid-server-response',
                message: 'Thumbnails could not be prepared on this device. Nothing was sent.',
              },
            },
      );
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function refuse() {
    releaseUrls();
    setPrepared(null);
    setPhase({ name: 'refused' });
  }

  async function send() {
    if (request === null || prepared === null || busy) return;
    if (prepared.revision !== useWorkflowStore.getState().revision) {
      setPhase({
        name: 'error',
        error: {
          kind: 'bad-request',
          message: 'The draft changed after the preview was prepared. Nothing was sent. Prepare a new preview.',
        },
      });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ name: 'sending' });
    try {
      const status = await fetchCurationStatus({ signal: controller.signal, fetchImpl });
      if (!mountedRef.current) return;
      if (!status.ok) {
        if (status.error.kind === 'disabled') setAiDisabled();
        setPhase({ name: 'error', error: status.error });
        return;
      }
      if (!status.value.enabled) {
        setAiDisabled();
        setPhase({
          name: 'error',
          error: {
            kind: 'disabled',
            message:
              'AI suggestions are disabled on this server because no AI key is configured. Nothing was sent. Continue manually.',
          },
        });
        return;
      }
      const result = await requestCuration(request, { signal: controller.signal, fetchImpl });
      if (!mountedRef.current) return;
      if (!result.ok) {
        if (result.error.kind === 'disabled') setAiDisabled();
        setPhase({ name: 'error', error: result.error });
        return;
      }
      const current = useWorkflowStore.getState().draft;
      if (current === null) return;
      const idMap = new Map(prepared.thumbnails.map((item) => [item.thumbId, item.memoryId]));
      const proposals = deriveProposals(current, idMap, result.value.suggestions);
      setPhase({
        name: 'review',
        model: result.value.model,
        proposals,
        decisions: initialDecisions(proposals),
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function cancel() {
    abortRef.current?.abort();
  }

  function updateDecisions(update: (decisions: ReviewDecisions) => ReviewDecisions) {
    setPhase((current) =>
      current.name === 'review' ? { ...current, decisions: update(current.decisions) } : current,
    );
  }

  function apply() {
    if (phase.name !== 'review') return;
    const result = applyCurationReview(phase.proposals, phase.decisions);
    if (result === null) return;
    if (!result.ok) {
      setApplyError(
        result.error === 'story-too-long'
          ? `The story would exceed ${STORY_MAX_LENGTH} characters. Shorten the suggestion before accepting.`
          : `A caption is longer than ${CAPTION_MAX_LENGTH} characters. Shorten it before accepting.`,
      );
      return;
    }
    setApplyError('');
    setPhase({ name: 'applied', summary: result.value });
  }

  const intro = (
    <section aria-labelledby="ai-intro-heading" className="space-y-3">
      <h2 id="ai-intro-heading" className="m-0 text-lg font-bold">
        Ask for suggestions
      </h2>
      <p className="m-0">
        AI can suggest which photos to keep, spot near-duplicates, draft captions and a short
        story. It is optional: manual selection and writing always work without it.
      </p>
      <p className="m-0 text-sm text-ink-soft">
        Nothing is sent until you review the exact thumbnails and text and approve that request.
        Preparing the preview happens on this device only.
      </p>
      {aiDisabled ? (
        <p className="bevel-in m-0 bg-paper p-3 font-bold" role="status" data-testid="ai-disabled-notice">
          AI suggestions are disabled on this server (no AI key configured). Continue with manual
          selection.
        </p>
      ) : null}
      {included.length === 0 ? (
        <p className="m-0">Select at least one image in Import to request suggestions.</p>
      ) : null}
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => void prepare()}
        disabled={aiDisabled || included.length === 0 || busy}
      >
        Prepare AI request
      </button>
    </section>
  );

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="m-0 text-2xl font-bold">AI review (optional)</h1>
        <p className="m-0 mt-1 text-ink-soft">
          Draft: <strong>{draft.title}</strong>. Suggestions never change your disk until you
          accept them.
        </p>
      </div>

      {phase.name === 'intro' || phase.name === 'refused' ? intro : null}

      {phase.name === 'refused' ? (
        <p className="bevel-in m-0 bg-paper p-3" role="status" tabIndex={-1} data-testid="ai-refused">
          Nothing was sent. Continue with manual selection, or prepare a new request later.
        </p>
      ) : null}

      {phase.name === 'preparing' ? (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <span>Preparing thumbnails on this device…</span>
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : null}

      {phase.name === 'preview' && prepared !== null && request !== null ? (
        <section
          aria-labelledby="consent-heading"
          className="bevel-in space-y-3 bg-paper p-3"
          data-testid="consent-preview"
        >
          <h2 id="consent-heading" tabIndex={-1} className="m-0 text-lg font-bold">
            Review exactly what will be sent
          </h2>
          <p className="m-0">
            If you approve, this request goes to the MemoryDisk server endpoint, which forwards it
            to OpenRouter. OpenRouter routes it only to model providers that do not collect data
            and offer zero data retention; providers still process it under their own terms. The
            server does not store or log it.
          </p>
          <label className="flex min-h-10 items-center gap-2">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={includeText}
              onChange={(event) => setIncludeText(event.target.checked)}
            />
            <span>Include text (title, notes and captions)</span>
          </label>

          <h3 className="m-0 text-base font-bold">
            {request.images.length} {request.images.length === 1 ? 'thumbnail' : 'thumbnails'}
          </h3>
          <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
            {request.images.map((image) => {
              const thumbnail = prepared.thumbnails.find((item) => item.thumbId === image.id);
              return (
                <li key={image.id} className="space-y-1" data-testid="consent-thumbnail">
                  <img
                    src={prepared.urls.get(image.id)}
                    alt={`Thumbnail ${image.id} that will be sent`}
                    className="h-32 w-full bg-silver-light object-contain"
                  />
                  <p className="m-0 text-sm">
                    <strong>{image.id}</strong> · {image.width} × {image.height} px ·{' '}
                    {formatByteCount(thumbnail?.bytes.byteLength ?? 0)} bytes WebP, metadata
                    removed
                  </p>
                  <p className="m-0 break-words text-sm">
                    {image.caption !== undefined ? (
                      <>Caption sent: “{image.caption}”</>
                    ) : (
                      'No caption sent.'
                    )}
                  </p>
                </li>
              );
            })}
          </ul>

          <h3 className="m-0 mt-4 text-base font-bold">Text</h3>
          <dl className="m-0 space-y-1" data-testid="consent-text">
            <div>
              <dt className="inline font-bold">Title: </dt>
              <dd className="m-0 inline break-words">
                {request.title !== undefined ? `“${request.title}”` : 'not sent'}
              </dd>
            </div>
            <div>
              <dt className="inline font-bold">Notes: </dt>
              <dd className="m-0 inline break-words">
                {request.notes !== undefined ? `“${request.notes}”` : 'not sent'}
              </dd>
            </div>
          </dl>
          <p className="m-0 text-sm text-ink-soft">
            Not sent: original files, file names, your story, unselected photos
            {prepared.omittedCount > 0
              ? `, and ${prepared.omittedCount} selected ${prepared.omittedCount === 1 ? 'photo' : 'photos'} beyond the first 20`
              : ''}
            .
          </p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn btn-primary" onClick={() => void send()}>
              Send to AI
            </button>
            <button type="button" className="btn" onClick={refuse}>
              Don’t send
            </button>
          </div>
        </section>
      ) : null}

      {phase.name === 'sending' ? (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <span>Waiting for AI suggestions…</span>
          <button type="button" className="btn" onClick={cancel}>
            Cancel request
          </button>
        </div>
      ) : null}

      {phase.name === 'error' ? (
        <div className="space-y-3">
          <p role="alert" tabIndex={-1} className="bevel-in m-0 bg-paper p-3 font-bold text-[#8a1c1c]" data-testid="ai-error">
            {phase.error.message}
            {phase.error.retryAfterSeconds !== undefined
              ? ` You can retry in about ${phase.error.retryAfterSeconds} seconds.`
              : ''}
          </p>
          <p className="m-0">Your draft is unchanged. Manual selection and writing still work.</p>
          {!aiDisabled ? (
            <button type="button" className="btn" onClick={() => setPhase({ name: 'intro' })}>
              Start over
            </button>
          ) : null}
        </div>
      ) : null}

      {phase.name === 'review' ? (
        <section aria-labelledby="review-heading" className="space-y-4" data-testid="ai-review">
          <div>
            <h2 id="review-heading" tabIndex={-1} className="m-0 text-lg font-bold">
              Review AI suggestions
            </h2>
            <p className="m-0 text-sm text-ink-soft">
              Generated by {phase.model}. Suggestions can be wrong. Nothing changes until you
              accept items and select “Apply accepted suggestions”.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="m-0 text-base font-bold">Selection</h3>
            {phase.proposals.selection.length === 0 ? <p className="m-0">No selection suggestions.</p> : null}
            <ul className="m-0 list-none space-y-2 p-0">
              {phase.proposals.selection.map((proposal) => {
                const name = nameOf(proposal.memoryId);
                const preview = memoryById.get(proposal.memoryId)?.previewUrl;
                return (
                  <li key={proposal.memoryId} className="bevel-in space-y-2 bg-paper p-3">
                    <div className="flex items-center gap-3">
                      {preview !== undefined ? (
                        <img src={preview} alt="" className="h-12 w-12 bg-silver-light object-cover" />
                      ) : null}
                      <p className="m-0 break-words">
                        {proposal.kind === 'deselect' ? (
                          <>
                            Suggests removing <strong>{name}</strong> from the disk selection.
                          </>
                        ) : proposal.kind === 'pinned-keep' ? (
                          <>
                            Suggested removing <strong>{name}</strong>, but it is pinned and stays
                            on the disk.
                          </>
                        ) : (
                          <>
                            Suggests keeping <strong>{name}</strong>.
                          </>
                        )}{' '}
                        <span className="text-ink-soft">Reason: {proposal.reason}</span>
                      </p>
                    </div>
                    {proposal.kind === 'deselect' ? (
                      <>
                        <DecisionButtons
                          label={`remove ${name} from selection`}
                          decision={phase.decisions.selection[proposal.memoryId] ?? 'pending'}
                          onChange={(decision) =>
                            updateDecisions((decisions) => ({
                              ...decisions,
                              selection: { ...decisions.selection, [proposal.memoryId]: decision },
                            }))
                          }
                        />
                        <p className="m-0 text-sm text-ink-soft">
                          Accepting only unticks it; the photo stays in your draft.
                        </p>
                      </>
                    ) : null}
                    {proposal.kind === 'pinned-keep' ? (
                      <p className="m-0 text-sm font-bold" data-testid="pinned-protected">
                        Pinned: always kept. Unpin it in Import if you want to remove it.
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>

          {phase.proposals.similarGroups.length > 0 ? (
            <div className="space-y-2">
              <h3 className="m-0 text-base font-bold">Similar photos</h3>
              <ul className="m-0 list-disc space-y-1 pl-5">
                {phase.proposals.similarGroups.map((group, index) => (
                  <li key={index} className="break-words">
                    {group.memoryIds.map(nameOf).join(', ')}
                    {group.note !== '' ? ` — ${group.note}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-2">
            <h3 className="m-0 text-base font-bold">Captions</h3>
            {phase.proposals.captions.length === 0 ? <p className="m-0">No caption suggestions.</p> : null}
            <ul className="m-0 list-none space-y-2 p-0">
              {phase.proposals.captions.map((proposal) => {
                const name = nameOf(proposal.memoryId);
                const current = memoryById.get(proposal.memoryId)?.caption ?? '';
                const decision = phase.decisions.captions[proposal.memoryId] ?? {
                  decision: 'pending' as Decision,
                  text: proposal.suggested,
                };
                const fieldId = `ai-caption-${proposal.memoryId}`;
                return (
                  <li key={proposal.memoryId} className="bevel-in space-y-2 bg-paper p-3">
                    <p className="m-0 break-words">
                      <strong>{name}</strong>. Your caption:{' '}
                      {current !== '' ? `“${current}”` : 'none'}
                    </p>
                    <label htmlFor={fieldId} className="font-bold">
                      Suggested caption for {name}
                    </label>
                    <textarea
                      id={fieldId}
                      className="field resize-y"
                      rows={2}
                      value={decision.text}
                      onChange={(event) =>
                        updateDecisions((decisions) => ({
                          ...decisions,
                          captions: {
                            ...decisions.captions,
                            [proposal.memoryId]: { ...decision, text: event.target.value },
                          },
                        }))
                      }
                    />
                    <DecisionButtons
                      label={`${current !== '' ? 'replace' : 'set'} caption for ${name}`}
                      decision={decision.decision}
                      onChange={(next) =>
                        updateDecisions((decisions) => ({
                          ...decisions,
                          captions: {
                            ...decisions.captions,
                            [proposal.memoryId]: { ...decision, decision: next },
                          },
                        }))
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </div>

          {phase.proposals.story.trim() !== '' ? (
            <div className="space-y-2">
              <h3 className="m-0 text-base font-bold">Story</h3>
              <label htmlFor="ai-story" className="font-bold">
                Suggested story
              </label>
              <textarea
                id="ai-story"
                className="field resize-y"
                rows={6}
                value={phase.decisions.story.text}
                onChange={(event) =>
                  updateDecisions((decisions) => ({
                    ...decisions,
                    story: { ...decisions.story, text: event.target.value },
                  }))
                }
              />
              <p className="m-0 text-sm text-ink-soft">
                {draft.story.trim() !== ''
                  ? 'Accepting appends this after your own story; your text is not replaced.'
                  : 'Accepting uses this as the disk story. You can edit it first.'}
              </p>
              <DecisionButtons
                label="story suggestion"
                decision={phase.decisions.story.decision}
                onChange={(next) =>
                  updateDecisions((decisions) => ({
                    ...decisions,
                    story: { ...decisions.story, decision: next },
                  }))
                }
              />
            </div>
          ) : null}

          {applyError !== '' ? (
            <p role="alert" className="m-0 font-bold text-[#8a1c1c]">
              {applyError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn btn-primary" onClick={apply}>
              Apply accepted suggestions
            </button>
            <button type="button" className="btn" onClick={() => setPhase({ name: 'intro' })}>
              Discard suggestions
            </button>
          </div>
        </section>
      ) : null}

      {phase.name === 'applied' ? (
        <p className="bevel-in m-0 bg-paper p-3" role="status" tabIndex={-1} data-testid="review-summary">
          Applied: {phase.summary.deselectedIds.length} unticked,{' '}
          {phase.summary.captionIds.length} {phase.summary.captionIds.length === 1 ? 'caption' : 'captions'},{' '}
          story {phase.summary.storyChanged ? 'updated' : 'unchanged'}.
          {phase.summary.protectedPinnedIds.length > 0
            ? ` ${phase.summary.protectedPinnedIds.length} pinned ${phase.summary.protectedPinnedIds.length === 1 ? 'photo was' : 'photos were'} kept.`
            : ''}{' '}
          Notes were not changed.
        </p>
      ) : null}

      <section aria-labelledby="manual-heading" className="space-y-2">
        <h2 id="manual-heading" className="m-0 text-lg font-bold">
          Manual path
        </h2>
        <p className="m-0 text-sm text-ink-soft">
          You can skip AI at any time. Your selection, pins and captions are kept.
        </p>
        <ManualFallback />
      </section>
    </div>
  );
}
