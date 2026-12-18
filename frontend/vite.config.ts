import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/candleguard-ui/",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/admin": "http://localhost:8080",
      "/health": "http://localhost:8080",
      "/candleguard": "http://localhost:8082",
      "/intelligence": "http://localhost:8083",
    },
  },
});
