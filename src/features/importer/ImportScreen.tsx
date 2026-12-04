import { PlaceholderScreen } from '../../components/PlaceholderScreen';
import { useWorkflowStore } from '../../store/workflow';

export function ImportScreen() {
  const draft = useWorkflowStore((state) => state.draft);
  return (
    <div>
      <PlaceholderScreen
        heading="Import memories"
        plan="Photo and note import with previews, ordering, captions and pinning will be added here. Your original files will never be changed."
      />
      {draft ? (
        <p className="m-0 px-4 pb-4 sm:px-6" data-testid="draft-summary">
          Current draft: <strong>{draft.title}</strong> (session only, not saved).
        </p>
      ) : null}
    </div>
  );
}
