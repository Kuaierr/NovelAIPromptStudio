import fs from 'node:fs/promises';
import path from 'node:path';

const VIRTUAL_ID = 'virtual:remixicon.css';
const RESOLVED_ID = '\0' + VIRTUAL_ID;
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css']);

async function walkSourceFiles(dir, out = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkSourceFiles(full, out);
    } else if (
      SCAN_EXTENSIONS.has(path.extname(entry.name)) &&
      !/\.test\.[^.]+$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

function parseGlyphMap(css) {
  const glyphs = new Map();
  const re = /\.ri-([a-z0-9-]+):{1,2}before\s*\{\s*content:\s*("[^"]+"|'[^']+')\s*;?\s*\}/g;
  let match;
  while ((match = re.exec(css))) {
    glyphs.set(match[1], match[2]);
  }
  return glyphs;
}

async function scanUsedIcons(srcDir, glyphs) {
  const used = new Set();
  const files = await walkSourceFiles(srcDir);
  const literalRe = /['"`]([a-z0-9]+(?:-[a-z0-9]+)*)['"`]/g;
  const classRe = /\bri-([a-z0-9]+(?:-[a-z0-9]+)*)\b/g;
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    let m;
    while ((m = literalRe.exec(text))) {
      if (glyphs.has(m[1])) used.add(m[1]);
    }
    while ((m = classRe.exec(text))) {
      if (glyphs.has(m[1])) used.add(m[1]);
    }
  }
  return [...used].sort();
}

export function trimmedRemixIcon() {
  let root = process.cwd();
  let building = false;
  let testing = false;
  let glyphs = new Map();
  let woff2Bytes = null;
  let lastKey = '';

  const buildCss = (icons, fontUrl) => {
    const lines = [
      `@font-face { font-family: "remixicon"; src: url("${fontUrl}") format("woff2"); font-display: swap; }`,
      `[class^="ri-"], [class*=" ri-"] { font-family: 'remixicon' !important; font-style: normal; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }`,
    ];
    for (const name of icons) {
      const content = glyphs.get(name);
      if (content) lines.push(`.ri-${name}:before { content: ${content}; }`);
    }
    return lines.join('\n') + '\n';
  };

  return {
    name: 'trimmed-remixicon',
    async configResolved(config) {
      root = config.root || process.cwd();
      building = config.command === 'build';
      testing = config.mode === 'test' || Boolean(process.env.VITEST);
      if (testing) return;
      const fontsDir = path.join(root, 'node_modules', 'remixicon', 'fonts');
      const [cssText, fontBuf] = await Promise.all([
        fs.readFile(path.join(fontsDir, 'remixicon.css'), 'utf8'),
        fs.readFile(path.join(fontsDir, 'remixicon.woff2')),
      ]);
      glyphs = parseGlyphMap(cssText);
      woff2Bytes = fontBuf;
    },
    resolveId(source) {
      if (source === VIRTUAL_ID) return RESOLVED_ID;
    },
    async load(source) {
      if (source !== RESOLVED_ID) return;
      if (testing || !woff2Bytes) return '';
      const icons = await scanUsedIcons(path.join(root, 'src'), glyphs);
      lastKey = icons.join(',');
      const url = building
        ? `__VITE_ASSET__${this.emitFile({ type: 'asset', name: 'remixicon.woff2', source: woff2Bytes })}__`
        : '/__fonts/remixicon.woff2';
      return buildCss(icons, url);
    },
    configureServer(server) {
      server.middlewares.use('/__fonts/remixicon.woff2', (_req, res) => {
        res.statusCode = woff2Bytes ? 200 : 404;
        res.setHeader('Content-Type', 'font/woff2');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.end(woff2Bytes);
      });
      const srcDir = path.join(root, 'src');
      server.watcher.on('change', async (file) => {
        if (!file.startsWith(srcDir) || !SCAN_EXTENSIONS.has(path.extname(file))) return;
        const icons = await scanUsedIcons(srcDir, glyphs);
        const key = icons.join(',');
        if (key === lastKey) return;
        lastKey = key;
        const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          server.ws.send({ type: 'full-reload' });
        }
      });
    },
  };
}
