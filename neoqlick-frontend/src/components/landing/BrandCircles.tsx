/**
 * The brand's two overlapping circles and their lens, drawn behind a landing's illustration
 * (viewBox 480 × 420; the lens points are where circles of r=150 at x=190 and x=290 meet).
 */
export function BrandCircles() {
  return (
    <g>
      <circle cx="190" cy="210" r="150" fill="var(--color-brand)" fillOpacity="0.1" />
      <circle cx="290" cy="210" r="150" fill="var(--color-brand-light)" fillOpacity="0.2" />
      <path
        d="M240 68.6A150 150 0 0 0 240 351.4A150 150 0 0 0 240 68.6Z"
        fill="var(--color-accent)"
        fillOpacity="0.16"
      />
    </g>
  );
}
