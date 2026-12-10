import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { readFileSync } from 'node:fs';

// 渲染层要知道自己的版本号（更新说明卡按版本取 CHANGELOG），构建时从 package.json 注入
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as { version: string };

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    target: 'esnext',
    outDir: '../lyrae-build/web',
    emptyOutDir: true,
  },
});
