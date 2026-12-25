import { describe, expect, test } from 'bun:test';
import { GitHubError, failuresOn } from '../src';

const BRANCH = 'officina/task-3';
const commit = { sha: 'abc', branch: BRANCH };

const answers =
  (statuses: unknown) =>
  async <T>(path: string): Promise<T> => {
    if (path.includes('/check-suites?'))
      return {
        check_suites: [
          { conclusion: 'success', head_branch: BRANCH, app: { name: 'Vercel' } },
          { conclusion: 'failure', head_branch: BRANCH, app: { name: 'GitHub Actions' } },
          { conclusion: null, head_branch: BRANCH, app: { name: 'Pending' } },
          { conclusion: 'action_required', head_branch: BRANCH, app: { name: 'Approval' } },
          // The same commit pushed to another branch, or to a fork with a pull request open.
          { conclusion: 'failure', head_branch: 'main', app: { name: 'Elsewhere' } },
          { conclusion: 'failure', head_branch: null, app: { name: 'Fork' } },
          {
            conclusion: 'failure',
            head_branch: BRANCH,
            app: { name: 'Fork named alike' },
            pull_requests: [{ head: { repo: { id: 2 } }, base: { repo: { id: 1 } } }]
          }
        ]
      } as T;
    if (statuses instanceof Error) throw statuses;
    return statuses as T;
  };

describe('what already failed on a commit', () => {
  test("lists the failed check suites of the task's own branch and failed or errored commit statuses", async () => {
    const failures = await failuresOn(
      answers({
        statuses: [
          { state: 'success', context: 'lint' },
          { state: 'error', context: 'preview', description: 'Build crashed' }
        ]
      }),
      'ViciApp/vici-app',
      commit
    );
    expect(failures).toEqual(['GitHub Actions: failure', 'preview: error (Build crashed)']);
  });

  test('reads every page of check suites and of commit statuses', async () => {
    const suites = Array.from({ length: 101 }, (_, index) => ({
      conclusion: index === 100 ? 'failure' : 'success',
      head_branch: BRANCH,
      app: { name: `suite ${index + 1}` }
    }));
    const statuses = Array.from({ length: 101 }, (_, index) => ({
      state: index === 100 ? 'failure' : 'success',
      context: `check ${index + 1}`
    }));
    const get = async <T>(path: string): Promise<T> => {
      const query = new URLSearchParams(path.split('?')[1]);
      // GitHub's page holds 30 unless the call asks for more.
      const size = Number(query.get('per_page') ?? 30);
      const from = (Number(query.get('page') ?? 1) - 1) * size;
      const page = <I>(items: I[]) => items.slice(from, from + size);
      return { check_suites: page(suites), statuses: page(statuses) } as T;
    };
    expect(await failuresOn(get, 'ViciApp/vici-app', commit)).toEqual([
      'suite 101: failure',
      'check 101: failure'
    ]);
  });

  test('still reads the check suites where the App may not read commit statuses yet', async () => {
    const forbidden = new GitHubError(
      403,
      '/repos/x/commits/abc/status',
      'Resource not accessible'
    );
    expect(await failuresOn(answers(forbidden), 'ViciApp/vici-app', commit)).toEqual([
      'GitHub Actions: failure'
    ]);
    const down = new GitHubError(502, '/repos/x/commits/abc/status', 'Bad gateway');
    await expect(failuresOn(answers(down), 'ViciApp/vici-app', commit)).rejects.toThrow('502');
  });

  test('does not take a spent rate limit for statuses it may not read', async () => {
    const limited = new GitHubError(403, '/repos/x/commits/abc/status', 'rate limit', 1_000);
    await expect(failuresOn(answers(limited), 'ViciApp/vici-app', commit)).rejects.toBe(limited);
  });

  describe('of a suite that failed', () => {
    const run = (name: string, conclusion: string | null) => ({ name, conclusion });
    const failuresWith = (runs: object[]) => {
      const suite = { id: 1, conclusion: 'failure', head_branch: BRANCH, app: { name: 'CI' } };
      const get = async <T>(path: string): Promise<T> => {
        if (path.includes('/check-suites/1/')) return { check_runs: runs } as T;
        return (path.includes('/check-suites') ? { check_suites: [suite] } : { statuses: [] }) as T;
      };
      return failuresOn(get, 'ViciApp/vici-app', commit);
    };

    test('counts it while one of its checks fails, is not finished, or it has none', async () => {
      const passed = run('lint', 'success');
      for (const runs of [[passed, run('test', 'failure')], [passed, run('test', null)], []])
        expect(await failuresWith(runs)).toEqual(['CI: failure']);
    });

    test('leaves it out when only a Copilot review failed, or its checks passed when run again', async () => {
      expect(await failuresWith([run('copilot-pull-request-reviewer', 'failure')])).toEqual([]);
      expect(await failuresWith([run('lint', 'success'), run('test', 'success')])).toEqual([]);
    });
  });
});
