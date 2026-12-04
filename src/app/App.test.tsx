import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App';

const inMain = () => within(screen.getByRole('main'));

describe('App shell', () => {
  it('renders the library empty state with exact capacity and no fake disks', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'My Disks' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No disks yet' })).toBeInTheDocument();
    expect(screen.getByText('1,474,560 bytes')).toBeInTheDocument();
    expect(screen.getByText(/historical floppy label/i)).toBeInTheDocument();
    expect(screen.getByText('Make memories worth saving.')).toBeInTheDocument();
    expect(inMain().getByRole('button', { name: 'Create disk' })).toBeInTheDocument();
  });

  it('exposes landmarks and a skip link', () => {
    render(<App />);
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Workflow steps' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute(
      'href',
      '#main-content',
    );
  });

  it('navigates with a click on Create disk, announces it and moves focus', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(inMain().getByRole('button', { name: 'Create disk' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Create disk' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Showing Create disk.');
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('navigates with the keyboard through the taskbar', async () => {
    const user = userEvent.setup();
    render(<App />);
    const taskbar = screen.getByRole('navigation', { name: 'Workflow steps' });
    const writer = within(taskbar).getByRole('button', { name: 'Writer' });
    writer.focus();
    expect(writer).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeInTheDocument();
    expect(within(taskbar).getByRole('button', { name: 'Writer' })).toHaveAttribute(
      'aria-current',
      'step',
    );
    expect(screen.getByText('Create a disk before writing an archive.')).toBeInTheDocument();
  });

  it('reaches every workflow step as a real screen or honest placeholder', async () => {
    const user = userEvent.setup();
    render(<App />);
    const taskbar = screen.getByRole('navigation', { name: 'Workflow steps' });

    await user.click(within(taskbar).getByRole('button', { name: /^Import/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Import memories' })).toBeInTheDocument();
    expect(screen.getByText(/Create a disk before importing photos or notes/)).toBeInTheDocument();
    expect(inMain().getByRole('button', { name: 'Create disk' })).toBeInTheDocument();

    await user.click(within(taskbar).getByRole('button', { name: /^AI review/ }));
    expect(
      screen.getByRole('heading', { level: 1, name: 'AI review (optional)' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Create a disk and import photos before asking for AI suggestions.'),
    ).toBeInTheDocument();

    await user.click(within(taskbar).getByRole('button', { name: /^Writer/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Write to disk' })).toBeInTheDocument();

    await user.click(within(taskbar).getByRole('button', { name: /^Viewer/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Viewer' })).toBeInTheDocument();
  });

  it('validates the title on the create form and continues with a valid draft', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(inMain().getByRole('button', { name: 'Create disk' }));

    await user.click(screen.getByRole('button', { name: 'Continue to import' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a title/i);
    expect(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true');

    const input = screen.getByLabelText('Title');
    await user.type(input, 'a'.repeat(81));
    expect(screen.getByRole('alert')).toHaveTextContent(/too long/i);

    await user.clear(input);
    await user.type(input, 'Summer 2026');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(screen.getByLabelText('Grape Purple'));
    await user.click(screen.getByRole('button', { name: 'Continue to import' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Import memories' })).toBeInTheDocument();
    expect(screen.getByTestId('draft-summary')).toHaveTextContent('Summer 2026');
  });
});
