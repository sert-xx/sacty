/**
 * Sacty のマーク。ファビコン（public/brand.svg）と同じ形と色にする。
 * 明暗で変えないので、ここだけは固定の色を使う。隣に製品名があるため、読み上げない。
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" aria-hidden="true" focusable="false" className={className}>
      <rect width="512" height="512" rx="116" fill="#111633" />
      <path
        d="M344 160 H208 A48 48 0 0 0 208 256 H304 A48 48 0 0 1 304 352 H168"
        fill="none"
        stroke="#7C86FF"
        strokeWidth="44"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="344" cy="160" r="34" fill="#FFFFFF" />
      <circle cx="168" cy="352" r="34" fill="#FFD66B" />
    </svg>
  );
}
