import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  build: { target: ['chrome87', 'safari14', 'firefox78'] }, // old phones too
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://localhost:3000' } },
})
