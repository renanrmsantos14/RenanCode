/** The new task screen shows this many machines before it sends the rest to the full picker. */
const SHOWN_MACHINES = 4;

/** The machines a new task lists in place, always with the selected one. */
export function newTaskMachines<T extends { readonly environmentId: string }>(
  machines: ReadonlyArray<T>,
  selectedId: string | null,
): ReadonlyArray<T> {
  const first = machines.slice(0, SHOWN_MACHINES);
  const selected = machines.find((machine) => machine.environmentId === selectedId);
  return selected === undefined || first.includes(selected)
    ? first
    : [...first.slice(0, -1), selected];
}
