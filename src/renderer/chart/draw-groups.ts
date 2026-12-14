// The drawing rail's groups, as on TradingView: one button a group showing the tool last used there, the rest in a flyout.
import { TOOLS, toolDef, type ToolDef, type ToolId } from './drawings';

export type ToolGroup = ToolDef['group'];
export const DRAW_GROUPS: readonly { id: ToolGroup; label: string }[] = [
  { id: 'lines', label: 'Lines' }, { id: 'fib', label: 'Fibonacci' }, { id: 'shapes', label: 'Zones' }, { id: 'measure', label: 'Measure and positions' },
];
/** The tool last used in each group; a group not in it shows its first tool. */
export type GroupMemory = Partial<Record<ToolGroup, ToolId>>;

export const groupTools = (g: ToolGroup): ToolDef[] => TOOLS.filter(t => t.group === g);

/** The tool a group's button shows: the active one when it is in the group, else the one last used there, else the first. */
export function shownTool(g: ToolGroup, memory: GroupMemory, active: ToolId | null): ToolId {
  if (active !== null && toolDef(active).group === g) return active;
  return memory[g] ?? groupTools(g)[0].id;
}

/** `memory` with `active` as its group's last-used tool; the same object when that is already so, or no tool is active. */
export function rememberTool(memory: GroupMemory, active: ToolId | null): GroupMemory {
  if (active === null) return memory;
  const g = toolDef(active).group;
  return memory[g] === active ? memory : { ...memory, [g]: active };
}

/** A stored memory, keeping only the entries naming a tool of that group. */
export function parseGroupMemory(raw: unknown): GroupMemory {
  if (raw === null || typeof raw !== 'object') return {};
  const out: GroupMemory = {};
  for (const { id } of DRAW_GROUPS) {
    const v = (raw as Record<string, unknown>)[id];
    const t = TOOLS.find(d => d.id === v);
    if (t !== undefined && t.group === id) out[id] = t.id;
  }
  return out;
}
