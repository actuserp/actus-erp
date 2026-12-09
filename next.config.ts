import type { NextConfig } from "next";

/* Dev mode is how start.bat runs the app locally; the floating Next.js dev
   tools button (black circle "N", bottom left) is hidden so it never sits
   on top of the sidebar. */
const nextConfig: NextConfig = {
  devIndicators: false,
};

export default nextConfig;
