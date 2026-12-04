import { STEPS, useWorkflowStore } from '../store/workflow';

/** Bottom taskbar. Doubles as workflow navigation; each step is a real button. */
export function Taskbar() {
  const step = useWorkflowStore((state) => state.step);
  const navigate = useWorkflowStore((state) => state.navigate);

  return (
    <nav aria-label="Workflow steps" className="bevel-out bg-silver px-2 py-1">
      <ol className="m-0 flex list-none flex-wrap gap-1 p-1">
        {STEPS.map((item) => (
          <li key={item.id} className="min-w-0">
            <button
              type="button"
              className="btn !min-h-9 !px-2 text-sm sm:!px-4 sm:text-base"
              aria-current={item.id === step ? 'step' : undefined}
              onClick={() => navigate(item.id)}
            >
              {item.label}
              {item.optional ? <span className="text-xs font-normal"> (optional)</span> : null}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
