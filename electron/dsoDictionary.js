import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { danbooruLookupName } from './danbooru.js';

const DICTIONARY_PATH = fileURLToPath(new URL('./data/dso-dictionary.json', import.meta.url));
const EXPECTED_CATEGORIES = [
  'Unsorted',
  'ArtistEra',
  'Subject',
  'Identity',
  'Body',
  'Clothing',
  'Action',
  'Environment',
  'Composition',
  'StyleQuality',
];

let cachedDictionary;
let cachedIndex;

function dictionary() {
  if (cachedDictionary) return cachedDictionary;
  const parsed = JSON.parse(fs.readFileSync(DICTIONARY_PATH, 'utf8'));
  if (
    parsed?.schema_version !== 1 ||
    JSON.stringify(parsed.categories) !== JSON.stringify(EXPECTED_CATEGORIES) ||
    !parsed.entries
  ) {
    throw new Error('内置 DSO Tag 词典格式无效');
  }
  cachedDictionary = parsed;
  return cachedDictionary;
}

function searchIndex() {
  if (cachedIndex) return cachedIndex;
  const data = dictionary();
  const categories = data.categories;
  const entries = data.entries;
  const keys = Object.keys(entries);
  const index = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const tag = keys[i];
    const entry = entries[tag];
    const tagLower = tag.toLowerCase();
    const tagSpace = tagLower.replaceAll('_', ' ');
    const zh = String(entry[0] || '');
    const zhLower = zh.toLowerCase();
    index[i] = {
      tag,
      tagLower,
      tagSpace,
      zh,
      zhLower,
      len: tag.length,
      category: categories[Number(entry[1])] || 'Unsorted',
    };
  }
  cachedIndex = index;
  return cachedIndex;
}

export function lookupDsoTags(values = []) {
  const data = dictionary();
  const found = new Map();
  for (const value of values) {
    const name = danbooruLookupName(value);
    const entry = data.entries[name];
    if (!name || !entry) continue;
    found.set(name, {
      canonical_tag: name,
      translation: String(entry[0] || ''),
      category: data.categories[Number(entry[1])] || 'Unsorted',
    });
  }
  return found;
}

export function dsoDictionaryMetadata() {
  const data = dictionary();
  return { source: data.source, stats: data.stats };
}

export { DICTIONARY_PATH };

function pickShortest(bucket, need) {
  if (bucket.length <= need) {
    return bucket.sort((a, b) => a.len - b.len || a.tag.localeCompare(b.tag));
  }
  // 按 Tag 长度分桶，只排序刚好填满 need 个结果的最短几档，避免对数万条长匹配做全量 localeCompare
  const byLen = new Map();
  let minLen = Infinity;
  let maxLen = 0;
  for (let i = 0; i < bucket.length; i++) {
    const item = bucket[i];
    const len = item.len;
    if (len < minLen) minLen = len;
    if (len > maxLen) maxLen = len;
    let group = byLen.get(len);
    if (!group) {
      group = [];
      byLen.set(len, group);
    }
    group.push(item);
  }
  const picked = [];
  for (let len = minLen; len <= maxLen && picked.length < need; len++) {
    const group = byLen.get(len);
    if (!group) continue;
    group.sort((a, b) => a.tag.localeCompare(b.tag));
    const take = Math.min(group.length, need - picked.length);
    for (let j = 0; j < take; j++) picked.push(group[j]);
  }
  return picked;
}

export function searchDsoTags(query, limit = 30) {
  const search = String(query || '')
    .trim()
    .toLowerCase()
    .replaceAll(' ', '_');
  if (!search) return [];
  const max = Math.min(50, Math.max(1, limit));
  const searchSpace = search.replaceAll('_', ' ');
  const index = searchIndex();
  const b0 = [];
  const b1 = [];
  const b2 = [];
  const b3 = [];
  for (let i = 0; i < index.length; i++) {
    const item = index[i];
    const inTag = item.tagLower.includes(search);
    const inZh = !inTag && item.zhLower.includes(search);
    if (!inTag && !inZh) continue;
    const tagSpace = item.tagSpace;
    const zhLower = item.zhLower;
    if (tagSpace === searchSpace || zhLower === searchSpace) b0.push(item);
    else if (tagSpace.startsWith(searchSpace) || zhLower.startsWith(searchSpace)) b1.push(item);
    else if (tagSpace.split(' ').includes(searchSpace)) b2.push(item);
    else b3.push(item);
  }
  const out = [];
  for (const bucket of [b0, b1, b2, b3]) {
    if (!bucket.length || out.length >= max) continue;
    for (const item of pickShortest(bucket, max - out.length)) {
      out.push({ tag: item.tag, translation: item.zh, category: item.category });
    }
  }
  return out;
}

/**
 * 补全候选的顺序：和输入完全一样的排最前（英文 Tag 或译文），然后是开头一样的、整词出现的，其余在后；同档短的在前。
 * @template {{ tag: string, translation?: string }} T
 * @param {T[]} items
 * @param {string} query
 * @returns {T[]}
 */
export function sortTagMatches(items, query) {
  const search = String(query || '')
    .trim()
    .toLowerCase()
    .replaceAll('_', ' ');
  const rank = (/** @type {T} */ item) => {
    const tag = item.tag.toLowerCase().replaceAll('_', ' ');
    const zh = String(item.translation || '').toLowerCase();
    if (tag === search || zh === search) return 0;
    if (tag.startsWith(search) || zh.startsWith(search)) return 1;
    if (tag.split(' ').includes(search)) return 2;
    return 3;
  };
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.item.tag.length - b.item.tag.length ||
        a.item.tag.localeCompare(b.item.tag),
    )
    .map(({ item }) => item);
}
