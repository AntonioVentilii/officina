import type { Pool } from 'pg';
import { invite } from '../src/people';

/** Invites a member as `<name>@example.com` and returns their sign-in link. */
export const inviteAs = (
  pool: Pool,
  name: string,
  role: string,
  domains: readonly string[] = []
): Promise<string> =>
  invite(pool, {
    publicUrl: 'https://officina.example',
    email: `${name.toLowerCase()}@example.com`,
    name,
    role,
    domains
  });

export const memberIdByEmail = async (pool: Pool, email: string): Promise<string> => {
  const { rows } = await pool.query<{ id: string }>('select id from members where email = $1', [
    email
  ]);
  if (!rows[0]) throw new Error(`no member ${email}`);
  return rows[0].id;
};
