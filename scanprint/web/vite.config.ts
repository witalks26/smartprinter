import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  build: {
    // Old phones: Chrome 87+ and iPhones on iOS 14+.
    target: ['chrome87', 'safari14', 'firefox78'],
    rollupOptions: { input: { app: 'index.html', preview: 'preview.html' } },
  },
  server: {
    port: 5173,
    strictPort: true,
    // The preview frame is sandboxed, so its origin is "null".
    cors: { origin: ['http://localhost:5173', 'null'] },
    proxy: { '/api': 'http://localhost:3000' },
  },
})
