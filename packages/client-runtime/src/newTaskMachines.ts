/** The new task screen shows this many machines before it sends the rest to the full picker. */
const SHOWN_MACHINES = 4;

/** The machines a new task lists in place, always with the selected one, and how many it left out. */
export function newTaskMachines<T extends { readonly environmentId: string }>(
  machines: ReadonlyArray<T>,
  selectedId: string | null,
): { readonly shown: ReadonlyArray<T>; readonly hidden: number } {
  const first = machines.slice(0, SHOWN_MACHINES);
  const selected = machines.find((machine) => machine.environmentId === selectedId);
  const shown =
    selected === undefined || first.includes(selected) ? first : [...first.slice(0, -1), selected];
  return { shown, hidden: machines.length - shown.length };
}
