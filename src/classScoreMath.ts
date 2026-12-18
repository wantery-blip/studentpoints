export const MULTIPLIER_HINT = '目前個人分數最多支援 1 位小數，僅開放除得盡的倍率（0.1 的倍數，如 0、0.1、0.2、0.5、1、1.5、2）';

/** Returns the multiplier in tenths, or null if it cannot be represented exactly. */
export function parseMultiplier(input: string): number | null {
  const value = input.trim();
  if (/^\d+(\.\d)?$/.test(value)) {
    const [whole, fraction = '0'] = value.split('.');
    const tenths = Number(whole) * 10 + Number(fraction);
    return Number.isSafeInteger(tenths) ? tenths : null;
  }
  const fraction = /^(\d+)\/(\d+)$/.exec(value);
  if (!fraction) return null;
  const numerator = Number(fraction[1]);
  const denominator = Number(fraction[2]);
  const scaled = numerator * 10;
  if (!Number.isSafeInteger(scaled) || !Number.isSafeInteger(denominator) || denominator <= 0 || scaled % denominator !== 0) return null;
  return scaled / denominator;
}

export const toTenths = (value: number) => Math.round(value * 10);
export const fromTenths = (value: number) => value / 10;
export const addScore = (base: number, delta: number) => fromTenths(toTenths(base) + toTenths(delta));
export function studentDeltaTenths(classDelta: number, multiplierTenths: number): number {
  if (!Number.isSafeInteger(classDelta) || !Number.isSafeInteger(multiplierTenths) || multiplierTenths < 0) {
    throw new Error('全班差額或倍率不正確');
  }
  const result = classDelta * multiplierTenths;
  if (!Number.isSafeInteger(result)) throw new Error('連動分數超出安全範圍');
  return result;
}
export const formatClassScore = (value: number) => {
  const tenths = toTenths(value);
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
};
export const taiwanDateKey = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(date);

export function parseAbsentSeats(input: string, students: Array<{ id: string; studentNumber?: string | number }>, normalize: (value: unknown) => string) {
  const bySeat = new Map<string, typeof students>();
  for (const student of students) {
    const seat = normalize(student.studentNumber);
    if (seat) bySeat.set(seat, [...(bySeat.get(seat) || []), student]);
  }
  const seats = [...new Set(input.split(/[,，、\s]+/).filter(Boolean).map(normalize).filter(Boolean))];
  const invalid = seats.filter(seat => (bySeat.get(seat)?.length || 0) !== 1);
  return { seats, invalid, ids: seats.filter(seat => !invalid.includes(seat)).map(seat => bySeat.get(seat)![0].id) };
}
