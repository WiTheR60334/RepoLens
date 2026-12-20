import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

/**
 * Response headers for every route. No full Content-Security-Policy yet
 * (Next.js inline scripts would need nonces); `frame-ancestors 'none'` and
 * X-Frame-Options stop the app being framed, so approve and investigate
 * buttons cannot be clickjacked. Vercel adds HSTS on its domains.
 */
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Compiles "use workflow" / "use step" directives and adds the routes the
// Workflow runtime calls (/.well-known/workflow/*).
export default withWorkflow(nextConfig);
