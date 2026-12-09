/**
 * One spelling for searching. The same place is written "Kattaqo'rg'on" (Uzbek Latin),
 * "Каттақўрғон" (Uzbek Cyrillic) and "Каттакурган" (Russian); a customer types whichever comes
 * first. `foldForSearch` turns all three into the same string, so a plain substring match finds
 * the place. The result is only ever compared with another folded string - it is not shown to
 * anyone and is not a transliteration.
 *
 * What cannot be folded (a different word: "bozor" and "рынок") is covered by aliases.
 */

const CYRILLIC: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 's',
  ч: 'ch',
  ш: 'sh',
  щ: 'sh',
  ъ: '',
  ы: 'i',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
  // Uzbek Cyrillic. "ў" is "oʻ" in Latin and "у" in Russian spelling, so all three become "u".
  ў: 'u',
  қ: 'k',
  ғ: 'g',
  ҳ: 'h',
};

const APOSTROPHES = /[ʻʼ‘’`´ʹ]/g;

export function foldForSearch(text: string): string {
  let s = text.normalize('NFKC').toLowerCase().replace(APOSTROPHES, "'");
  s = Array.from(s, (ch) => CYRILLIC[ch] ?? ch).join('');
  s = s
    .replace(/o'/g, 'u')
    .replace(/g'/g, 'g')
    .replace(/'/g, '')
    .replace(/kh/g, 'h')
    .replace(/q/g, 'k')
    .replace(/x/g, 'h')
    .replace(/w/g, 'v')
    .replace(/ts/g, 's')
    .replace(/dj/g, 'j')
    .replace(/iy/g, 'i')
    .replace(/ye/g, 'e')
    // Uzbek "o" is Russian "а": Toshkent / Ташкент, bozor / базар.
    .replace(/o/g, 'a')
    .replace(/[^a-z0-9]+/g, ' ')
    // Doubled letters are dropped in Russian spellings as often as not.
    .replace(/([a-z])\1+/g, '$1');
  return s.trim();
}

/** The words of a query, folded; at most `maxTokens`, so a pasted paragraph stays cheap. */
export function searchTokens(query: string, maxTokens = 6): string[] {
  const folded = foldForSearch(query);
  if (folded === '') return [];
  return [...new Set(folded.split(' '))].slice(0, maxTokens);
}

/** What is stored in `region_landmarks.search_text`: every name folded, one per line. */
export function buildSearchText(names: readonly string[]): string {
  const lines: string[] = [];
  for (const name of names) {
    const folded = foldForSearch(name);
    if (folded !== '' && !lines.includes(folded)) lines.push(folded);
  }
  return lines.join('\n');
}

export function matchesAllTokens(foldedText: string, tokens: readonly string[]): boolean {
  return tokens.every((t) => foldedText.includes(t));
}

/**
 * 0 = a name is exactly the query, 1 = a name starts with it, 2 = some word of a name starts
 * with the first word typed, 3 = the words are only somewhere inside.
 */
export function matchRank(searchText: string, query: string): 0 | 1 | 2 | 3 {
  const folded = foldForSearch(query);
  const first = folded.split(' ')[0] ?? '';
  let best: 0 | 1 | 2 | 3 = 3;
  for (const line of searchText.split('\n')) {
    if (line === folded) return 0;
    if (line.startsWith(folded)) best = 1;
    else if (best > 2 && line.split(' ').some((w) => w.startsWith(first))) best = 2;
  }
  return best;
}

/** Best matches first; equal matches keep the shorter (more exact) name first. */
export function rankBySearchText<T extends { readonly searchText: string; readonly id: string }>(
  rows: readonly T[],
  query: string,
): T[] {
  return rows
    .map((row) => ({ row, rank: matchRank(row.searchText, query) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.row.searchText.length - b.row.searchText.length ||
        a.row.id.localeCompare(b.row.id),
    )
    .map((x) => x.row);
}
