// Pick one English common name out of GBIF's inline vernacularNames[].
//
// A well-covered taxon carries dozens of English entries from many sources
// ("Douglas-fir", "Douglas Fir", "Oregon Pine", "Red Fir" …). GBIF duplicates a
// name once per contributing source, so the most-repeated spelling is a decent
// consensus signal — that is the rule here, with deterministic tie-breaks so a
// rebuild never silently changes a printed poster.

// Junk that means the entry is a citation or a code, not a usable common name.
const BAD_CHARS = '0123456789()[]{}<>|/' + String.fromCharCode(92);
const hasJunk = (s) => [...s].some((c) => BAD_CHARS.includes(c));

// A fixed locale, so the alphabetical tie-break does not depend on the machine.
const collator = new Intl.Collator('en');

/**
 * @param {{vernacularName?: string, language?: string}[]} names
 * @returns {string|undefined}
 */
export function pickEnglish(names) {
  if (!Array.isArray(names)) return undefined;

  const tally = new Map(); // exact spelling -> occurrences
  for (const entry of names) {
    if (!entry || entry.language !== 'eng') continue;
    const raw = String(entry.vernacularName ?? '').replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 60 || hasJunk(raw)) continue;
    tally.set(raw, (tally.get(raw) ?? 0) + 1);
  }
  if (!tally.size) return undefined;

  // Some sources SHOUT ("BAIJI", "FRANCISCANA"); those are the same name, not a
  // different one, so they lose the tie-break and get cased on the way out.
  const wellCased = (s) => /^[A-Z]/.test(s) && /[a-z]/.test(s);
  const best = [...tally.entries()].sort((a, b) =>
    (b[1] - a[1]) ||                                       // most repeated
    (Number(wellCased(b[0])) - Number(wellCased(a[0]))) ||  // then properly cased
    (a[0].length - b[0].length) ||                          // then shortest
    collator.compare(a[0], b[0]))[0][0];                        // then alphabetical

  // Only impose casing when the source's own casing is unusable — otherwise
  // trust it, so botanical forms like "Douglas-fir" survive intact.
  return wellCased(best) ? best : capitalizeWords(best.toLowerCase());
}

// Connecting words stay lowercase inside a title ("Beeches, Oaks, and Allies").
const MINOR = new Set(['a', 'an', 'and', 'the', 'of', 'or', 'in', 'to', 'with', 'de']);

function capitalizeWords(s) {
  // Leading letter of each space-separated word only; hyphen tails stay lower
  // ("gray whale" -> "Gray Whale", "douglas-fir" -> "Douglas-fir").
  return s.split(' ')
    .map((w, i) => (!w || (i > 0 && MINOR.has(w.replace(/[^a-z]/g, '')))
      ? w
      : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}
