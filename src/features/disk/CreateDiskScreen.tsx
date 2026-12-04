import { useState, type FormEvent } from 'react';
import { FloppyDisk } from '../../components/FloppyDisk';
import { TITLE_MAX_LENGTH } from '../../core/constants';
import {
  DEFAULT_DISK_COLOR,
  DISK_COLORS,
  titleErrorMessage,
  titleLength,
  validateTitle,
} from '../../core/disk';
import { useWorkflowStore } from '../../store/workflow';

/** Create-disk form. Produces a session-only draft; nothing is saved yet. */
export function CreateDiskScreen() {
  const startDraft = useWorkflowStore((state) => state.startDraft);
  const navigate = useWorkflowStore((state) => state.navigate);
  const [title, setTitle] = useState('');
  const [color, setColor] = useState(DEFAULT_DISK_COLOR);
  const [error, setError] = useState<string | null>(null);

  const count = titleLength(title.trim());

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const failure = startDraft(title, color);
    if (failure) setError(titleErrorMessage(failure));
  }

  function onTitleChange(value: string) {
    setTitle(value);
    // Show "too long" immediately. Show "empty" only after a failed submit, and clear it once fixed.
    const result = validateTitle(value);
    if (result.ok) setError(null);
    else if (result.error === 'too-long' || error) setError(titleErrorMessage(result.error));
  }

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <h1 className="m-0 text-2xl font-bold">Create disk</h1>

      <form onSubmit={onSubmit} noValidate className="grid gap-6 sm:grid-cols-[1fr_12rem]">
        <div className="space-y-5">
          <div className="space-y-1">
            <label htmlFor="disk-title" className="font-bold">
              Title
            </label>
            <input
              id="disk-title"
              className="field"
              type="text"
              autoComplete="off"
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'title-hint title-error' : 'title-hint'}
            />
            <p id="title-hint" className="m-0 text-sm text-ink-soft">
              1 to {TITLE_MAX_LENGTH} characters. {count} / {TITLE_MAX_LENGTH}
            </p>
            {error ? (
              <p id="title-error" role="alert" className="m-0 text-sm font-bold text-[#8a1c1c]">
                {error}
              </p>
            ) : null}
          </div>

          <fieldset className="m-0 space-y-2 border-0 p-0">
            <legend className="p-0 font-bold">Shell color</legend>
            <div className="flex flex-wrap gap-3">
              {DISK_COLORS.map((option) => (
                <label key={option.id} className="relative cursor-pointer">
                  <input
                    type="radio"
                    name="shell-color"
                    value={option.hex}
                    checked={color === option.hex}
                    onChange={() => setColor(option.hex)}
                    className="peer sr-only"
                  />
                  <span
                    className="bevel-out flex items-center gap-2 bg-silver px-2 py-1 peer-checked:bevel-in peer-checked:bg-paper peer-checked:font-bold peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-5 w-5 border-2 border-ink"
                      style={{ backgroundColor: option.hex }}
                    />
                    {option.name}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn btn-primary">
              Continue to import
            </button>
            <button type="button" className="btn" onClick={() => navigate('library')}>
              Cancel
            </button>
          </div>
        </div>

        <div className="flex flex-col items-center gap-2" aria-hidden="true">
          <FloppyDisk color={color} title={title.trim()} className="h-40 w-40" />
          <span className="text-sm text-ink-soft">Preview</span>
        </div>
      </form>
    </div>
  );
}
