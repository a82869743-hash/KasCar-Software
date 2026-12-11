/**
 * Reads a price list pasted from Excel / Google Sheets (tab separated) or a CSV file.
 *
 * With a heading row the columns can be in any order (Name, Price, Type, Category, GST,
 * HSN for services; Name, Hatch, Sedan, SUV, Luxury, Type, Includes, Minutes for wash
 * packages). Without one, the columns are taken in the order shown by PRICE_LIST_HELP.
 */
export type PriceListTarget = 'catalog' | 'wash';
export type PriceRow = Record<string, string>;

const ALIASES: Record<PriceListTarget, Record<string, string[]>> = {
  catalog: {
    name: ['name', 'service', 'service name', 'item', 'item name', 'description', 'particulars', 'part', 'part name', 'labour'],
    rate: ['price', 'rate', 'amount', 'charges', 'cost', 'mrp', 'default rate', 'labour charges'],
    type: ['type', 'item type', 'part/labour', 'labour/part'],
    category: ['category', 'group', 'section', 'department'],
    gst: ['gst', 'gst %', 'gst%', 'tax', 'tax %', 'tax%', 'gst rate'],
    hsn: ['hsn', 'sac', 'hsn/sac', 'hsn sac', 'hsn code', 'sac code'],
  },
  wash: {
    name: ['name', 'package', 'package name', 'service', 'service name', 'item'],
    hatch: ['hatch', 'hatchback', 'small', 'small car'],
    sedan: ['sedan', 'medium', 'compact suv', 'mid'],
    suv: ['suv', 'muv', 'large', 'big'],
    luxury: ['luxury', 'premium', 'xl', 'luxury car'],
    price: ['price', 'rate', 'amount', 'all cars', 'any car'],
    category: ['type', 'category', 'group'],
    includes: ['includes', 'details', 'description', 'what is included'],
    duration: ['minutes', 'mins', 'time', 'duration', 'time (min)', 'duration (min)'],
  },
};

const ORDER: Record<PriceListTarget, string[]> = {
  catalog: ['name', 'rate', 'type', 'category', 'gst', 'hsn'],
  wash: ['name', 'hatch', 'sedan', 'suv', 'luxury', 'category', 'includes', 'duration'],
};

export const PRICE_LIST_HELP: Record<PriceListTarget, { columns: string; example: string }> = {
  catalog: {
    columns: 'Name, Price, Type (labour / part), Category, GST %, HSN',
    example: 'Name\tPrice\tType\tCategory\tGST %\nEngine oil change labour\t450\tlabour\toil\t18\nBrake pad (front)\t1850\tpart\tmechanical\t28\nWheel alignment\t600\tlabour\ttyre\t18',
  },
  wash: {
    columns: 'Name, Hatch, Sedan, SUV, Luxury, Type, Includes, Minutes',
    example: 'Name\tHatch\tSedan\tSUV\tLuxury\tType\nFoam wash\t399\t499\t599\t799\twash\nInterior detailing\t1499\t1799\t2199\t2999\tinterior\nCeramic coating\t14999\t17999\t21999\t29999\tcoating',
  },
};

/** Split text into cells; handles quoted CSV values and tab-separated pastes. */
function splitRows(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(',')) ? ',' : lines.some((l) => l.includes(';')) ? ';' : '\t';
  return lines.map((line) => {
    if (delim === '\t') return line.split('\t').map((c) => c.trim());
    const cells: string[] = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"' && !cur.trim()) {
        quoted = true;
        cur = '';
      } else if (ch === delim) {
        cells.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%/ ]/g, '').replace(/\s+/g, ' ').trim();

export function parsePriceList(text: string, target: PriceListTarget): { rows: PriceRow[]; columns: string[]; hasHeader: boolean } {
  const cells = splitRows(text);
  if (!cells.length) return { rows: [], columns: [], hasHeader: false };

  const aliases = ALIASES[target];
  const headerMap = cells[0].map((h) => {
    const n = norm(h);
    return Object.keys(aliases).find((k) => aliases[k].includes(n)) || '';
  });
  const hasHeader = headerMap.includes('name') && headerMap.filter(Boolean).length >= 2;
  const columns = hasHeader ? headerMap : ORDER[target].slice(0, Math.max(...cells.map((r) => r.length)));
  const body = hasHeader ? cells.slice(1) : cells;

  const rows = body
    .map((r) => {
      const row: PriceRow = {};
      columns.forEach((key, i) => {
        if (key && r[i] !== undefined && r[i] !== '' && row[key] === undefined) row[key] = r[i];
      });
      return row;
    })
    .filter((r) => Object.keys(r).length > 0);
  return { rows, columns: columns.filter(Boolean), hasHeader };
}
