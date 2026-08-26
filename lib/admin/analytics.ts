export const ANALYTICS_RANGES = [1, 7, 30, 90] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export function parseAnalyticsRange(value: unknown): AnalyticsRange { const number = Number(value); return ANALYTICS_RANGES.includes(number as AnalyticsRange) ? number as AnalyticsRange : 30; }
export function analyticsStart(range: AnalyticsRange, now = new Date()): Date { const start = new Date(now); start.setUTCDate(start.getUTCDate() - range + 1); start.setUTCHours(0, 0, 0, 0); return start; }
export function averageOrderValue(grossCents: number, orderCount: number): number { return orderCount > 0 ? Math.round(grossCents / orderCount) : 0; }
