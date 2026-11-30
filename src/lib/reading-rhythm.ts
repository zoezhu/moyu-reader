export const DEFAULT_BODY_LENGTH = 120;
export const DEFAULT_WORK_INTERVAL = 16;

export const BODY_LENGTH_RANGE = { min: 40, max: 300, step: 1 } as const;
export const WORK_INTERVAL_RANGE = { min: 16, max: 80, step: 1 } as const;

function normalize(value: unknown, fallback: number, range: { min: number; max: number }): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(range.min, Math.min(range.max, Math.round(value)))
    : fallback;
}

export const normalizeBodyLength = (value: unknown) => normalize(value, DEFAULT_BODY_LENGTH, BODY_LENGTH_RANGE);
export const normalizeWorkInterval = (value: unknown) => normalize(value, DEFAULT_WORK_INTERVAL, WORK_INTERVAL_RANGE);
