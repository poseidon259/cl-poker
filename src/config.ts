export const MIN_BIG_BLIND = 2;
export const MAX_BIG_BLIND = 10_000;
export const MAX_STACK = 1_000_000;
/** Số chip ban đầu tối thiểu, tính theo big blind. */
export const MIN_STACK_BB = 10;

export interface TableConfig {
  smallBlind: number;
  bigBlind: number;
  startingStack: number;
}

const isIntIn = (x: unknown, min: number, max: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= min && x <= max;

/** Kiểm tra cấu hình từ client; trả về null nếu không hợp lệ. Small blind bằng nửa big blind, làm tròn xuống. */
export function parseConfig(input: unknown): TableConfig | null {
  if (typeof input !== "object" || input === null) return null;
  const { bigBlind, startingStack } = input as Record<string, unknown>;
  if (!isIntIn(bigBlind, MIN_BIG_BLIND, MAX_BIG_BLIND)) return null;
  if (!isIntIn(startingStack, bigBlind * MIN_STACK_BB, MAX_STACK)) return null;
  return { smallBlind: Math.floor(bigBlind / 2), bigBlind, startingStack };
}

export const isToken = (x: unknown): x is string =>
  typeof x === "string" && /^[\w-]{20,64}$/.test(x);
