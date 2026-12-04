import { useId } from 'react';

interface FloppyDiskProps {
  /** Shell color as a hex string. */
  color: string;
  /** Optional text printed on the label. Clipped to the label area. */
  title?: string;
  className?: string;
}

/** Decorative 3.5-inch floppy. The shell is translucent so the background shows through. */
export function FloppyDisk({ color, title, className }: FloppyDiskProps) {
  const uid = useId();
  const shine = `${uid}-shine`;
  const metal = `${uid}-metal`;
  const clip = `${uid}-clip`;

  return (
    <svg
      viewBox="0 0 200 200"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={shine} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.65" />
          <stop offset="0.45" stopColor="#ffffff" stopOpacity="0.05" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id={metal} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f4f6fa" />
          <stop offset="1" stopColor="#a9aebb" />
        </linearGradient>
        <clipPath id={clip}>
          <rect x="30" y="122" width="140" height="22" />
        </clipPath>
      </defs>

      {/* Body with the clipped top-right corner of a real 3.5-inch disk */}
      <path
        d="M14 6 H170 L194 30 V186 a8 8 0 0 1 -8 8 H14 a8 8 0 0 1 -8 -8 V14 a8 8 0 0 1 8 -8 Z"
        fill={color}
        fillOpacity="0.88"
        stroke="#12141f"
        strokeOpacity="0.55"
        strokeWidth="2"
      />
      <path
        d="M14 6 H170 L194 30 V186 a8 8 0 0 1 -8 8 H14 a8 8 0 0 1 -8 -8 V14 a8 8 0 0 1 8 -8 Z"
        fill={`url(#${shine})`}
      />

      {/* Metal shutter */}
      <rect x="54" y="6" width="92" height="62" fill={`url(#${metal})`} stroke="#5a5f70" strokeWidth="1.5" />
      <rect x="116" y="14" width="20" height="46" fill="#343a52" />
      <rect x="116" y="14" width="20" height="46" fill="none" stroke="#12141f" strokeOpacity="0.6" />

      {/* Paper label */}
      <rect x="22" y="92" width="156" height="94" fill="#ffffff" stroke="#5a5f70" strokeWidth="1.5" />
      <rect x="22" y="92" width="156" height="22" fill="#a58cda" />
      <text x="30" y="108" fontSize="11" fontWeight="700" fill="#12141f" fontFamily="Tahoma, Verdana, sans-serif">
        HD 1.44 MB
      </text>
      <g clipPath={`url(#${clip})`}>
        <text x="100" y="138" textAnchor="middle" fontSize="14" fontWeight="700" fill="#12141f" fontFamily="Tahoma, Verdana, sans-serif">
          {title ?? ''}
        </text>
      </g>
      <line x1="30" y1="156" x2="170" y2="156" stroke="#8a8f9c" />
      <line x1="30" y1="170" x2="170" y2="170" stroke="#8a8f9c" />

      {/* Write-protect notch */}
      <rect x="12" y="176" width="8" height="10" fill="#12141f" fillOpacity="0.7" />
    </svg>
  );
}
