import {
  HANDOFF_NEEDS,
  LANES,
  REVIEWER_ROLES,
  TOOL_LAYER_DOCS,
  isBuildRole,
  type Gate,
  type Lane,
  type ProjectConfig,
  type SpecShape,
  type StandardsDocs
} from '@officina/core';
import type { RunnerRole } from '@officina/runner';
import { chooserSections, type ChooserContext } from './brief-chooser';
import { DATA_NOTICE, closingSections, fence, list, touchedFiles } from './brief-text';

export interface BriefInput {
  readonly role: RunnerRole;
  readonly taskNumber: number;
  readonly title: string;
  readonly repo: string;
  readonly defaultBranch: string;
  readonly taskBranch: string;
  readonly docsEntry: string;
  readonly specTemplate: string | null;
  readonly specVersion: number;
  readonly spec: string | null;
  readonly verify: readonly string[];
  readonly protectedPaths: readonly string[];
  /** The project's confidential files (`guards.confidential`), never quoted outside them. */
  readonly confidentialPaths: readonly string[];
  readonly requestThread: readonly string[];
  readonly feedback: readonly string[];
  readonly firstRound: boolean;
  /** The paths the task branch changes against the default branch at its latest push; empty before one. */
  readonly changedPaths: readonly string[];
  readonly prTitlePattern: string | null;
  /** The project's pull request template, read from the default branch; `null` when there is none. */
  readonly prTemplate: string | null;
  readonly chooser?: ChooserContext | undefined;
  /** Follow-up questions the interviewer has already asked on this request. */
  readonly questionsAsked?: number | undefined;
  /** The agent docs the project must hold, for the onboarder that writes them. */
  readonly standards?: StandardsDocs | undefined;
  /** For the spec agent: each lane's `diff_lines` and the task's lane so far, to judge a split. */
  readonly sizeLimits?: SizeLimits | undefined;
  /** For a reviewer: the head its workspace has checked out as `HEAD`, and the pull request it was checked against. */
  readonly reviewHead?:
    { readonly sha: string; readonly pullRequest: number | null } | null | undefined;
}

export interface SizeLimits {
  readonly lanes: ProjectConfig['lanes'];
  readonly lane: Lane | null;
  /** The shape the spec must take, when people decided it. */
  readonly shape: SpecShape | null;
}

export const MAX_INTERVIEW_QUESTIONS = 4;

/** The roles that hand a task to a person when it needs what agents cannot do or decide. */
const HANDOFF_ROLES: ReadonlySet<RunnerRole> = new Set([
  'interviewer',
  'spec',
  'builder',
  'onboarder'
]);

const handoffSection = (): string =>
  [
    '## What only a person can provide',
    'If the task needs any of these, do not guess, work around it or stall: submit `needs_person` with the keys that apply, `why` in plain words, and `asks`, each thing the person must provide or decide. Officina sends it to the right person.',
    Object.entries(HANDOFF_NEEDS)
      .map(([key, need]) => `- \`${key}\`: ${need.label}`)
      .join('\n')
  ].join('\n\n');

const SHAPE_ASKED: Readonly<Record<SpecShape, string>> = {
  split:
    'The size check held the build of this task for going over its limit, and a maintainer picked Split: submit `split`, cutting the request into sub-tasks that each fit the limit. The work pushed so far is on the task branch; read it to cut well.',
  whole:
    'This task is built as one: it is a sub-task of another (sub-tasks go one level deep), or people kept a proposed split whole. Submit one spec, not `split`.'
};

