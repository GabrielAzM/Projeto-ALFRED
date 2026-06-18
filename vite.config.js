import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Sem proxy e sem .env: a chave do Gemini agora vive dentro do n8n,
// nunca no navegador. O app só fala com o webhook do seu workflow.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
})
