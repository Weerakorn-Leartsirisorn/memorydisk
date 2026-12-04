import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installObjectUrlStubs } from '../../../tests/objectUrlStubs';
import { TINY_WEBP_BYTES } from '../../../tests/fixtures/webp';
import type { ImageEncoder } from '../../core/compression';
import type { MemoryItem } from '../../core/disk';
import { useWorkflowStore } from '../../store/workflow';
import { CuratorScreen } from './CuratorScreen';

/** AI responses below are local TEST FIXTURES, not real model output. */

let urls: ReturnType<typeof installObjectUrlStubs>;

const encoder: ImageEncoder = async (_file, options) => ({
  id: options.id,
  bytes: TINY_WEBP_BYTES,
  width: 1,
  height: 1,
  byteSize: TINY_WEBP_BYTES.byteLength,
});

function memory(id: string, name: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  const file = new File([new Uint8Array(16)], name, { type: 'image/png' });
  return {
    id,
    file,
    previewUrl: `blob:preview-${id}`,
    caption: '',
    pinned: false,
    selected: true,
    width: 10,
    height: 10,
    format: 'png',
    byteSize: file.size,
    ...overrides,
  };
}

function seed(): void {
  expect(useWorkflowStore.getState().startDraft('Summer 2026', '#A58CDA')).toBeNull();
  const draft = useWorkflowStore.getState().draft!;
  useWorkflowStore.setState({
    draft: {
      ...draft,
      description: 'Our beach notes',
      memories: [
        memory('memory-a', 'pinned.png', { pinned: true, caption: 'Keep me' }),
        memory('memory-b', 'second.png'),
        memory('memory-c', 'unselected.png', { selected: false }),
      ],
    },
  });
  useWorkflowStore.getState().navigate('curate');
}

const SUGGESTIONS = {
  selection: [
    { id: 'img-01', keep: false, reason: 'Looks similar.' },
    { id: 'img-02', keep: false, reason: 'Duplicate.' },
  ],
  similarGroups: [{ ids: ['img-01', 'img-02'], note: 'Same scene.' }],
  captions: [{ id: 'img-02', caption: 'Waves.' }],
  story: 'A day by the sea.',
};

function routedFetch(curate: () => Response | Promise<Response>) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { kind: string };
    if (body.kind === 'status') {
      return new Response(JSON.stringify({ ok: true, kind: 'status', enabled: true }));
    }
    return curate();
  });
}

beforeEach(() => {
  urls = installObjectUrlStubs();
  useWorkflowStore.getState().clearDraft();
  seed();
});

afterEach(() => {
  useWorkflowStore.getState().clearDraft();
  urls.restore();
});

describe('CuratorScreen', () => {
  it('shows the exact consent preview and sends nothing when refused', async () => {
    const user = userEvent.setup();
    const fetchImpl = routedFetch(() => new Response('{}'));
    render(<CuratorScreen encoder={encoder} fetchImpl={fetchImpl as unknown as typeof fetch} />);

    await user.click(screen.getByRole('button', { name: 'Prepare AI request' }));
    const preview = await screen.findByTestId('consent-preview');
    expect(within(preview).getAllByTestId('consent-thumbnail')).toHaveLength(2);
    expect(within(preview).getByText(/Caption sent: “Keep me”/)).toBeInTheDocument();
    expect(within(preview).getByTestId('consent-text')).toHaveTextContent('“Summer 2026”');
    expect(within(preview).getByTestId('consent-text')).toHaveTextContent('“Our beach notes”');
    expect(preview).not.toHaveTextContent('pinned.png');

    await user.click(within(preview).getByLabelText('Include text (title, notes and captions)'));
    expect(within(preview).getByTestId('consent-text')).toHaveTextContent('Title: not sent');
    expect(within(preview).queryByText(/Caption sent/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Don’t send' }));
    expect(screen.getByTestId('ai-refused')).toHaveTextContent('Nothing was sent');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Continue to writer' })).toBeInTheDocument();
  });

  it('requires explicit review: pinned is protected and only accepted items apply', async () => {
    const user = userEvent.setup();
    const fetchImpl = routedFetch(
      () => new Response(JSON.stringify({ ok: true, kind: 'suggestions', model: 'test-model', suggestions: SUGGESTIONS })),
    );
    render(<CuratorScreen encoder={encoder} fetchImpl={fetchImpl as unknown as typeof fetch} />);
    await user.click(screen.getByRole('button', { name: 'Prepare AI request' }));
    await user.click(await screen.findByRole('button', { name: 'Send to AI' }));
    await screen.findByTestId('ai-review');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const sent = JSON.parse(String(fetchImpl.mock.calls[1]![1]!.body));
    expect(sent.images.map((image: { id: string }) => image.id)).toEqual(['img-01', 'img-02']);

    expect(screen.getByTestId('pinned-protected')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept: remove pinned.png from selection' })).toBeNull();

    // Nothing changed before applying.
    expect(useWorkflowStore.getState().draft!.memories.every((m) => m.id === 'memory-c' || m.selected)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Accept: remove second.png from selection' }));
    const caption = screen.getByLabelText('Suggested caption for second.png');
    await user.clear(caption);
    await user.type(caption, 'Edited waves');
    await user.click(screen.getByRole('button', { name: 'Accept: set caption for second.png' }));
    await user.click(screen.getByRole('button', { name: 'Reject: story suggestion' }));
    await user.click(screen.getByRole('button', { name: 'Apply accepted suggestions' }));

    expect(screen.getByTestId('review-summary')).toHaveTextContent('1 unticked');
    const draft = useWorkflowStore.getState().draft!;
    const byId = new Map(draft.memories.map((m) => [m.id, m]));
    expect(byId.get('memory-a')).toMatchObject({ pinned: true, selected: true, caption: 'Keep me' });
    expect(byId.get('memory-b')).toMatchObject({ selected: false, caption: 'Edited waves' });
    expect(draft.memories).toHaveLength(3);
    expect(draft.description).toBe('Our beach notes');
    expect(draft.story).toBe('');
  });

  it('falls back to manual mode on an invalid AI response', async () => {
    const user = userEvent.setup();
    const before = useWorkflowStore.getState().draft;
    const fetchImpl = routedFetch(
      () =>
        new Response(
          JSON.stringify({
            ok: true,
            kind: 'suggestions',
            model: 'test-model',
            suggestions: { ...SUGGESTIONS, captions: [{ id: 'img-07', caption: 'Invented' }] },
          }),
        ),
    );
    render(<CuratorScreen encoder={encoder} fetchImpl={fetchImpl as unknown as typeof fetch} />);
    await user.click(screen.getByRole('button', { name: 'Prepare AI request' }));
    await user.click(await screen.findByRole('button', { name: 'Send to AI' }));
    expect(await screen.findByTestId('ai-error')).toHaveTextContent(/failed validation|did not pass validation/);
    expect(useWorkflowStore.getState().draft).toBe(before);
    await user.click(screen.getByRole('button', { name: 'Continue to writer' }));
    expect(useWorkflowStore.getState().step).toBe('write');
  });

  it('disables AI for the session when the server has no key, without sending data', async () => {
    const user = userEvent.setup();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, kind: 'status', enabled: false })));
    render(<CuratorScreen encoder={encoder} fetchImpl={fetchImpl as unknown as typeof fetch} />);
    await user.click(screen.getByRole('button', { name: 'Prepare AI request' }));
    await user.click(await screen.findByRole('button', { name: 'Send to AI' }));
    expect(await screen.findByTestId('ai-error')).toHaveTextContent(/disabled/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(useWorkflowStore.getState().aiAvailability).toBe('disabled');
  });
});
