import { reviewerAtWork, type AgentRole } from './lifecycle/agent-roles';
import { gatePlanned } from './lifecycle/gates';
import { TERMINAL_STAGES, type Stage } from './lifecycle/stages';
import type { Task } from './lifecycle/task';

/** The agent whose work each stage waits on, `null` when it waits on people for this task. */
const AGENT_AT: Readonly<Partial<Record<Stage, (task: Task) => AgentRole | null>>> = {
  request: () => 'interviewer',
  speccing: () => 'spec',
  // The approval chooser decides who must approve each spec version before anyone can. A
  // proposed split is not approved as a spec, so nobody plans it: people decide on the split.
  spec_review: (task) => (gatePlanned(task, 'spec_review') ? null : 'chooser'),
  building: ({ assignee }) => (assignee?.kind === 'agent' ? assignee.role : null),
  reviewing: (task) => reviewerAtWork(task.reviews),
  choosing: () => 'chooser'
};

/** The agent roles whose work a task is waiting on right now. Held tasks wait on people, not agents. */
export const nextAgentRoles = (task: Task): AgentRole[] => {
  if (TERMINAL_STAGES.has(task.stage) || task.blocked || task.paused) return [];
  const role = AGENT_AT[task.stage]?.(task);
  return role ? [role] : [];
};
