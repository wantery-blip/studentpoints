export type ActivityMember = { groupId: string; weight: number; name: string; seat: string };
export type ActivityConfig = {
  groups: Record<string, string>;
  members: Record<string, ActivityMember>;
  threshold: number;
  ranking: 'total' | 'average';
  rewards: [number, number, number];
  studentDetails?: 'hidden' | 'points' | 'weights';
};
export type ActivityRound = {
  number: number;
  config: ActivityConfig;
  totals: Record<string, number>;
  total: number;
  originalPoints?: Record<string, number>;
  batchCount: number;
  started?: boolean;
  status: 'open' | 'ready' | 'settled' | 'reversed';
};
export const READING_ACTIVITY = 'reading';
export const newActivityConfig = (): ActivityConfig => ({
  groups: {}, members: {}, threshold: 100, ranking: 'total', rewards: [10, 5, 3], studentDetails: 'points'
});

export type ActivityInput = { seat: string; base: number };
export function parseActivityInput(input: string, field: '基礎分數' | '權重' = '基礎分數'): ActivityInput[] {
  const lines = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const rows: ActivityInput[] = [];
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const cells = line.split(/[,，\t]/).map(cell => cell.trim().replace(/^"([^"]*)"$/, '$1'));
    if (index === 0 && cells.length === 2 && cells[0] === '座號' && cells[1] === field) continue;
    const [seat, score] = cells;
    const base = Number(score);
    if (field === '權重' && (cells.length !== 2 || !seat || !/^[1-5]$/.test(score ?? ''))) {
      throw new Error(`第 ${index + 1} 列需填座號和 1～5 的整數權重。`);
    }
    if (cells.length !== 2 || !seat || !/^\d+(\.\d)?$/.test(score ?? '') || base <= 0 || base > 10000) {
      throw new Error(`第 ${index + 1} 列需填座號和 0.1～10000 的基礎分數，最多一位小數。`);
    }
    if (seen.has(seat)) throw new Error(`座號 ${seat} 重複。`);
    seen.add(seat);
    rows.push({ seat, base });
  }
  if (!rows.length || rows.length > 150) throw new Error('每批請輸入 1～150 筆分數。');
  return rows;
}

export function previewActivityWeights(input: string, config: ActivityConfig,
  students: { id: string; name: string; studentNumber?: string | number }[]) {
  return parseActivityInput(input, '權重').map(({ seat, base }) => {
    const matches = students.filter(student => String(student.studentNumber ?? '') === seat);
    if (matches.length !== 1) throw new Error(`座號 ${seat} 不存在或班級座號重複。`);
    const { id, name } = matches[0];
    return { id, name, seat, previous: config.members[id]?.weight ?? 1, weight: base };
  });
}

export function previewActivityInput(inputs: ActivityInput[], config: ActivityConfig,
  students: { id: string; studentNumber?: string | number }[]) {
  return inputs.map(({ seat, base }) => {
    const matches = students.filter(student => String(student.studentNumber ?? '') === seat);
    if (matches.length !== 1) throw new Error(`座號 ${seat} 不存在或班級座號重複。`);
    const studentId = matches[0].id;
    const member = config.members[studentId];
    if (!member || !Object.prototype.hasOwnProperty.call(config.groups, member.groupId)) throw new Error(`座號 ${seat} 尚未分組。`);
    return { seat, base, studentId, groupId: member.groupId, weight: member.weight, amount: Math.round(base * 10) * member.weight / 10 };
  });
}
export const newActivityRound = (number: number, config: ActivityConfig): ActivityRound => ({
  number, config, totals: {}, originalPoints: {}, total: 0, batchCount: 0, status: 'open'
});

export function rankActivityGroups(round: ActivityRound) {
  const counts = new Map<string, number>();
  for (const member of Object.values(round.config.members)) {
    if (member.groupId) counts.set(member.groupId, (counts.get(member.groupId) ?? 0) + 1);
  }
  const groups = Object.entries(round.config.groups).flatMap(([id, name]) => {
    const count = counts.get(id) ?? 0;
    return count ? [{ id, name, count, total: round.totals[id] ?? 0 }] : [];
  });
  const average = round.config.ranking === 'average';
  const compare = (a: typeof groups[number], b: typeof groups[number]) =>
    average ? b.total * a.count - a.total * b.count : b.total - a.total;
  groups.sort(compare);
  let rank = 0;
  return groups.map((group, index) => {
    if (!index || compare(groups[index - 1], group)) rank = index + 1;
    return { ...group, rank, reward: round.config.rewards[Math.min(rank - 1, 2)] };
  });
}

export function matchesActivitySettlementPreview(
  round: ActivityRound,
  groups: ReturnType<typeof rankActivityGroups>,
  expected: ActivityRound
) {
  const members = Object.entries(round.config.members);
  if (members.length !== Object.keys(expected.config.members).length ||
    !members.every(([id, member]) => {
      const preview = expected.config.members[id];
      return preview?.groupId === member.groupId && preview.seat === member.seat &&
        preview.name === member.name && preview.weight === member.weight;
    })) return false;

  const expectedGroups = new Map(rankActivityGroups(expected).map(group => [group.id, group]));
  return groups.length === expectedGroups.size && groups.every(group => {
    const preview = expectedGroups.get(group.id);
    return preview?.name === group.name && preview.count === group.count && preview.total === group.total &&
      preview.rank === group.rank && preview.reward === group.reward;
  });
}

export function rankReadingLeaders<T extends { id: string; name: string; studentNumber?: string | number }>(
  students: T[],
  scores: Record<string, number> | null | undefined,
  limit = 9
): Array<T & { score: number; rank: number }> {
  const ranked = students
    .map(student => {
      const raw = scores?.[student.id] ?? 0;
      const score = Number.isFinite(raw) ? Math.round(raw * 10) / 10 : 0;
      return { ...student, score };
    })
    .filter(student => student.score > 0)
    .sort((a, b) =>
      b.score - a.score ||
      String(a.studentNumber ?? '').localeCompare(String(b.studentNumber ?? ''), undefined, { numeric: true }) ||
      a.name.localeCompare(b.name, 'zh-TW')
    );

  let rank = 0;
  return ranked.slice(0, limit).map((student, index) => {
    if (!index || student.score !== ranked[index - 1].score) rank = index + 1;
    return { ...student, rank };
  });
}
