/** 定时发表：连续每天一篇 + 时分 + [0, 上限] 随机分钟（对齐原 CDP） */

export type ScheduleSlot = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  jitter: number;
  ymd: string;
  label: string;
};

export function pad2(n: number) {
  return String(n).padStart(2, "0");
}

/** 微信定时常见窗口：今天起连续 7 天（含今天） */
export const SCHEDULE_WINDOW_DAYS = 7;

export function ymdOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayYmd(): string {
  return ymdOf(new Date());
}

export function tomorrowYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return ymdOf(d);
}

export function listWindowYmds(fromYmd = todayYmd(), count = SCHEDULE_WINDOW_DAYS): string[] {
  const start = parseYmd(fromYmd);
  if (!start) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    out.push(ymdOf(d));
  }
  return out;
}

export function clampYmdToWindow(ymd: string): string {
  const win = listWindowYmds();
  if (!win.length) return todayYmd();
  if (win.includes(ymd)) return ymd;
  if (ymd < win[0]) return win[0];
  return win[win.length - 1];
}

/** 窗口末日（今天起第 SCHEDULE_WINDOW_DAYS 天） */
export function scheduleWindowEndYmd(fromYmd = todayYmd()): string {
  const win = listWindowYmds(fromYmd, SCHEDULE_WINDOW_DAYS);
  return win[win.length - 1] || fromYmd;
}

/**
 * 从起始日起（含），到微信可排窗口末一共还能排几天 = 最多几篇文章。
 * 窗口锚点是「执行当天」的 todayYmd()，不是写死某一天。
 * 例：今天 T、窗口 T～T+6；起始 T+1 → 最多 6 篇（排到 T+6）。
 */
export function maxScheduleSlotsFromStart(
  startYmd: string,
  fromYmd = todayYmd()
): number {
  const win = listWindowYmds(fromYmd, SCHEDULE_WINDOW_DAYS);
  if (!win.length) return 0;
  const start = clampYmdToWindow(startYmd);
  const idx = win.indexOf(start);
  if (idx < 0) return 0;
  return win.length - idx;
}

/** 连排 dayOffset 天后是否仍落在可排窗口内 */
export function isScheduleOffsetInWindow(
  startYmd: string,
  dayOffset: number,
  fromYmd = todayYmd()
): boolean {
  const start = parseYmd(clampYmdToWindow(startYmd));
  if (!start) return false;
  const d = new Date(start);
  d.setDate(start.getDate() + dayOffset);
  return listWindowYmds(fromYmd, SCHEDULE_WINDOW_DAYS).includes(ymdOf(d));
}

export function normalizeYmdInput(raw: string): string | null {
  const s = (raw || "").trim().replace(/[./]/g, "-");
  const digits = s.replace(/-/g, "");
  if (/^\d{8}$/.test(digits) && !s.includes("-")) {
    const ymd = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    return parseYmd(ymd) ? ymd : null;
  }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return parseYmd(s) ? s : null;
  const ymd = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
  return parseYmd(ymd) ? ymd : null;
}

export function formatHHmm(h: number, m: number): string {
  return `${pad2(h)}:${pad2(m)}`;
}

export function normalizeHHmmInput(raw: string): string | null {
  const s = (raw || "").trim().replace(/：/g, ":");
  if (/^\d{3,4}$/.test(s)) {
    const t = s.padStart(4, "0");
    const hhmm = `${t.slice(0, 2)}:${t.slice(2)}`;
    const hm = parseHHmm(hhmm);
    return hm ? formatHHmm(hm.h, hm.m) : null;
  }
  const hm = parseHHmm(s);
  return hm ? formatHHmm(hm.h, hm.m) : null;
}

export function clampJitterMax(n: number): number {
  if (!Number.isFinite(n)) return 15;
  return Math.max(0, Math.min(59, Math.floor(n)));
}

export function parseYmd(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s || "").trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (ymdOf(d) !== `${m[1]}-${m[2]}-${m[3]}`) return null;
  return d;
}

export function parseHHmm(s: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, m: min };
}

/** 兼容旧的 datetime-local：2026-11-14T08:00 */
export function splitLegacyScheduleAt(s: string): { date: string; time: string } | null {
  const m = /(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/.exec(s || "");
  if (!m) return null;
  const time = `${m[2].padStart(5, "0")}`;
  if (!parseYmd(m[1]) || !parseHHmm(time)) return null;
  return { date: m[1], time };
}

function randomIntInclusive(min: number, max: number) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function buildScheduleSlot(
  startYmd: string,
  timeHHmm: string,
  dayOffset: number,
  jitterMax: number
): ScheduleSlot {
  const start = parseYmd(startYmd);
  const hm = parseHHmm(timeHHmm);
  if (!start || !hm) throw new Error("请填写起始日期和时分");
  const max = clampJitterMax(jitterMax);
  const jitter = randomIntInclusive(0, max);
  const d = new Date(start);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hm.h, hm.m + jitter, 0, 0);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    jitter,
    ymd: ymdOf(d),
    label: `${ymdOf(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
  };
}

export function parseScheduleLabel(label: string): ScheduleSlot | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec((label || "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  return {
    year,
    month,
    day,
    hour,
    minute,
    jitter: 0,
    ymd: `${m[1]}-${m[2]}-${m[3]}`,
    label: `${m[1]}-${m[2]}-${m[3]} ${pad2(hour)}:${pad2(minute)}`,
  };
}
