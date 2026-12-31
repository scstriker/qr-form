import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    target: ['es2020', 'chrome90', 'safari14'],
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // The download may happen after a deploy, while answers live only in the open tab.
        chunkFileNames(chunk) {
          if (chunk.facadeModuleId?.endsWith('/shared/pdf/generate.ts')) {
            return 'assets/receipt-generator-v1.js';
          }
          if (chunk.facadeModuleId?.endsWith('/src/fill/pdf-assets.ts')) {
            return 'assets/receipt-font-v1.js';
          }
          return 'assets/[name]-[hash].js';
        },
        manualChunks(id) {
          // Never import a newer copy of the application entry from an older receipt page.
          if (/\/shared\/(template|pdf\/(catalog|beijing-time))\.ts$/.test(id)) return 'form-common';
          if (id.includes('exceljs')) return 'vendor-exceljs';
          if (id.includes('pdf-lib') || id.includes('@pdf-lib/fontkit')) return 'vendor-pdf';
          if (id.includes('fflate')) return 'vendor-fflate';
          if (id.includes('qrcode')) return 'vendor-qrcode';
          if (id.includes('antd') || id.includes('@ant-design')) {
            return 'vendor-antd';
          }
        },
      },
    },
  },
});
