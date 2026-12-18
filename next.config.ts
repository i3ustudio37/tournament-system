import { deployment } from './src/lib/deployment';
import type { NextConfig } from "next";
import { version } from './package.json';

// Next 16.2's Turbopack trace misses the shared library loaded by sharp 0.35's versioned addon.
const sharpLibvipsFiles = ['./node_modules/@img/sharp-libvips-*/lib/libvips-cpp.*'];

const nextConfig: NextConfig = {
  // Turbopack matches these globs against App Router entries ending in /route.
  outputFileTracingIncludes: {
    '/t/*/intro/upload/route': sharpLibvipsFiles,
    '/p/*/intro/og/route': sharpLibvipsFiles,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_DEPLOY_ENV: process.env.VERCEL_ENV ?? 'development',
  },
  async redirects() {
    if (!deployment.origin || !deployment.legacyOrigin) return [];
    const legacyHost = new URL(deployment.legacyOrigin).host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [{
      source: '/:path((?!api(?:/|$)|\\.well-known(?:/|$)|_next(?:/|$)|board/[^/]+/revision/?$|sw\\.js$|offline\\.html$|offline\\.js$|manifest\\.webmanifest$).*)',
      has: [{ type: 'host', value: legacyHost }],
      missing: [
        { type: 'header', key: 'next-action' },
        { type: 'header', key: 'rsc' },
      ],
      destination: `${deployment.origin}/:path*`,
      permanent: false,
    }];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'",
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=()',
          },
        ],
      },
      ...['/p/:slug/intro', '/t/:id/intro/preview'].map((source) => ({
        source,
        headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'; frame-src https://www.youtube-nocookie.com" }],
      })),
      {
        source: '/t/:id/print',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-cache, no-store, must-revalidate',
          },
          {
            key: 'Content-Type',
            value: 'application/javascript; charset=utf-8',
          },
          {
            key: 'Content-Security-Policy',
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ];
  },

  // There is a stray package-lock.json in the home directory above this
  // project, which makes Next infer the wrong workspace root. Pin it.
  turbopack: {
    root: __dirname,
  },

  experimental: {
    serverActions: {
      /*
       * The roster import uploads an .xlsx through a Server Action, and the
       * default body limit is 1 MB — half of `MAX_UPLOAD_BYTES`. Without this,
       * a file between 1 and 2 MB is rejected by the framework before
       * `checkUploadFile` ever sees it, with an error the director cannot act
       * on. The extra 152 KB over 2 MB is headroom for the multipart
       * boundaries, part headers and the other form fields, which count
       * against this limit as well; the real ceiling is still the one in
       * `src/lib/teams/types.ts`, enforced on every upload.
       */
      bodySizeLimit: '2200kb',
    },
  },
};

export default nextConfig;
