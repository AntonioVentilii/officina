import { z } from 'zod';
import { TaskCommandError } from '../task-errors';
import { claimBuildTool, handBackBuildTool, handInBuildTool } from './build-tools';
import {
  answerQuestionTool,
  checkItemTool,
  commentTool,
  handQuestionTool,
  reviewTool
} from './decision-tools';
import { listTasksTool, showTaskTool, whatsWaitingOnMeTool } from './reading-tools';
import { listProjectsTool, openRequestTool } from './request-tools';
import { forceModelTool, pauseTaskTool, resumeTaskTool } from './steering-tools';
import { ToolError, type Outcome, type ToolContext } from './tool';

/**
 * The connector's tools. Each one is a thin call into what the board's API already does
 * (`createRequestAs`, `actOnTaskAs`, `boardView`, `taskView`), as the member the token belongs to,
 * with the same permissions, and records the app (`via`) on everything it does. Descriptions are written for Claude talking to someone who is not a
 * developer: what to ask them first, and what a good request looks like. This is their order in
 * `tools/list`.
 */
const TOOLS = [
  listProjectsTool,
  openRequestTool,
  whatsWaitingOnMeTool,
  listTasksTool,
  showTaskTool,
  answerQuestionTool,
  commentTool,
  claimBuildTool,
  handInBuildTool,
  handBackBuildTool,
  checkItemTool,
  reviewTool,
  pauseTaskTool,
  resumeTaskTool,
  forceModelTool,
  handQuestionTool
] as const;

/** The tool definitions as MCP `tools/list` returns them. */
export const toolDefinitions = () =>
  TOOLS.map((definition) => ({
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: z.toJSONSchema(definition.input, { io: 'input' }),
    annotations: {
      title: definition.title,
      readOnlyHint: definition.readOnly,
      destructiveHint: definition.destructive ?? false,
      openWorldHint: false
    }
  }));

/** Runs a tool; a refusal or a bad input becomes a message for the person, never a crash. */
export const callTool = async (
  context: ToolContext,
  name: string,
  args: unknown
): Promise<Outcome | null> => {
  const definition = TOOLS.find((candidate) => candidate.name === name);
  if (!definition) return null;
  try {
    return await definition.call(context, args);
  } catch (error) {
    if (error instanceof ToolError || error instanceof TaskCommandError)
      return { text: error.message, isError: true };
    throw error;
  }
};
