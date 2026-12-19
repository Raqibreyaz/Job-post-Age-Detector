import { build } from 'vite';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.resolve(ROOT, 'dist');
const isWatch = process.argv.includes('--watch');

function copyStaticAssets() {
  mkdirSync(DIST, { recursive: true });
  cpSync(path.resolve(ROOT, 'public/manifest.json'), path.resolve(DIST, 'manifest.json'));
  cpSync(path.resolve(ROOT, 'src/styles.css'), path.resolve(DIST, 'styles.css'));

  const iconsSrc = path.resolve(ROOT, 'public/icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, path.resolve(DIST, 'icons'), { recursive: true });
  }
}

function assertStandaloneBundle(filePath) {
  const code = readFileSync(filePath, 'utf8');
  const trimmed = code.trim();
  const hasTopLevelImport = /(^|;|\n)\s*import\s+[\w{*'"]/m.test(trimmed);
  const hasTopLevelExport = /(^|;|\n)\s*export\s+(default|\{|const|function|class)/m.test(trimmed);
  if (hasTopLevelImport || hasTopLevelExport) {
    throw new Error(
      `Bundle ${path.relative(ROOT, filePath)} is not standalone (found ES import/export statement).`
    );
  }
}

function createContentScriptConfig(entryFile, globalName, outFileName) {
  return {
    configFile: false,
    publicDir: false,
    build: {
      outDir: DIST,
      emptyOutDir: false,
      sourcemap: false,
      minify: 'esbuild',
      target: 'es2022',
      watch: isWatch ? {} : null,
      lib: {
        entry: path.resolve(ROOT, entryFile),
        name: globalName,
        formats: ['iife'],
        fileName: () => outFileName
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
          extend: true
        }
      }
    }
  };
}

function createPopupConfig() {
  return {
    configFile: false,
    root: path.resolve(ROOT, 'src/popup'),
    base: './',
    publicDir: false,
    build: {
      outDir: DIST,
      emptyOutDir: false,
      sourcemap: false,
      minify: 'esbuild',
      target: 'es2022',
      watch: isWatch ? {} : null,
      rollupOptions: {
        input: {
          popup: path.resolve(ROOT, 'src/popup/popup.html')
        },
        output: {
          entryFileNames: 'popup.js',
          chunkFileNames: 'popup-[name].js',
          assetFileNames: (assetInfo) => {
            if (assetInfo.name && assetInfo.name.endsWith('.css')) {
              return 'popup.css';
            }
            return 'assets/[name][extname]';
          }
        }
      }
    }
  };
}

async function run() {
  if (!isWatch && existsSync(DIST)) {
    rmSync(DIST, { recursive: true, force: true });
  }
  mkdirSync(DIST, { recursive: true });

  copyStaticAssets();

  await build(createContentScriptConfig('src/interceptor.ts', 'JobAgeInterceptor', 'interceptor.js'));
  await build(createContentScriptConfig('src/content.ts', 'JobAgeContent', 'content.js'));
  await build(createPopupConfig());

  if (!isWatch) {
    assertStandaloneBundle(path.resolve(DIST, 'interceptor.js'));
    assertStandaloneBundle(path.resolve(DIST, 'content.js'));

    // Ensure popup.html references local relative assets cleanly
    const popupHtmlPath = path.resolve(DIST, 'popup.html');
    const html = readFileSync(popupHtmlPath, 'utf8');
    if (html.includes('src="/')) {
      writeFileSync(popupHtmlPath, html.replaceAll('src="/', 'src="./').replaceAll('href="/', 'href="./'));
    }

    console.log('✓ JobAge MV3 build complete -> dist/');
  } else {
    console.log('Watching JobAge MV3 bundles...');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
