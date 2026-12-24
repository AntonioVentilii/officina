import { insertLearnings } from '@officina/db';

/** What the demo workshop is made of: its project config, what its agents write and what they plan. */
export const CONFIG = {
  version: 1,
  docs: { entry: 'AGENTS.md', spec_dir: 'docs/specs' },
  verify: ['npm run lint', 'npm run check'],
  lanes: {
    red: {
      agents_build: false,
      approvals: { spec_review: [{ role: 'owner' }] },
      paths: ['src/lib/auth/**', '.github/**']
    },
    standard: {
      paths: ['**'],
      approvals: {
        spec_review: [{ role: 'owner' }],
        verifying: [{ domain: 'product', when: 'user_visible' }, { role: 'owner' }]
      }
    },
    green: {
      paths: ['src/lib/i18n/**'],
      approvals: { spec_review: [{ requester: true }], verifying: [{ requester: true }] }
    }
  }
};

export const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

export const spec = (title: string, goal: string) => `# Spec: ${title}

Status: Draft

## Goal

${goal}

## Scope

| File | Change |
| --- | --- |
| \`src/lib/i18n/en.ts\` | Update the affected strings |
| \`src/lib/components/Card.svelte\` | Read the new keys |

## Out of scope

- Any change to how values are stored.
- Other screens that use similar wording.

## Acceptance criteria

1. The screen shows the new wording in every live locale.
2. No key is added, removed or renamed.
3. \`npm run check\` passes.
`;

export const SCRIPT: [string, unknown][] = [
  ['agent.message', text("I'll start by reading the project's entry document and the spec.")],
  [
    'agent.tool_use',
    { id: 'call_1', name: 'bash', input: { command: 'cat AGENTS.md | head -80' } }
  ],
  [
    'agent.tool_result',
    {
      tool_use_id: 'call_1',
      ...text('# AGENTS.md\n\nRead this first. Conventions, commands and boundaries...')
    }
  ],
  ['agent.thinking', {}],
  [
    'agent.tool_use',
    { id: 'call_2', name: 'read', input: { file_path: 'src/lib/components/Card.svelte' } }
  ],
  [
    'agent.tool_result',
    {
      tool_use_id: 'call_2',
      ...text('<script lang="ts">\n  interface Props { ... }\n</script>\n...')
    }
  ],
  ['agent.tool_use', { id: 'call_3', name: 'grep', input: { pattern: 'battle.detail.wager' } }],
  [
    'agent.tool_result',
    {
      tool_use_id: 'call_3',
      ...text('src/lib/i18n/en.ts:412\nsrc/lib/i18n/it.ts:412\nsrc/lib/i18n/de.ts:412')
    }
  ],
  ['agent.message', text('The keys are used in two components. Updating the catalogs now.')],
  ['agent.tool_use', { id: 'call_4', name: 'edit', input: { file_path: 'src/lib/i18n/en.ts' } }],
  ['agent.tool_result', { tool_use_id: 'call_4', ...text('Edited 3 lines.') }],
  ['agent.tool_use', { id: 'call_5', name: 'bash', input: { command: 'npm run check' } }],
  ['agent.thinking', {}],
  [
    'agent.tool_result',
    { tool_use_id: 'call_5', ...text('svelte-check found 0 errors and 0 warnings') }
  ]
];

export const COPY = 'src/lib/i18n/en.ts';

export const UI = 'src/lib/components/Card.svelte';

/** The approval chooser's plan for a demo task, by what its paths touch. */
export const planFor = (paths: readonly string[], giuliaId: string) => {
  if (paths.some((path) => path.includes('auth')))
    return {
      depth: 'test' as const,
      rationale:
        'Session keys protect every account; a mistake signs people out or lets old sessions live on.',
      extra: [{ requirement: { role: 'owner' as const }, reason: 'Security-sensitive change.' }],
      verifiers: []
    };
  if (paths.some((path) => path.includes('i18n')))
    return {
      depth: 'glance' as const,
      rationale: 'Copy only: the before and after table is enough to judge it.',
      extra: [],
      verifiers: [{ memberId: giuliaId, reason: 'Owns the product wording.' }]
    };
  return {
    depth: 'device' as const,
    rationale: 'A visible change on a screen people use daily; check it on a phone.',
    extra: [{ requirement: { domain: 'product' }, reason: 'Changes what people see.' }],
    verifiers: [{ memberId: giuliaId, reason: 'Product approver.' }]
  };
};

/** What the approval chooser asks people to check, with the wording before and after. */
export const CHECKLIST = {
  userVisible: true,
  checklist: [
    'Open Arena, then Battles, and start a battle: the slider label reads "On the line (optional)".',
    'Leave the slider at zero: the value reads "Pride only".',
    'Switch the language to Italian and German and check the same two strings.',
    'Confirm the legal footer wording did not change.'
  ],
  beforeAfter: [
    {
      key: 'battles.create.label_wager',
      locale: 'en',
      before: 'Wager (optional)',
      after: 'On the line (optional)'
    },
    {
      key: 'battles.create.wager_none',
      locale: 'en',
      before: 'No stake',
      after: 'Pride only'
    },
    {
      key: 'battles.create.label_wager',
      locale: 'it',
      before: 'Posta (facoltativa)',
      after: 'In gioco (facoltativo)'
    },
    {
      key: 'battles.create.wager_none',
      locale: 'it',
      before: 'Nessuna posta',
      after: 'Solo per l’onore'
    },
    {
      key: 'battles.create.label_wager',
      locale: 'de',
      before: 'Einsatz (optional)',
      after: 'Im Spiel (optional)'
    }
  ]
};

/** What the learner took from the demo's finished task. */
export const LEARNINGS: Parameters<typeof insertLearnings>[1]['learnings'] = [
  {
    title: 'Dates go through the shared formatter',
    lesson:
      'Anything that shows a date must use the shared locale formatter; hand-built strings keep the US format.',
    evidence:
      'The code reviewer sent the first build back: two components built dates by hand and kept the US format.',
    target: 'docs',
    edit: {
      file: 'AGENTS.md',
      find: '## Conventions\n',
      text: '## Conventions\n\n- Show dates with the shared locale formatter, never by hand.\n'
    }
  },
  {
    title: 'Builders run the locale check before pushing',
    lesson:
      'The builder should run the locale alignment check whenever it touches user-facing text.',
    evidence: 'Round one failed CI on locale alignment; round two passed after the builder ran it.',
    target: 'agent',
    edit: {
      file: 'agents/builder.md',
      text: 'When you change user-facing text, run the project locale check before pushing.'
    }
  }
];
