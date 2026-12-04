import { useWorkflowStore } from '../store/workflow';

interface PlaceholderScreenProps {
  heading: string;
  /** What this screen will do once implemented. */
  plan: string;
}

/** Honest stand-in for workflow steps that are not built yet. Simulates nothing. */
export function PlaceholderScreen({ heading, plan }: PlaceholderScreenProps) {
  const navigate = useWorkflowStore((state) => state.navigate);
  return (
    <div className="space-y-4 p-4 sm:p-6">
      <h1 className="m-0 text-2xl font-bold">{heading}</h1>
      <p className="m-0 bevel-in bg-paper p-3 font-bold">Coming in a later task.</p>
      <p className="m-0 text-ink-soft">{plan}</p>
      <button type="button" className="btn" onClick={() => navigate('library')}>
        Back to library
      </button>
    </div>
  );
}
