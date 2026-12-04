import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installObjectUrlStubs } from '../../../tests/objectUrlStubs';
import { padWebpToSize, TINY_WEBP_BYTES } from '../../../tests/fixtures/webp';
import { App } from '../../app/App';
import { targetDimensions, type ImageEncoder } from '../../core/compression';
import { MAX_DISK_BYTES } from '../../core/constants';
import type { MemoryItem } from '../../core/disk';
import { useWorkflowStore } from '../../store/workflow';

let urls: ReturnType<typeof installObjectUrlStubs>;
let click: ReturnType<typeof vi.spyOn>;

function memory(id: string, name: string, caption: string): MemoryItem {
  const file = new File([new Uint8Array(128).fill(3)], name, { type: 'image/jpeg' });
  return {
    id,
    file,
    previewUrl: `blob:preview-${id}`,
    caption,
    pinned: false,
    selected: true,
    width: 1600,
    height: 1200,
    format: 'jpeg',
    byteSize: file.size,
  };
}

function seedWriter(memories: readonly MemoryItem[]): void {
  expect(useWorkflowStore.getState().startDraft('Summer 2026', '#A58CDA')).toBeNull();
  const draft = useWorkflowStore.getState().draft;
  if (draft === null) throw new Error('Expected draft');
  useWorkflowStore.setState({
    draft: { ...draft, memories, description: 'A trip', story: 'Our story' },
  });
  useWorkflowStore.getState().navigate('write');
}

function fittingEncoder(byteSize = TINY_WEBP_BYTES.byteLength): ImageEncoder {
  return async (_file, options) => {
    const target = targetDimensions(1600, 1200, options.maxEdge);
    return {
      id: options.id,
      bytes: byteSize === TINY_WEBP_BYTES.byteLength ? TINY_WEBP_BYTES : padWebpToSize(byteSize),
      width: target.width,
      height: target.height,
      byteSize,
    };
  };
}

beforeEach(() => {
  urls = installObjectUrlStubs();
  click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  useWorkflowStore.getState().clearDraft();
});

afterEach(() => {
  click.mockRestore();
  useWorkflowStore.getState().clearDraft();
  urls.restore();
});

