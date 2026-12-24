import {
  setProjectRole,
  spreadDemoHistory,
  upsertMember,
  upsertProject,
  upsertWorkspace
} from '@officina/db';
import type { Pool } from 'pg';
import {
  seedBlocked,
  seedBuilding,
  seedDeclined,
  seedDone,
  seedInterviewed,
  seedMerging,
  seedReady,
  seedRed,
  seedReviewing,
  seedSpecReview,
  seedSpeccing,
  seedUnread,
  seedVerifying
} from './demo-tasks';
import { memberIdOf, type Demo } from './driver';
import { CONFIG } from './fixtures';

/** The demo's workspace, its project and the three people in it. */
const seedPeople = async (pool: Pool): Promise<Demo> => {
  const workspaceId = await upsertWorkspace(pool, 'demo');
  const ownerId = await upsertMember(pool, {
    workspaceId,
    email: 'owner@example.com',
    displayName: 'Antonio Ventilii'
  });
  const giuliaId = await upsertMember(pool, {
    workspaceId,
    email: 'giulia@example.com',
    displayName: 'Giulia Conti'
  });
  const marcoId = await upsertMember(pool, {
    workspaceId,
    email: 'marco@example.com',
    displayName: 'Marco Bassi'
  });
  const projectId = await upsertProject(pool, {
    workspaceId,
    name: 'shop',
    repo: 'demo/shop',
    installationId: 1,
    defaultBranch: 'main',
    config: CONFIG
  });
  await setProjectRole(pool, { projectId, memberId: ownerId, role: 'owner' });
  await setProjectRole(pool, {
    projectId,
    memberId: giuliaId,
    role: 'contributor',
    domains: ['product']
  });
  await setProjectRole(pool, { projectId, memberId: marcoId, role: 'maintainer' });
  return {
    pool,
    projectId,
    owner: { kind: 'member', memberId: ownerId },
    giulia: { kind: 'member', memberId: giuliaId },
    marco: { kind: 'member', memberId: marcoId }
  };
};

/** Fills an empty database with the demo workshop; the order gives the tasks their numbers. */
export const seedDemo = async (pool: Pool) => {
  const demo = await seedPeople(pool);
  await seedDone(demo);
  await seedMerging(demo);
  await seedVerifying(demo);
  await seedReviewing(demo);
  await seedBuilding(demo);
  await seedBlocked(demo);
  await seedReady(demo);
  await seedSpecReview(demo);
  await seedRed(demo);
  await seedSpeccing(demo);
  await seedUnread(demo);
  await seedInterviewed(demo);
  await seedDeclined(demo);
  await spreadDemoHistory(pool);
  return { ownerId: memberIdOf(demo.owner) };
};
