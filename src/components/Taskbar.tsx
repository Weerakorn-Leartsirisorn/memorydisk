import { STEPS, useWorkflowStore } from '../store/workflow';

/** Bottom taskbar. Doubles as workflow navigation; each step is a real button. */
export function Taskbar() {
  const step = useWorkflowStore((state) => state.step);
  const navigate = useWorkflowStore((state) => state.navigate);

  return (
    <nav aria-label="Workflow steps" className="bevel-out bg-silver px-2 py-1">
      <ol className="m-0 flex list-none gap-1 overflow-x-auto p-1">
        {STEPS.map((item) => (
          <li key={item.id} className="shrink-0">
            <button
              type="button"
              className="btn"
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
