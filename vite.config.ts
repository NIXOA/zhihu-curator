import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function copyExtensionStaticFiles() {
  return {
    name: 'copy-extension-static-files',
    closeBundle() {
      const distDir = path.resolve(rootDir, 'dist');
      fs.mkdirSync(distDir, { recursive: true });
      fs.copyFileSync(path.resolve(rootDir, 'manifest.json'), path.resolve(distDir, 'manifest.json'));
      const iconsSrc = path.resolve(rootDir, 'public/icons');
      const iconsDest = path.resolve(distDir, 'icons');
      if (fs.existsSync(iconsSrc)) {
        fs.mkdirSync(iconsDest, { recursive: true });
        for (const file of fs.readdirSync(iconsSrc)) {
          fs.copyFileSync(path.join(iconsSrc, file), path.join(iconsDest, file));
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const define = {
    'process.env.NODE_ENV': JSON.stringify('production'),
  };
  const postcss = {
    plugins: [
      tailwindcss({ config: path.resolve(rootDir, 'tailwind.config.ts') }),
      autoprefixer(),
    ],
  };

  if (mode === 'pageHook') {
    return {
      root: rootDir,
      publicDir: false,
      define,
      css: { postcss },
      plugins: [copyExtensionStaticFiles()],
      build: {
        outDir: path.resolve(rootDir, 'dist/inject'),
        emptyOutDir: false,
        minify: 'esbuild' as const,
        sourcemap: false,
        lib: {
          entry: path.resolve(rootDir, 'src/inject/pageHook.ts'),
          name: 'ZhihuCuratorPageHook',
          formats: ['iife'] as const,
          fileName: () => 'pageHook.js',
        },
        rollupOptions: {
          output: { inlineDynamicImports: true },
        },
      },
    };
  }

  if (mode === 'content') {
    return {
      root: rootDir,
      publicDir: false,
      define,
      css: { postcss },
      plugins: [react()],
      build: {
        outDir: path.resolve(rootDir, 'dist/content'),
        emptyOutDir: false,
        minify: 'esbuild' as const,
        sourcemap: false,
        lib: {
          entry: path.resolve(rootDir, 'src/content/index.ts'),
          name: 'ZhihuCuratorContent',
          formats: ['iife'] as const,
          fileName: () => 'index.js',
        },
        rollupOptions: {
          output: { inlineDynamicImports: true },
        },
      },
    };
  }

  if (mode === 'background') {
    return {
      root: rootDir,
      publicDir: false,
      define,
      css: { postcss },
      build: {
        outDir: path.resolve(rootDir, 'dist/background'),
        emptyOutDir: false,
        minify: 'esbuild' as const,
        sourcemap: false,
        lib: {
          entry: path.resolve(rootDir, 'src/background/index.ts'),
          name: 'ZhihuCuratorBackground',
          formats: ['es'] as const,
          fileName: () => 'index.js',
        },
        rollupOptions: {
          output: { inlineDynamicImports: true },
        },
      },
    };
  }

  if (mode === 'pages') {
    return {
      root: path.resolve(rootDir, 'src'),
      base: './',
      publicDir: false,
      define,
      css: { postcss },
      plugins: [react()],
      build: {
        outDir: path.resolve(rootDir, 'dist'),
        emptyOutDir: false,
        sourcemap: false,
        rollupOptions: {
          input: {
            options: path.resolve(rootDir, 'src/options/index.html'),
            popup: path.resolve(rootDir, 'src/popup/index.html'),
          },
        },
      },
    };
  }

  // Default (vitest / dev)
  return {
    root: rootDir,
    publicDir: false,
    define,
    css: { postcss },
    plugins: [react()],
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts'],
    },
  };
});
