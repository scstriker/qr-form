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
        manualChunks(id) {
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
