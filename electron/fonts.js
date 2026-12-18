import { getFonts2 } from 'font-list';

export function normalizeSystemFonts(fonts = []) {
  const families = new Map();
  for (const font of fonts) {
    const family = String(font?.name || font?.familyName || '')
      .replace(/^(["'])(.*)\1$/, '$2')
      .trim();
    if (!family || family.length > 128 || /[\u0000-\u001f\u007f"\\;{}]/.test(family)) continue;
    const key = family.toLocaleLowerCase('en-US');
    const existing = families.get(key);
    families.set(key, { family, monospace: Boolean(existing?.monospace || font?.monospace) });
  }
  return [...families.values()].sort((left, right) =>
    left.family.localeCompare(right.family, undefined, { sensitivity: 'base' }),
  );
}

const LEGACY_SYSTEM_FONTS = new Set(['geist', 'geist mono', 'harmonyos sans sc']);
let cachedDefaultFonts = null;
let pendingDefaultFonts = null;

export function needsSystemFontCheck(appearance = {}) {
  return ['sansFont', 'monoFont', 'proseFont'].some((key) =>
    LEGACY_SYSTEM_FONTS.has(
      String(appearance?.[key] || '')
        .trim()
        .toLowerCase(),
    ),
  );
}

export async function listSystemFonts(reader = getFonts2) {
  if (reader !== getFonts2) return normalizeSystemFonts(await reader({ disableQuoting: true }));
  if (cachedDefaultFonts) return cachedDefaultFonts;
  if (!pendingDefaultFonts) {
    pendingDefaultFonts = Promise.resolve(reader({ disableQuoting: true }))
      .then((fonts) => {
        cachedDefaultFonts = normalizeSystemFonts(fonts);
        return cachedDefaultFonts;
      })
      .finally(() => {
        pendingDefaultFonts = null;
      });
  }
  return pendingDefaultFonts;
}
