/**
 * The QueryVerdict symbol (DESIGN_SYSTEM §1): two offset square brackets meeting around a single
 * join point, in one colour with an accent point. Decorative: always paired with the name.
 */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M10 3.5H3.5v13H10" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="miter" />
      <path d="M14 7.5h6.5v13H14" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="miter" />
      <rect className="logo-point" x="10" y="10" width="4" height="4" />
    </svg>
  );
}
