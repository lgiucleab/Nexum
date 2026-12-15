/** Nexum's logo: the linked N (four nodes on the strokes of an N) on a clay tile. */

/** The logo as an inline SVG, `size` pixels square; decorative (the name is written next to it). */
export function NexumMark({ size = 40 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 64 64">
      <rect width="64" height="64" rx="14" fill="#d97757" />
      <g transform="translate(32 32) scale(0.8) translate(-32 -32)" fill="#fff">
        <path
          d="M16 48 V16 L48 48 V16"
          fill="none"
          stroke="#fff"
          strokeWidth="5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <circle cx="16" cy="48" r="7" />
        <circle cx="16" cy="16" r="7" />
        <circle cx="48" cy="48" r="7" />
        <circle cx="48" cy="16" r="7" />
      </g>
    </svg>
  );
}
