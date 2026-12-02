const UNITS: Record<string, string[]> = {
  ea: ['ea', 'each', 'pc', 'pcs', 'piece', 'pieces', 'unit', 'units', 'ct', 'count'],
  cs: ['cs', 'case', 'cases', 'cse'],
  bx: ['bx', 'box', 'boxes'],
  pk: ['pk', 'pack', 'packs', 'pkg', 'package'],
  bg: ['bg', 'bag', 'bags'],
  rl: ['rl', 'roll', 'rolls'],
  dz: ['dz', 'doz', 'dozen'],
  lb: ['lb', 'lbs', 'pound', 'pounds', '#'],
  kg: ['kg', 'kgs', 'kilo', 'kilos'],
  oz: ['oz', 'ounce', 'ounces'],
  gal: ['gal', 'gals', 'gallon', 'gallons'],
};

const LOOKUP = new Map(Object.entries(UNITS).flatMap(([code, names]) => names.map((n) => [n, code] as const)));

export const UNIT_CODES = Object.keys(UNITS);

/** Maps a unit as written ("Cases", "EACH") to our code ("cs", "ea"), or null if unknown. */
export function normaliseUnit(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return LOOKUP.get(raw.trim().toLowerCase().replace(/\.$/, '')) ?? null;
}
