import { create } from 'zustand';
import { createDiskDraft, type DiskDraft, type TitleError } from '../core/disk';

export type StepId = 'library' | 'create' | 'import' | 'curate' | 'write' | 'view';

export interface StepInfo {
  readonly id: StepId;
  readonly label: string;
  readonly optional?: boolean;
}

/** Workflow order: Library -> Create disk -> Import -> (AI review) -> Writer -> Viewer. */
export const STEPS: readonly StepInfo[] = [
  { id: 'library', label: 'Library' },
  { id: 'create', label: 'Create disk' },
  { id: 'import', label: 'Import' },
  { id: 'curate', label: 'AI review', optional: true },
  { id: 'write', label: 'Writer' },
  { id: 'view', label: 'Viewer' },
];

export function stepLabel(id: StepId): string {
  return STEPS.find((step) => step.id === id)?.label ?? id;
}

export interface WorkflowState {
  step: StepId;
  /** Text for the aria-live region; set on every navigation. */
  announcement: string;
  /** Session-only draft. Not persisted anywhere. */
  draft: DiskDraft | null;
  navigate: (step: StepId) => void;
  /** Validates and stores a draft, then moves to Import. Returns an error code on failure. */
  startDraft: (title: string, color: string) => TitleError | null;
}

export const initialWorkflowState = {
  step: 'library' as StepId,
  announcement: '',
  draft: null as DiskDraft | null,
};

export const useWorkflowStore = create<WorkflowState>()((set) => ({
  ...initialWorkflowState,
  navigate: (step) => set({ step, announcement: `Showing ${stepLabel(step)}.` }),
  startDraft: (title, color) => {
    const result = createDiskDraft(title, color, { id: crypto.randomUUID(), now: new Date() });
    if (!result.ok) return result.error;
    set({
      draft: result.draft,
      step: 'import',
      announcement: `Draft disk "${result.draft.title}" created. Showing Import.`,
    });
    return null;
  },
}));
