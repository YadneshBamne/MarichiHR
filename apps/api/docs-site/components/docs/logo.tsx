// The MarichiHR mark: a disc, honey on the left and charcoal on the right.
export function Logo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} role="img" aria-label="MarichiHR">
      <circle cx="16" cy="16" r="15" fill="#252523" />
      <path d="M16 1a15 15 0 0 0 0 30z" fill="#f6c343" />
      <circle cx="16" cy="16" r="5" fill="#f6f1e8" />
    </svg>
  )
}