const sizeSection = ({ lanes, lane, shape }: SizeLimits): string =>
  [
    '## Size limit',
    `The size check holds a change with more lines, added plus removed, than its lane allows: ${LANES.map((name) => `${name} ${lanes[name].diffLines}`).join(', ')}. The lane comes from the paths the change touches${lane ? `; this task is in the \`${lane}\` lane so far` : ''}.`,
    shape
      ? SHAPE_ASKED[shape]
      : 'If one spec would go over its limit, or the request holds more than one purpose, submit `split` instead of one spec.'
  ].join('\n\n');

/**
 * Every session pays again, on each later request, for every token it has read: a 50 KB file read
 * whole early in a build is paid on every turn after it.
 */
const READING_SECTION = [
  '## Reading the repository',
  "Everything you read stays in your context and is paid for again on every later turn, so read what the task needs and no more. Find it with `grep -n` or `git grep -n` and read those lines by range (`sed -n '120,180p' <file>`); read a large file whole only when you need all of it, and again only after it changed. Search a long page, such as a catalog of shared code, for the names you need instead of reading it through."
].join('\n\n');

const verifySection = (verify: readonly string[]): string =>
  [
    `## Verify commands\n\n${list(verify)}`,
    verify.length
      ? 'Run each with its output in a file and only its end printed, so a long log stays out of your context: `<command> > /tmp/verify.log 2>&1; echo "exit $?"; tail -n 40 /tmp/verify.log`. Read more of the log only when a command fails.'
      : null
  ]
    .filter(Boolean)
    .join('\n\n');

const REVIEWERS: ReadonlySet<RunnerRole> = new Set(REVIEWER_ROLES);

/** Whose brief lists the paths the change touches: the reviewers, and the chooser judging the result. */
export const listsChangedPaths = (role: RunnerRole, gate: Gate): boolean =>
  REVIEWERS.has(role) || (role === 'chooser' && gate === 'verifying');

/** The spec agent already found what the change touches; the roles after it start from there. */
const startSection = (input: BriefInput): string | null => {
  const base = `origin/${input.defaultBranch}`;
  const diff = `${base}...HEAD`;
  const task = input.taskBranch;
  const head = input.reviewHead;
  if (input.role === 'builder') {
    return '## Where to start\n\nThe spec names the files and functions the change touches: start from them, and look further only where they lead.';
  }
  if (!REVIEWERS.has(input.role)) return null;
  return [
    '## Where to start',
    `Start from the change, not the repository: \`git diff --stat ${diff}\` for its shape, then \`git diff ${diff} -- <path>\` a file or a few at a time. The spec names the files and functions it meant to touch. Read code outside the diff only to check a point, by range.`,
    head
      ? `\`HEAD\` is \`${head.sha}\`, the head Officina took in for review${head.pullRequest === null ? '' : ` and checked against pull request #${head.pullRequest}`}. That is what you review, not the task branch as it is now, which may have moved or been deleted.`
      : null,
    [
      `If \`${base}\` is missing from the workspace, fetch it before diffing: \`git fetch origin ${input.defaultBranch}:refs/remotes/${base}\`; if the diff then finds no merge base because the clone is shallow, deepen it with \`git fetch --unshallow origin\`.`,
      head
        ? null
        : `If the task branch \`${task}\` is missing locally, fetch it the same way (\`git fetch origin ${task}:refs/remotes/origin/${task}\`) and diff \`${base}...origin/${task}\` in place of \`${diff}\`.`
    ]
      .filter(Boolean)
      .join(' '),
    touchedFiles(input.changedPaths)
  ]
    .filter(Boolean)
    .join('\n\n');
};

const onboardingSection = (entry: string, standards: StandardsDocs): string =>
  [
    '## Agent docs this project must hold',
    `Every page below must exist when you push, read off the code and the git history. A page with nothing true to say is still required: keep it short.`,
    `Pages:\n${list([entry, ...standards.pages])}`,
    standards.catalogs.length
      ? `Catalogs: a file added under the glob must be listed on the page.\n${standards.catalogs.map((catalog) => `- \`${catalog.pattern}\` on \`${catalog.page}\``).join('\n')}`
      : null,
    `Change nothing but \`${entry}\`, ${TOOL_LAYER_DOCS.map((path) => `\`${path}\``).join(', ')} and files under \`${standards.dir}/\`: the engine stops the task if any other file changes.`
  ]
    .filter(Boolean)
    .join('\n\n');

