/** The NexumAI Studio logo: a hub with four agents around one centre, on a dark tile. */

/** The logo as an inline SVG, `size` pixels square; decorative (the name is written next to it). */
export function NexumMark({ size = 40 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 64 64">
      <rect width="64" height="64" rx="14" fill="#1f1e1d" />
      <rect
        x=".5"
        y=".5"
        width="63"
        height="63"
        rx="13.5"
        fill="none"
        stroke="#fff"
        strokeOpacity=".1"
      />
      <g transform="translate(32 32) scale(0.82) translate(-32 -32)">
        {/* One spoke per agent; the centre is Studio. */}
        <g stroke="#f2f1ec" strokeWidth="3.5" strokeLinecap="round">
          <line x1="32" y1="32" x2="17" y2="17" />
          <line x1="32" y1="32" x2="47" y2="17" />
          <line x1="32" y1="32" x2="47" y2="47" />
          <line x1="32" y1="32" x2="17" y2="47" />
        </g>
        <circle cx="32" cy="32" r="8.5" fill="#f2f1ec" />
        <g fill="#2dd8d3">
          <circle cx="16" cy="16" r="5.5" />
          <circle cx="48" cy="16" r="5.5" />
          <circle cx="48" cy="48" r="5.5" />
          <circle cx="16" cy="48" r="5.5" />
        </g>
      </g>
    </svg>
  );
}
