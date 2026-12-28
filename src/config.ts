/** Mức blind được phép khi tạo bàn. Thêm mức mới ở đây và trong public/index.html. */
export const BLINDS = [
  [1, 2],
  [2, 4],
  [5, 10],
] as const;
export const MAX_STACK = 1_000_000;
/** Số chip ban đầu tối thiểu, tính theo big blind. */
export const MIN_STACK_BB = 10;

export interface TableConfig {
  smallBlind: number;
  bigBlind: number;
  startingStack: number;
}

/** Kiểm tra cấu hình từ client; trả về null nếu không hợp lệ. */
export function parseConfig(input: unknown): TableConfig | null {
  if (typeof input !== "object" || input === null) return null;
  const { smallBlind, startingStack } = input as Record<string, unknown>;
  const blinds = BLINDS.find(([sb]) => sb === smallBlind);
  if (!blinds) return null;
  const [sb, bigBlind] = blinds;
  if (
    typeof startingStack !== "number" ||
    !Number.isSafeInteger(startingStack) ||
    startingStack < bigBlind * MIN_STACK_BB ||
    startingStack > MAX_STACK
  )
    return null;
  return { smallBlind: sb, bigBlind, startingStack };
}

export const isToken = (x: unknown): x is string =>
  typeof x === "string" && /^[\w-]{20,64}$/.test(x);
