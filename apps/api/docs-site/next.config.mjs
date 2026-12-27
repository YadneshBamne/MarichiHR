/** @type {import('next').NextConfig} */
// A fully static site: `npm run build` writes plain files to ./out that any host can serve (Vercel, Netlify, nginx, a storage bucket).
const nextConfig = {
  output: 'export',
  basePath: '/docs', // the API serves this site at /docs
  trailingSlash: true,
  images: { unoptimized: true },
}

export default nextConfig
