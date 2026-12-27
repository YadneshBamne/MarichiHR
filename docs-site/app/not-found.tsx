import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-6 py-24 text-center">
      <h1 className="font-display text-4xl font-semibold">Page not found</h1>
      <p className="mt-3 text-muted-foreground">That page does not exist (yet). Try the search at the top, or start from the home page.</p>
      <Link href="/" className="mt-6 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Back to the docs</Link>
    </div>
  )
}