describe('WriterScreen', () => {
  it('shows an honest create-disk prompt when no draft exists', async () => {
    const user = userEvent.setup();
    render(<App writerEncoder={fittingEncoder()} />);
    const taskbar = screen.getByRole('navigation', { name: 'Workflow steps' });
    await user.click(within(taskbar).getByRole('button', { name: 'Writer' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeInTheDocument();
    expect(screen.getByText('Create a disk before writing an archive.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Write to disk' })).not.toBeInTheDocument();
  });

  it('runs real stages and shows measured bytes, meter, settings, previews, and download', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const encoder: ImageEncoder = async (file, options) => {
      await gate;
      return fittingEncoder()(file, options);
    };

    seedWriter([
      memory('memory-a', 'one.jpg', 'First day'),
      memory('memory-b', 'two.jpg', 'Walk home'),
    ]);
    render(<App writerEncoder={encoder} />);

    expect(screen.getByTestId('writer-draft-summary')).toHaveTextContent(
      '2 images selected · 256 original source bytes',
    );

    await user.click(screen.getByRole('button', { name: 'Write to disk' }));
    expect(await screen.findByText('Encoding pass 1: image 1 of 2…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel writing' })).toBeInTheDocument();

    release?.();
    const download = await screen.findByRole('button', { name: 'Download .memorydisk' });
    expect(download).toBeInTheDocument();
    expect(screen.getByTestId('write-stage')).toHaveTextContent(
      'Ready. The archive is complete and within capacity.',
    );

    const byteSize = Number(
      (screen.getByTestId('final-byte-value').textContent ?? '').replace(/[^0-9]/g, ''),
    );
    expect(byteSize).toBeGreaterThan(0);
    expect(byteSize).toBeLessThanOrEqual(MAX_DISK_BYTES);
    expect(screen.getByTestId('capacity-percent')).toHaveTextContent(
      `${((byteSize / MAX_DISK_BYTES) * 100).toFixed(2)}%`,
    );
    expect(screen.getByRole('progressbar', { name: 'Archive capacity used' })).toHaveAttribute(
      'value',
      String(byteSize),
    );
    expect(screen.getByTestId('successful-settings')).toHaveTextContent(
      '1280px longest edge, WebP quality 0.80',
    );
    expect(screen.getAllByTestId('encoded-image-size')).toHaveLength(2);
    expect(screen.getByTestId('pass-history')).toHaveTextContent('Pass 1');
    expect(screen.getByTestId('pass-history')).toHaveTextContent('fit at');

    const preview = screen.getByTestId('archive-preview');
    expect(within(preview).getByRole('img', { name: 'First day' })).toHaveAttribute(
      'src',
      expect.stringMatching(/^blob:memorydisk-test-/),
    );
    expect(within(preview).getByText('Walk home')).toBeInTheDocument();

    await user.click(download);
    expect(urls.create).toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(1);
    expect(urls.revoke).toHaveBeenCalled();
  });

  it('shows an actionable over-capacity error with real pass measurements', async () => {
    const user = userEvent.setup();
    seedWriter([memory('memory-big', 'big.jpg', 'Big photo')]);
    render(<App writerEncoder={fittingEncoder(1_500_000)} />);

    await user.click(screen.getByRole('button', { name: 'Write to disk' }));

    const alert = await screen.findByRole('alert', undefined, { timeout: 20_000 });
    expect(alert).toHaveTextContent('This disk is over capacity');
    expect(screen.getByTestId('over-capacity-message')).toHaveTextContent(
      'The smallest archive was',
    );
    expect(screen.getByTestId('over-capacity-message')).toHaveTextContent('bytes over the');
    expect(alert).toHaveTextContent('No image was removed');
    expect(screen.getByTestId('pass-history').querySelectorAll('li')).toHaveLength(7);
    expect(
      screen.queryByRole('button', { name: 'Download .memorydisk' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to import' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Import memories' })).toBeInTheDocument();
  }, 30_000);

  it('writes a notes-only disk and shows an honest preview state', async () => {
    const user = userEvent.setup();
    seedWriter([]);
    render(<App writerEncoder={fittingEncoder()} />);

    await user.click(screen.getByRole('button', { name: 'Write to disk' }));

    expect(await screen.findByRole('button', { name: 'Download .memorydisk' })).toBeInTheDocument();
    expect(screen.getByTestId('notes-only-preview')).toHaveTextContent(
      'This is a notes-only disk. There are no images to preview.',
    );
    expect(screen.getByTestId('successful-settings')).toHaveTextContent('quality 0.80');
  });

  it('returns to import and keeps the draft intact', async () => {
    const user = userEvent.setup();
    seedWriter([memory('memory-a', 'one.jpg', 'First')]);
    render(<App writerEncoder={fittingEncoder()} />);

    await user.click(screen.getByRole('button', { name: 'Back to import' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Import memories' })).toBeInTheDocument();
    expect(useWorkflowStore.getState().draft?.memories).toHaveLength(1);
  });

  it('does not render a download for a tampered oversized archive', async () => {
    seedWriter([memory('memory-a', 'one.jpg', 'First')]);
    render(<App writerEncoder={fittingEncoder()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Write to disk' }));
    await screen.findByRole('button', { name: 'Download .memorydisk' });

    const state = useWorkflowStore.getState();
    const result = state.writer.result;
    if (result === null) throw new Error('Expected a result');
    useWorkflowStore.setState({
      writer: {
        ...state.writer,
        result: {
          ...result,
          archive: { ...result.archive, byteSize: MAX_DISK_BYTES + 1 },
        },
      },
    });

    expect(
      await screen.findByText('This archive is not within capacity and cannot be downloaded.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Download .memorydisk' }),
    ).not.toBeInTheDocument();
  });
});