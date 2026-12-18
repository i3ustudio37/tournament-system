/**
 * Whether the teams page offers 「下一步：賽制」 at its foot (#199).
 *
 * The next step is only a way forward while the event is still being set up.
 * A published event is past it. A finished event is always published (its
 * lifecycle only reaches 「已完成」 from 已發布), so `published` covers both.
 */
export function teamsNextStepVisible({ published }: { published: boolean }): boolean {
  return !published;
}
