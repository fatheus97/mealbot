/**
 * The brand mark, as in public/brand/mark-full.svg. Drawn, not loaded: the app
 * can open without a connection, and its worker (public/sw.js) keeps only the
 * files the page itself names. AuthBar.test.tsx compares it with the file.
 */
export function Mark({ size }: { size: number }) {
  return (
    <svg viewBox="-2 -2 36 36" width={size} height={size} aria-hidden="true" focusable="false">
      <rect x="-2" y="-2" width="36" height="36" fill="#2F7D3B" />
      <g transform="translate(0 1.5)" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11.5 7.5v3M16 6.5v4M20.5 7.5v3" stroke="#FFFFFF" />
        <path d="M7 14.5h18a9 9 0 0 1-18 0z" fill="#FFFFFF" />
        <path d="M12 18l3 3 5-5" stroke="#2F7D3B" />
      </g>
    </svg>
  );
}
