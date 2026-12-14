import type { NextConfig } from 'next'

// Production: a fully static export (web/out) that the FastAPI backend serves — no Node.js at runtime.
// Development (`npm run dev`): pages come from Next.js and /api is proxied to the backend on :8000.
const isDev = process.env.NODE_ENV === 'development'
const apiTarget = process.env.API_PROXY_TARGET || 'http://127.0.0.1:8000'

const nextConfig: NextConfig = {
  trailingSlash: true,
  images: { unoptimized: true },
  ...(isDev
    ? { rewrites: async () => [{ source: '/api/:path*', destination: `${apiTarget}/api/:path*` }] }
    : { output: 'export' })
}

export default nextConfig
