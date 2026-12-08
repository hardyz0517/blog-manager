import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { strictPort: true, port: 1420, watch: { ignored: ['**/src-tauri/**', '**/release/**'] } },
  build: {
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (/node_modules\/(?:@radix-ui|@floating-ui)\//.test(id)) return 'ui-primitives'
          if (/node_modules\/overlayscrollbars(?:-react)?\//.test(id)) return 'scrollbars'
        },
      },
    },
  },
})
