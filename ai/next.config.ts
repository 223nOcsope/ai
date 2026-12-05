import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native binaries must not be bundled.
  serverExternalPackages: ["ffmpeg-static", "ffprobe-static", "archiver", "pg"],
  poweredByHeader: false,
};

export default nextConfig;
