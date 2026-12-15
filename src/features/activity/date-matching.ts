const BUSINESS_TIME_ZONE = "Asia/Calcutta";

function validDateParts(year: number, month: number, day: number): string | null {
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function dayInBusinessTimeZone(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) < 100_000_000) return null;
    const milliseconds = Math.abs(value) < 100_000_000_000 ? value * 1000 : value;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? null : formatDay(date);
  }
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  if (/^\d{10}(?:\d{3})?$/.test(raw)) {
    return dayInBusinessTimeZone(Number(raw));
  }

  const isoDate = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[Tt\s])/);
  if (isoDate) {
    const [, year, month, day] = isoDate;
    const dateOnly = raw.length === 10;
    const validated = validDateParts(Number(year), Number(month), Number(day));
    if (!validated) return null;
    if (dateOnly) return validated;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : formatDay(parsed);
  }

  const localized = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (localized) {
    const first = Number(localized[1]);
    const second = Number(localized[2]);
    const year = Number(localized[3]);
    const isSlash = raw.includes("/");
    const month = isSlash
      ? first <= 12 ? first : second
      : second > 12 ? first : second;
    const day = month === first ? second : first;
    return validDateParts(year, month, day);
  }

  if (/^\d+$/.test(raw)) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : formatDay(parsed);
}

export function valueMatchesDay(value: unknown, day: string): boolean {
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      return valueMatchesDay(JSON.parse(value), day);
    } catch {
      return dayInBusinessTimeZone(value) === day;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const range = value as Record<string, unknown>;
    const start = dayInBusinessTimeZone(range.start ?? range.date ?? range.value);
    const end = dayInBusinessTimeZone(range.end ?? range.date ?? range.value);
    if (start && end) return start <= day && day <= end;
    return start === day || end === day;
  }
  return dayInBusinessTimeZone(value) === day;
}

export function isDateLikeValue(value: unknown): boolean {
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      return isDateLikeValue(JSON.parse(value));
    } catch {
      return false;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const range = value as Record<string, unknown>;
    return dayInBusinessTimeZone(range.start ?? range.date ?? range.value) !== null ||
      dayInBusinessTimeZone(range.end) !== null;
  }
  if (typeof value === "number") {
    return dayInBusinessTimeZone(value) !== null;
  }
  return typeof value === "string" && !/^\d+$/.test(value.trim()) &&
    dayInBusinessTimeZone(value) !== null;
}
