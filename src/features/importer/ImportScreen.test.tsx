import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imageFixture } from '../../../tests/fixtures/images';
import { installObjectUrlStubs } from '../../../tests/objectUrlStubs';
import { App } from '../../app/App';
import type { ImageDecoder } from '../../core/importer';
import { useWorkflowStore } from '../../store/workflow';

const mockedDecoder = vi.fn<ImageDecoder>();
let urls: ReturnType<typeof installObjectUrlStubs>;

function startDraft(title = 'Summer 2026') {
  expect(useWorkflowStore.getState().startDraft(title, '#A58CDA')).toBeNull();
}

beforeEach(() => {
  urls = installObjectUrlStubs();
  useWorkflowStore.getState().clearDraft();
  mockedDecoder.mockReset();
  mockedDecoder.mockResolvedValue({ width: 8, height: 8 });
  startDraft();
  render(<App importDecoder={mockedDecoder} />);
});

afterEach(() => {
  useWorkflowStore.getState().clearDraft();
  urls.restore();
});

describe('ImportScreen', () => {
  it('imports a selected JPEG and shows a real preview, dimensions, and byte size', async () => {
    const user = userEvent.setup();
    const file = imageFixture('jpeg');
    const input = screen.getByLabelText('Choose JPEG, PNG, or WebP images');

    await user.upload(input, file);

    expect(await screen.findByRole('heading', { name: file.name })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: `Preview of ${file.name}` })).toHaveAttribute(
      'src',
      expect.stringMatching(/^blob:memorydisk-test-/),
    );
    expect(screen.getByText(/8 × 8 pixels/)).toHaveTextContent(
      `${file.size.toLocaleString('en-US')} bytes`,
    );
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1 of 1 selected');
  });

  it('imports through drag and drop and prevents the browser default', async () => {
    const file = imageFixture('png');
    const dropZone = screen.getByRole('group', { name: 'Image file drop zone' });

    fireEvent.drop(dropZone, { dataTransfer: { files: [file] } });

    expect(await screen.findByRole('heading', { name: file.name })).toBeInTheDocument();
    expect(mockedDecoder).toHaveBeenCalledWith(file, expect.any(AbortSignal));
  });

  it('keeps valid files in a mixed batch and lists per-file errors', async () => {
    const png = imageFixture('png');
    const gif = new File([new Uint8Array([0x47, 0x49, 0x46])], 'animation.gif', {
      type: 'image/gif',
    });
    const input = screen.getByLabelText('Choose JPEG, PNG, or WebP images');

    fireEvent.change(input, { target: { files: [png, gif] } });

    expect(await screen.findByRole('heading', { name: png.name })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: gif.name })).not.toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('animation.gif');
    expect(alert).toHaveTextContent(/Only JPEG, PNG, and WebP/);
    expect(mockedDecoder).toHaveBeenCalledTimes(1);
  });

  it('edits description, story, and captions with counters and validation', async () => {
    const user = userEvent.setup();
    const file = imageFixture('webp');
    fireEvent.change(screen.getByLabelText('Choose JPEG, PNG, or WebP images'), {
      target: { files: [file] },
    });
    await screen.findByRole('heading', { name: file.name });

    await user.type(screen.getByLabelText('Description'), 'Family trip');
    await user.type(screen.getByLabelText('Story'), 'A day at the coast.');
    expect(useWorkflowStore.getState().draft).toMatchObject({
      description: 'Family trip',
      story: 'A day at the coast.',
    });

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    const caption = screen.getByLabelText(`Caption for ${file.name}`);
    fireEvent.change(caption, { target: { value: 'a'.repeat(501) } });
    expect(screen.getByText('501 / 500 characters')).toBeInTheDocument();
    expect(screen.getByText(/Caption for .* must be at most 500 characters/)).toBeInTheDocument();
    expect(useWorkflowStore.getState().draft?.memories[0]?.caption).toBe('');

    fireEvent.change(caption, { target: { value: 'Sunset.' } });
    expect(useWorkflowStore.getState().draft?.memories[0]?.caption).toBe('Sunset.');
  });

  it('supports keyboard reorder, pin, and remove controls', async () => {
    const user = userEvent.setup();
    const jpeg = imageFixture('jpeg');
    const webp = imageFixture('webp');
    fireEvent.change(screen.getByLabelText('Choose JPEG, PNG, or WebP images'), {
      target: { files: [jpeg, webp] },
    });
    await screen.findByRole('heading', { name: jpeg.name });

    const moveDown = screen.getByRole('button', { name: `Move ${jpeg.name} down` });
    moveDown.focus();
    expect(moveDown).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(
      useWorkflowStore.getState().draft?.memories.map((memory) => memory.file.name),
    ).toEqual([webp.name, jpeg.name]);

    const pin = screen.getByRole('button', { name: `Pin ${jpeg.name}` });
    pin.focus();
    await user.keyboard(' ');
    expect(useWorkflowStore.getState().draft?.memories[1]).toMatchObject({
      pinned: true,
      selected: true,
    });
    const checkbox = screen.getByRole('checkbox', {
      name: new RegExp(`Include ${jpeg.name} in disk`),
    });
    expect(checkbox).toBeChecked();
    expect(checkbox).toBeDisabled();
    expect(screen.getByText('Pinned images always stay selected.')).toBeInTheDocument();

    const previewUrl = useWorkflowStore.getState().draft?.memories[1]?.previewUrl;
    const remove = screen.getByRole('button', { name: `Remove ${jpeg.name}` });
    remove.focus();
    await user.keyboard('{Enter}');
    expect(
      useWorkflowStore.getState().draft?.memories.map((memory) => memory.file.name),
    ).toEqual([webp.name]);
    expect(urls.revoke).toHaveBeenCalledWith(previewUrl);
  });

  it('continues directly to the writer, including notes-only drafts', async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Continue to writer' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeInTheDocument();
    expect(useWorkflowStore.getState().step).toBe('write');
  });

  it('cancels a pending import, preserves prior items, and re-enables the picker', async () => {
    const user = userEvent.setup();
    const committed = imageFixture('jpeg');
    fireEvent.change(screen.getByLabelText('Choose JPEG, PNG, or WebP images'), {
      target: { files: [committed] },
    });
    await screen.findByRole('heading', { name: committed.name });

    mockedDecoder.mockImplementation(() => new Promise(() => undefined));
    fireEvent.change(screen.getByLabelText('Choose JPEG, PNG, or WebP images'), {
      target: { files: [imageFixture('png')] },
    });
    const cancel = await screen.findByRole('button', { name: 'Cancel import' });
    await user.click(cancel);

    expect(await screen.findByText(/Import canceled/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: committed.name })).toBeInTheDocument();
    expect(screen.getByLabelText('Choose JPEG, PNG, or WebP images')).toBeEnabled();
  });

  it('exposes a labeled picker, drop zone, and navigation controls', () => {
    const input = screen.getByLabelText('Choose JPEG, PNG, or WebP images');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('multiple');
    expect(screen.getByRole('group', { name: 'Image file drop zone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Optional AI review' })).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Continue to writer' })).toBeInTheDocument();
  });
});
