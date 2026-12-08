import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import istanbul from "vite-plugin-istanbul";
import { ports, urls } from "../../ports";

// COVERAGE=1 instruments src/ for the e2e impact map (window.__coverage__)
const coverage = process.env.COVERAGE === "1"
  ? [istanbul({ include: "src/*", extension: [".ts", ".tsx"], requireEnv: false, forceBuildInstrument: true })]
  : [];

export default defineConfig({
  plugins: [react(), ...coverage],
  define: {
    "import.meta.env.VITE_API_URL": JSON.stringify(urls.api),
    "import.meta.env.VITE_CRM_URL": JSON.stringify(urls.crm),
  },
  server: { host: "127.0.0.1", port: ports.portal, strictPort: true, allowedHosts: [".localhost"] },
});
