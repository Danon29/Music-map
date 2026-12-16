import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  // Relative addresses, so the built site works from any folder of a
  // static hosting and not only from the root of a domain.
  base: './',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
})
