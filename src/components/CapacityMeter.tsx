import { MAX_DISK_BYTES } from '../core/constants';
import { formatByteCount } from '../core/disk';

export function capacityPercent(bytes: number): string {
  return `${((bytes / MAX_DISK_BYTES) * 100).toFixed(2)}%`;
}

/** Exact bytes and percentage of the 1,474,560-byte capacity, with a meter. */
export function CapacityMeter({ bytes, label }: { readonly bytes: number; readonly label: string }) {
  return (
    <div className="space-y-1">
      <p className="m-0" data-testid="disk-size">
        <strong data-testid="disk-bytes">{formatByteCount(bytes)}</strong> bytes ·{' '}
        <span data-testid="disk-percent">{capacityPercent(bytes)}</span> of{' '}
        {formatByteCount(MAX_DISK_BYTES)} bytes
      </p>
      <progress className="h-4 w-full" max={MAX_DISK_BYTES} value={bytes} aria-label={label}>
        {capacityPercent(bytes)}
      </progress>
    </div>
  );
}
