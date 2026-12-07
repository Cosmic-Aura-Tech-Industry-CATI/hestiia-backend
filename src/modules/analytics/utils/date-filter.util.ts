import { AppError } from '../../../shared/utils/appError.js';
import { DateFilterQuery, DatePreset, GroupByInterval, ResolvedDateRange } from '../types/analytics.types.js';

export const ANALYTICS_TIMEZONE = 'Asia/Kolkata';
const TIMEZONE_OFFSET_HOURS = 5.5; // Asia/Kolkata (UTC+5:30)
export const IST_OFFSET_MS = TIMEZONE_OFFSET_HOURS * 3600000;

export function getLocalTimezoneDate(date: Date = new Date()): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

/**
 * Extract year, 0-based month, day, and weekday in Asia/Kolkata regardless of host OS timezone
 */
export function getIstDateParts(date: Date = new Date()) {
  const istWall = getLocalTimezoneDate(date);
  return {
    year: istWall.getUTCFullYear(),
    month: istWall.getUTCMonth(),
    day: istWall.getUTCDate(),
    dayOfWeek: istWall.getUTCDay(),
    hour: istWall.getUTCHours(),
  };
}

/**
 * Build real UTC Date objects corresponding to 00:00:00.000 and 23:59:59.999 in Asia/Kolkata
 */
export function getIstDayBounds(year: number, month: number, day: number): { start: Date; end: Date } {
  const start = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS);
  const end = new Date(Date.UTC(year, month, day, 23, 59, 59, 999) - IST_OFFSET_MS);
  return { start, end };
}

function parseCustomDateBound(input: string, bound: 'start' | 'end'): Date {
  const trimmed = String(input || '').trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = parseInt(dateOnly[1], 10);
    const month = parseInt(dateOnly[2], 10) - 1;
    const day = parseInt(dateOnly[3], 10);
    const bounds = getIstDayBounds(year, month, day);
    return bound === 'start' ? bounds.start : bounds.end;
  }

  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    return parsed;
  }
  const parts = getIstDateParts(parsed);
  const bounds = getIstDayBounds(parts.year, parts.month, parts.day);
  return bound === 'start' ? bounds.start : bounds.end;
}

export function parseDateFilter(query: DateFilterQuery): ResolvedDateRange {
  const preset: DatePreset = query.preset || (query.startDate && query.endDate ? 'custom' : 'last30days');
  const groupBy: GroupByInterval = query.groupBy || 'day';

  const now = new Date();
  const istNow = getIstDateParts(now);
  let start: Date;
  let end: Date = new Date(now.getTime());

  if (preset === 'custom') {
    if (!query.startDate || !query.endDate) {
      throw new AppError('Both startDate and endDate are required for custom date range.', 400);
    }
    start = parseCustomDateBound(query.startDate, 'start');
    end = parseCustomDateBound(query.endDate, 'end');

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new AppError('Invalid date format provided. Please use ISO 8601 or YYYY-MM-DD.', 400);
    }
    if (start > end) {
      throw new AppError('startDate cannot be later than endDate.', 400);
    }
  } else if (preset === 'today') {
    const todayBounds = getIstDayBounds(istNow.year, istNow.month, istNow.day);
    start = todayBounds.start;
    end = todayBounds.end;
  } else if (preset === 'yesterday') {
    const yestBounds = getIstDayBounds(istNow.year, istNow.month, istNow.day - 1);
    start = yestBounds.start;
    end = yestBounds.end;
  } else if (preset === 'last7days') {
    start = getIstDayBounds(istNow.year, istNow.month, istNow.day - 7).start;
  } else if (preset === 'last30days') {
    start = getIstDayBounds(istNow.year, istNow.month, istNow.day - 30).start;
  } else if (preset === 'thisweek') {
    const diff = istNow.dayOfWeek === 0 ? -6 : 1 - istNow.dayOfWeek; // Monday as start of week
    start = getIstDayBounds(istNow.year, istNow.month, istNow.day + diff).start;
  } else if (preset === 'thismonth') {
    start = getIstDayBounds(istNow.year, istNow.month, 1).start;
  } else if (preset === 'previousmonth') {
    start = getIstDayBounds(istNow.year, istNow.month - 1, 1).start;
    end = getIstDayBounds(istNow.year, istNow.month, 0).end;
  } else {
    start = getIstDayBounds(istNow.year, istNow.month, istNow.day - 30).start;
  }

  // Calculate previous period of exact same duration for comparison
  const durationMs = end.getTime() - start.getTime();
  const previousEnd = new Date(start.getTime() - 1);
  const previousStart = new Date(previousEnd.getTime() - durationMs);

  return {
    startDate: start,
    endDate: end,
    startDateIso: start.toISOString(),
    endDateIso: end.toISOString(),
    preset,
    groupBy,
    previousStartDate: previousStart,
    previousEndDate: previousEnd,
    previousStartDateIso: previousStart.toISOString(),
    previousEndDateIso: previousEnd.toISOString(),
  };
}

export function formatDateBucket(dateStr: string, groupBy: GroupByInterval = 'day'): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;

  const ist = getIstDateParts(d);
  const yyyy = ist.year;
  const mm = String(ist.month + 1).padStart(2, '0');
  const dd = String(ist.day).padStart(2, '0');

  if (groupBy === 'month') {
    return `${yyyy}-${mm}`;
  }
  if (groupBy === 'week') {
    // ISO week format anchored in IST
    const temp = new Date(Date.UTC(ist.year, ist.month, ist.day));
    temp.setUTCDate(temp.getUTCDate() + 4 - (temp.getUTCDay() || 7));
    const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((temp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    return `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}
