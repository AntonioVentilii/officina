import type { PushFacts } from '@officina/core';
import type { AppAuth, RepoRef } from './app-auth';
import { COMPARE_FILE_LIMIT, changeFingerprint, type ComparedFile } from './compare';

/** Compare statuses of a file that is new at its path on the branch. */
const ADDED_STATUSES: ReadonlySet<string> = new Set(['added', 'copied', 'renamed']);

/**
 * The paths a list of changed files touches, a renamed file under both names: first those the head
 * holds, then those it no longer does.
 */
const touchedPaths = (
  files: readonly { filename: string; previous_filename?: string; status?: string }[]
) => {
  const removed = files.filter((file) => file.status === 'removed');
  const held = files.filter((file) => file.status !== 'removed');
  return [
    ...new Set([
      ...held.map((file) => file.filename),
      ...held.flatMap((file) => file.previous_filename ?? []),
      ...removed.map((file) => file.filename)
    ])
  ];
};

/** What a branch, a head or a commit changes. */
export const createChangeCalls = ({ request, installationToken }: AppAuth) => {
  /**
   * Reads what a branch really changed relative to its base. Renamed files count under both names,
   * so moving a protected file out of its folder still touches the protected path. If GitHub may
   * have cut the file list, the diff size is reported as unbounded so size guardrails trip.
   */
  const pushFacts = async (
    ref: RepoRef & { readonly base: string; readonly branch: string }
  ): Promise<PushFacts> => {
    const token = await installationToken(ref);
    const branch = await request<{ commit: { sha: string } }>(
      `/repos/${ref.repo}/branches/${encodeURIComponent(ref.branch)}`,
      { token }
    );
    const headSha = branch.commit.sha;
    const comparison = await request<{
      files?: { filename: string; previous_filename?: string; status: string; changes: number }[];
    }>(`/repos/${ref.repo}/compare/${encodeURIComponent(ref.base)}...${headSha}`, { token });

    const files = comparison.files ?? [];
    const changedPaths = touchedPaths(files);
    const addedPaths = files
      .filter((file) => ADDED_STATUSES.has(file.status))
      .map((file) => file.filename);
    const truncated = comparison.files === undefined || files.length >= COMPARE_FILE_LIMIT;
    const diffLines = truncated
      ? Number.MAX_SAFE_INTEGER
      : files.reduce((total, file) => total + file.changes, 0);
    return { headSha, changedPaths, addedPaths, diffLines };
  };

  /** What a head changes against the base (`changeFingerprint`). */
  const changeOf = async (ref: RepoRef & { readonly base: string; readonly head: string }) => {
    const token = await installationToken(ref);
    const comparison = await request<{ files?: ComparedFile[] }>(
      `/repos/${ref.repo}/compare/${encodeURIComponent(ref.base)}...${ref.head}`,
      { token }
    );
    return changeFingerprint(comparison.files);
  };

  /** A commit's parents and the paths it changes. */
  const commitChanges = async (
    ref: RepoRef & { readonly sha: string }
  ): Promise<{ parents: string[]; paths: string[] }> => {
    const token = await installationToken(ref, { contents: 'read' });
    const commit = await request<{
      parents: { sha: string }[];
      files?: { filename: string; previous_filename?: string }[];
    }>(`/repos/${ref.repo}/commits/${encodeURIComponent(ref.sha)}`, { token });
    return {
      parents: commit.parents.map((parent) => parent.sha),
      paths: touchedPaths(commit.files ?? [])
    };
  };

  return { pushFacts, changeOf, commitChanges };
};
