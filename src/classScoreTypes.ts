export type ClassScoreAutoSchedule = {
  enabled: boolean;
  paused: boolean;
  time: string;
  weekdaysOnly: boolean;
  pauseStart?: string;
  pauseEnd?: string;
  excludedDates: string[];
};

/** Stored separately from student points. Scores are readable numbers; the multiplier uses tenths. */
export type ClassScoreState = {
  classId: string;
  total: number;
  multiplierTenths: number;
  autoSchedule?: ClassScoreAutoSchedule;
};

export type RoutineItem = {
  id: string;
  title: string;
  defaultDelta: number;
  defaultSelected: boolean;
  enabled: boolean;
  order: number;
  scope: 'daily' | 'today';
  effectiveDate?: string;
  autoCommit?: boolean;
};

export type ClassScoreDay = {
  classId: string;
  date: string;
  items: Array<{
    itemId: string;
    title: string;
    committed: boolean;
    committedDelta: number;
    adjustmentDelta: number;
  }>;
};

/** Teacher-only data, never included in a projection response. */
export type ClassScoreAttendance = {
  classId: string;
  date: string;
  absentStudentIds: string[];
};

export type ClassScoreBatch = {
  classId: string;
  date: string;
  kind: 'routine_commit' | 'routine_adjust';
  routineItems: Array<{ itemId: string; title: string; delta: number }>;
  classDelta: number;
  multiplierTenths: number;
  excludedStudentIds: string[];
  appliedCount: number;
  excludedSeats: string[];
  studentChanges: Array<{ studentId: string; actualDelta: number; performanceDelta: number; historyId: string }>;
  reverted: boolean;
};
