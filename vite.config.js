import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function serveWorkspaceFiles() {
  const mount = (server) => {
    server.middlewares.use((req, res, next) => {
      const urlPath = decodeURIComponent((req.url || "").split("?")[0]);
      const match = urlPath.match(/^\/(data|assets)\/([A-Za-z0-9._-]+)$/);
      if (!match) return next();
      const filePath = path.join(rootDir, match[1], match[2]);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return next();
      const ext = path.extname(filePath).toLowerCase();
      const types = {
        ".tle": "text/plain; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".jpg": "image/jpeg",
        ".png": "image/png",
      };
      res.setHeader("Content-Type", types[ext] || "application/octet-stream");
      res.setHeader("Cache-Control", "public, max-age=60");
      fs.createReadStream(filePath).pipe(res);
    });
  };
  return { name: "orbital-workspace-files", configureServer: mount, configurePreviewServer: mount };
}

export default defineConfig({
  root: "src",
  base: "./",
  publicDir: "../public",
  plugins: [serveWorkspaceFiles()],
  worker: { format: "es" },
  server: {
    host: "0.0.0.0",
    port: 5173,
    fs: { allow: [rootDir] },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsDir: "bundle",
    target: "es2020",
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