const headerSections = (input: BriefInput): string[] => [
  `# Officina task ${input.taskNumber}, role: ${input.role}`,
  [
    `Repository: \`${input.repo}\`, default branch \`${input.defaultBranch}\`, task branch \`${input.taskBranch}\`.`,
    `Read \`${input.docsEntry}\` first, then, of the pages it links, only those for what this task touches.`,
    input.specTemplate && input.role === 'spec'
      ? `Write the spec in the template at \`${input.specTemplate}\`.`
      : null
  ]
    .filter(Boolean)
    .join('\n'),
  READING_SECTION,
  DATA_NOTICE,
  `## Title\n\n${fence(input.title)}`
];

/** What the step works from: the people's thread until there is a spec, then the spec. */
const sourceSection = (input: BriefInput): string => {
  if (input.role === 'spec' || input.role === 'interviewer') {
    return `## Request thread\n\n${input.requestThread.length ? input.requestThread.map(fence).join('\n\n') : 'No comments yet.'}`;
  }
  const approved = input.chooser?.gate !== 'spec_review';
  return `## ${approved ? 'Approved spec' : 'Spec awaiting approval'} (version ${input.specVersion})\n\n${fence(input.spec ?? '')}`;
};

const buildSections = (input: BriefInput): (string | null)[] => [
  `## Round\n\n${input.firstRound ? 'First round: create the task branch from the default branch.' : 'Fix round: the task branch is checked out. Address every note below.'}`,
  verifySection(input.verify),
  `## Protected paths (never change these)\n\n${list(input.protectedPaths)}`,
  `## Pull request title\n\nReturn \`prTitle\` in the repository's own format${input.prTitlePattern ? `; it must match the regular expression \`${input.prTitlePattern}\`` : ''}. Leave the spec's \`Status:\` line as it is: Officina updates it.`,
  input.prTemplate
    ? `## Pull request body\n\nReturn \`prBody\` written in the project's pull request template, \`${input.prTemplate}\` on the default branch: keep every heading and fill each one, following the template's own notes.`
    : null,
  input.feedback.length ? `## Notes to address\n\n${input.feedback.map(fence).join('\n\n')}` : null
];

const interviewSection = (asked: number): string =>
  `## Your decision\n\nQuestions asked so far: ${asked} of ${MAX_INTERVIEW_QUESTIONS}. ${asked >= MAX_INTERVIEW_QUESTIONS ? 'You have no questions left: complete the request with what you know, and list what is still open in the summary.' : 'Ask the single most useful question, or complete the request if a spec writer could work from it.'}`;

/** What only this role reads, after the task itself. */
const roleSections = (input: BriefInput): (string | null)[] => {
  if (isBuildRole(input.role)) {
    return [
      ...buildSections(input),
      input.role === 'onboarder' && input.standards
        ? onboardingSection(input.docsEntry, input.standards)
        : null
    ];
  }
  if (input.role === 'spec') return [input.sizeLimits ? sizeSection(input.sizeLimits) : null];
  if (input.role === 'interviewer') return [interviewSection(input.questionsAsked ?? 0)];
  return input.role === 'chooser' && input.chooser
    ? chooserSections(input.chooser, input.changedPaths)
    : [];
};

/**
 * The brief an agent receives for one step. Content written by people or other agents is fenced and
 * labelled as data, so it can inform the work but never pass for instructions.
 */
export const buildBrief = (input: BriefInput): string =>
  [
    ...headerSections(input),
    sourceSection(input),
    startSection(input),
    ...roleSections(input),
    HANDOFF_ROLES.has(input.role) ? handoffSection() : null,
    ...closingSections(input.confidentialPaths)
  ]
    .filter((section) => section !== null)
    .join('\n\n');
