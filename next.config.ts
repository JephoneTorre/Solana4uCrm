import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite"],
  poweredByHeader: false,
  agentRules: false,
  experimental: {agentUpgrade:false},
  devIndicators: false,
};
export default config;
