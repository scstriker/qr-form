import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  cacheDir: '/tmp/itei-vite-cache',
  plugins: [react()],
  build: {
    target: ['es2020', 'chrome90', 'safari14'],
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('exceljs')) return 'vendor-exceljs';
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
