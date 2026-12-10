const MONTHS_SHORT: Record<string, string> = {
  "01": "January", "02": "February", "03": "March", "04": "April",
  "05": "May", "06": "June", "07": "July", "08": "August",
  "09": "September", "10": "October", "11": "November", "12": "December",
};

const MONTHS_FULL: Record<string, string> = {
  january: "January", february: "February", march: "March", april: "April",
  may: "May", june: "June", july: "July", august: "August",
  september: "September", october: "October", november: "November", december: "December",
  jan: "January", feb: "February", mar: "March", apr: "April",
  jun: "June", jul: "July", aug: "August", sep: "September", sept: "September",
  oct: "October", nov: "November", dec: "December",
};

const MONTH_INDEX: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4,
  may: 5, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4,
  jun: 6, jul: 7, aug: 8, sep: 9, sept: 9,
  oct: 10, nov: 11, dec: 12,
};

export function monthIndex(name: string): number | null {
  const lower = name.toLowerCase().replace(/^(\w{3,})\.$/, "$1");
  return MONTH_INDEX[lower] ?? null;
}

/** Rejects impossible dates (2024-02-31, month 13, day 0) without importing date libraries. */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

interface DateFormat {
  pattern: RegExp;
  format(match: RegExpExecArray): string | null;
}

function normalizeMonth(m: string): string | null {
  const lower = m.toLowerCase().replace(/^(\w{3,})\..*$/i, "$1");
  return MONTHS_FULL[lower] || null;
}

function ordinalDay(d: string): number {
  return parseInt(d.replace(/^(\d+)\w*$/, "$1"), 10);
}

const FORMATS: DateFormat[] = [
  {
    pattern: /^(\d{4})-(\d{2})-(\d{2})$/,
    format: ([, y, m, d]) => {
      if (!isValidCalendarDate(+y, +m, +d)) return null;
      const month = MONTHS_SHORT[m];
      return month ? `${parseInt(d, 10)} ${month} ${y}` : null;
    },
  },
  {
    pattern: /^(\d{4})-(\d{1,2})-(\d{1,2})$/,
    format: ([, y, m, d]) => {
      if (!isValidCalendarDate(+y, +m, +d)) return null;
      const paddedM = String(parseInt(m, 10)).padStart(2, "0");
      const month = MONTHS_SHORT[paddedM];
      return month ? `${parseInt(d, 10)} ${month} ${y}` : null;
    },
  },
  {
    pattern: /^(\d{4})-(\d{1})$/,
    format: ([, y, m]) => {
      const paddedM = String(parseInt(m, 10)).padStart(2, "0");
      const month = MONTHS_SHORT[paddedM];
      return month ? `${month} ${y}` : null;
    },
  },
  {
    pattern: /^(\d{4})-(\d{2})-(\d{2})T/,
    format: ([, y, m, d]) => {
      if (!isValidCalendarDate(+y, +m, +d)) return null;
      const month = MONTHS_SHORT[m];
      return month ? `${parseInt(d, 10)} ${month} ${y}` : null;
    },
  },
  {
    pattern: /^(\d{4})-(\d{2})$/,
    format: ([, y, m]) => {
      const month = MONTHS_SHORT[m];
      return month ? `${month} ${y}` : null;
    },
  },
  {
    pattern: /^(\w+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/,
    format: ([, m, d, y]) => {
      const month = normalizeMonth(m);
      const mIdx = monthIndex(m);
      if (!month || mIdx === null || !isValidCalendarDate(+y, mIdx, ordinalDay(d))) return null;
      return `${ordinalDay(d)} ${month} ${y}`;
    },
  },
  {
    pattern: /^(\d{1,2})(?:st|nd|rd|th)?\s+(\w+\.?)\s+(\d{4})$/,
    format: ([, d, m, y]) => {
      const month = normalizeMonth(m);
      const mIdx = monthIndex(m);
      if (!month || mIdx === null || !isValidCalendarDate(+y, mIdx, ordinalDay(d))) return null;
      return `${ordinalDay(d)} ${month} ${y}`;
    },
  },
  {
    pattern: /^(\w+\.?)\s+(\d{4})$/,
    format: ([, m, y]) => {
      const month = normalizeMonth(m);
      return month ? `${month} ${y}` : null;
    },
  },
];

export function normalizeDate(dateStr: string): string {
  const trimmed = dateStr.trim();
  if (!trimmed) return dateStr;
  if (/^\d{4}$/.test(trimmed)) return trimmed;

  for (const fmt of FORMATS) {
    const match = fmt.pattern.exec(trimmed);
    if (match) {
      const result = fmt.format(match);
      if (result !== null) return result;
    }
  }

  return dateStr;
}
