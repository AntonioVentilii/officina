import { ENGINE } from '@officina/core';
import { addComment, createTask, insertLearnings } from '@officina/db';
import { agent, apply, memberIdOf, run, seed, type Demo } from './driver';
import { COPY, LEARNINGS, UI } from './fixtures';

/** The demo's tasks, one at each stage of a task's life. */

/** A finished task whose learner left two learnings to decide. */
export const seedDone = async (demo: Demo) => {
  const done = await seed(demo, {
    title: 'Show dates in the reader’s locale',
    request: 'Market dates are always in US format. Use the reader’s locale.',
    by: demo.giulia,
    paths: [UI]
  });
  await done.accept();
  await done.spec();
  await done.approve([demo.owner]);
  await done.build();
  await done.review();
  await done.choose();
  await done.approve([demo.owner, demo.giulia]);
  const merge = { pullRequest: 1300, by: 'marco-dev', at: new Date().toISOString() };
  await apply(demo, done.id, { type: 'merged', ...merge }, ENGINE);
  const learnerRun = await run(demo, {
    taskId: done.id,
    stage: 'done',
    role: 'learner',
    cost: 31,
    result: {}
  });
  await insertLearnings(demo.pool, {
    projectId: demo.projectId,
    taskId: done.id,
    runId: learnerRun,
    learnings: LEARNINGS
  });
};

export const seedMerging = async (demo: Demo) => {
  const merging = await seed(demo, {
    title: 'Dark mode for the rules page',
    request: 'The rules page ignores dark mode.',
    by: demo.owner,
    paths: [UI]
  });
  await merging.accept();
  await merging.spec();
  await merging.approve([demo.owner]);
  await merging.build();
  await merging.review();
  await merging.choose();
  await merging.approve([demo.owner, demo.giulia]);
};

export const seedVerifying = async (demo: Demo) => {
  const verifying = await seed(demo, {
    title: 'Replace wager wording in battle copy',
    request:
      'Battle screens say **Wager** and *No stake*. Use prediction wording everywhere, keep the legal footer as it is.',
    by: demo.owner,
    paths: [COPY]
  });
  await verifying.accept();
  await verifying.spec();
  await verifying.approve([demo.owner]);
  await verifying.build();
  await verifying.review();
  await verifying.choose();
};

export const seedReviewing = async (demo: Demo) => {
  const reviewing = await seed(demo, {
    title: 'Portuguese onboarding tips',
    request: 'Onboarding tips are missing in Portuguese.',
    by: demo.giulia,
    paths: [COPY]
  });
  await reviewing.accept();
  await reviewing.spec();
  await reviewing.approve([demo.giulia, demo.owner]);
  await reviewing.build();
  await reviewing.reviewRunning();
};

export const seedBuilding = async (demo: Demo) => {
  const building = await seed(demo, {
    title: 'Show streak freeze tokens on the profile',
    request: 'People can’t see how many streak freezes they have left.',
    by: demo.giulia,
    paths: [UI]
  });
  await building.accept();
  await building.spec();
  await building.approve([demo.owner]);
  await building.buildRunning();
};

export const seedBlocked = async (demo: Demo) => {
  const blocked = await seed(demo, {
    title: 'Tidy up the leaderboard empty state',
    request: 'An empty leaderboard shows a blank box.',
    by: demo.marco,
    paths: [UI]
  });
  await blocked.accept();
  await blocked.spec();
  await blocked.approve([demo.owner]);
  await apply(
    demo,
    blocked.id,
    {
      type: 'dispatch',
      assignee: { kind: 'agent', role: 'builder' },
      openInLane: 0
    },
    ENGINE
  );
  await apply(
    demo,
    blocked.id,
    {
      type: 'block',
      question:
        'Should the empty state show last week’s winners, or only an invitation to make the first prediction?',
      askedOf: { role: 'maintainer' }
    },
    agent('builder')
  );
};

export const seedReady = async (demo: Demo) => {
  const ready = await seed(demo, {
    title: 'Clearer copy on the settings page',
    request: 'Settings labels are cryptic.',
    by: demo.owner,
    paths: [COPY]
  });
  await ready.accept();
  await ready.spec();
  await ready.approve([demo.owner]);
};

export const seedSpecReview = async (demo: Demo) => {
  const specReview = await seed(demo, {
    title: 'Explain why a market is closed',
    request: 'When a market closes early, people don’t know why. Show the reason on the card.',
    by: demo.giulia,
    paths: [UI]
  });
  await specReview.accept();
  await specReview.specUnplanned();
};

export const seedRed = async (demo: Demo) => {
  const red = await seed(demo, {
    title: 'Rotate the session signing key',
    request: 'Rotate the key and keep old sessions valid for a day.',
    by: demo.marco,
    paths: ['src/lib/auth/session.ts']
  });
  await red.accept();
  await red.spec();
};

export const seedSpeccing = async (demo: Demo) => {
  const speccing = await seed(demo, {
    title: 'Fix the duplicated toast after a prediction',
    request: 'Two toasts appear after confirming a prediction.',
    by: demo.marco,
    paths: [UI]
  });
  await speccing.accept();
  await speccing.specRunning();
};

export const seedUnread = async (demo: Demo) => {
  await seed(demo, {
    title: 'Let league admins pin a message',
    request: 'League admins want to pin one message at the top of the league chat.',
    by: demo.giulia,
    paths: [UI]
  });
};

/** A request the interviewer asked about, offering options with a preview of each. */
export const seedInterviewed = async (demo: Demo) => {
  const { task: interviewed } = await createTask(demo.pool, {
    projectId: demo.projectId,
    title: 'Tell people about the weekly prize',
    requesterId: memberIdOf(demo.owner)
  });
  await addComment(
    demo.pool,
    interviewed.id,
    demo.owner,
    'Nobody knows there is a weekly prize. Tell people about it.'
  );
  await apply(
    demo,
    interviewed.id,
    {
      type: 'block',
      question: 'Where should people learn about the weekly prize?',
      askedOf: { memberId: memberIdOf(demo.owner) },
      options: [
        {
          label: 'A line under the title',
          detail: 'Quiet; nothing else on the page moves.',
          preview: { kind: 'text', before: 'Leaderboard', after: 'Leaderboard · Prize: 500 coins' }
        },
        {
          label: 'A banner above the list',
          detail: 'Hard to miss, pushes the list down.',
          preview: {
            kind: 'html',
            body: '<div style="padding:12px 14px;background:#ffe14d;font-weight:700">This week’s prize: 500 coins</div><ol style="padding-left:20px"><li>Giulia, 1,240</li><li>Marco, 1,180</li><li>Antonio, 990</li></ol>'
          }
        },
        {
          label: 'Only in the rules',
          preview: {
            kind: 'markdown',
            body: '### Weekly prize\n\nThe top player on Sunday at midnight wins **500 coins**.'
          }
        }
      ]
    },
    agent('interviewer')
  );
};

export const seedDeclined = async (demo: Demo) => {
  const declined = await seed(demo, {
    title: 'Replace the confetti animation',
    request: 'Confetti is too much.',
    by: demo.giulia,
    paths: [UI]
  });
  await apply(
    demo,
    declined.id,
    { type: 'decline', reason: 'We keep it until the next brand refresh.' },
    demo.owner
  );
};
