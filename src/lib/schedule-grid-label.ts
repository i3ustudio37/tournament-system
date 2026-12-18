export interface ScheduleGridLabelParts {
  primary: string;
  secondary: string | null;
}

/** Keep the round and match number scannable as two separate grid lines. */
export function splitScheduleGridLabel(label: string): ScheduleGridLabelParts {
  const normalized = label.trim();
  const match = /^(.*(?:輪|賽))\s+(第\s*\d+\s*場)$/u.exec(normalized);

  if (match === null) {
    return { primary: normalized, secondary: null };
  }

  return {
    primary: match[1],
    secondary: match[2],
  };
}
