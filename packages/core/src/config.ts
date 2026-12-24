import {
  DEFAULT_BOARD_LOOK,
  DEFAULT_STANDARDS_DIR,
  DEFAULT_STANDARDS_PAGES,
  projectConfigSchema,
  type BoardLook,
  type RawConfig,
  type RawLane,
  type ReleaseOnMerge,
  type Requirement
} from './config-schema';
import type { GuardPaths } from './guards';
import { compileLaneMatcher, type Lane, type LaneMatcher } from './lanes';

export type Policy = readonly Requirement[];
/** The stages where people approve: the spec, then the result. */
export const GATES = ['spec_review', 'verifying'] as const;
export type Gate = (typeof GATES)[number];
export const isGate = (stage: string): stage is Gate =>
  (GATES as readonly string[]).includes(stage);

export interface LaneSettings {
  /** The globs that put a change in this lane; always empty for `standard`. */
  readonly paths: readonly string[];
  readonly agentsBuild: boolean;
  readonly wip: number;
  readonly diffLines: number;
  readonly budgetUsd: number;
  readonly fixRounds: number;
  readonly autoVerify: boolean;
  readonly approvals: Readonly<Record<Gate, Policy>>;
}

/** New files under `pattern` must be listed on `page`, a path from the repository root. */
export interface Catalog {
  readonly pattern: string;
  readonly page: string;
}

export interface StandardsDocs {
  readonly dir: string;
  /** Every page the folder must hold, as paths from the repository root. */
  readonly pages: readonly string[];
  readonly catalogs: readonly Catalog[];
}

export interface ProjectConfig {
  readonly docs: {
    readonly entry: string;
    readonly specTemplate: string | null;
    readonly specDir: string | null;
    readonly prTemplate: string | null;
    readonly standards: StandardsDocs;
  };
  readonly intake: { readonly interview: boolean };
  readonly verify: readonly string[];
  readonly approvals: { readonly selfApproval: boolean };
  readonly guards: GuardPaths & { readonly confidentialTerms: readonly string[] };
  readonly release: { readonly onMerge: ReleaseOnMerge };
  readonly runtime: { readonly allowedHosts: readonly string[] };
  readonly pullRequest: {
    readonly titlePattern: string | null;
    readonly autoMerge: boolean;
    readonly copilotReview: boolean;
    readonly reviewBots: readonly string[];
  };
  readonly models: { readonly strongPaths: readonly string[] };
  readonly board: { readonly look: BoardLook };
  readonly lanes: Readonly<Record<Lane, LaneSettings>>;
  readonly laneMatcher: LaneMatcher;
}

const DEFAULT_POLICY: Policy = [{ role: 'maintainer' }];

const LANE_DEFAULTS: Record<Lane, Omit<LaneSettings, 'paths' | 'approvals'>> = {
  green: {
    agentsBuild: true,
    wip: 5,
    diffLines: 600,
    budgetUsd: 5,
    fixRounds: 2,
    autoVerify: false
  },
  standard: {
    agentsBuild: true,
    wip: 3,
    diffLines: 800,
    budgetUsd: 25,
    fixRounds: 2,
    autoVerify: false
  },
  red: {
    agentsBuild: false,
    wip: 1,
    diffLines: 800,
    budgetUsd: 25,
    fixRounds: 2,
    autoVerify: false
  }
};

/** How much a lane allows: builds at once, lines, dollars and fix rounds. */
const normalizeLimits = (
  raw: RawLane,
  defaults: (typeof LANE_DEFAULTS)[Lane]
): Pick<LaneSettings, 'wip' | 'diffLines' | 'budgetUsd' | 'fixRounds'> => ({
  wip: raw.wip ?? defaults.wip,
  diffLines: raw.diff_lines ?? defaults.diffLines,
  budgetUsd: raw.budget_usd ?? defaults.budgetUsd,
  fixRounds: raw.fix_rounds ?? defaults.fixRounds
});

const normalizeApprovals = (raw: RawLane['approvals'] = {}): LaneSettings['approvals'] => ({
  spec_review: raw.spec_review ?? DEFAULT_POLICY,
  verifying: raw.verifying ?? DEFAULT_POLICY
});

const normalizeLane = (lane: Lane, raw: RawLane): LaneSettings => {
  const defaults = LANE_DEFAULTS[lane];
  return {
    paths: lane === 'standard' ? [] : (raw.paths ?? []),
    // Red is the lane where agents never build; config cannot switch that off.
    agentsBuild: lane === 'red' ? false : (raw.agents_build ?? defaults.agentsBuild),
    ...normalizeLimits(raw, defaults),
    autoVerify: lane === 'green' && (raw.auto_verify ?? defaults.autoVerify),
    approvals: normalizeApprovals(raw.approvals)
  };
};

const normalizeLanes = (raw: RawConfig['lanes'] = {}): ProjectConfig['lanes'] => ({
  green: normalizeLane('green', raw.green ?? {}),
  standard: normalizeLane('standard', raw.standard ?? {}),
  red: normalizeLane('red', raw.red ?? {})
});

const normalizeStandards = (raw: RawConfig['docs']): StandardsDocs => {
  const dir = (raw.standards ?? DEFAULT_STANDARDS_DIR).replace(/\/+$/, '');
  const inDir = (page: string) => `${dir}/${page}`;
  return {
    dir,
    pages: (raw.pages ?? DEFAULT_STANDARDS_PAGES).map(inDir),
    catalogs: Object.entries(raw.catalogs ?? {}).map(([pattern, page]) => ({
      pattern,
      page: inDir(page)
    }))
  };
};

const normalizeDocs = (raw: RawConfig['docs']): ProjectConfig['docs'] => ({
  entry: raw.entry,
  specTemplate: raw.spec_template ?? null,
  specDir: raw.spec_dir ?? null,
  prTemplate: raw.pr_template ?? null,
  standards: normalizeStandards(raw)
});

const normalizeGuards = (raw: RawConfig['guards'] = {}): ProjectConfig['guards'] => ({
  confidential: raw.confidential ?? [],
  confidentialTerms: raw.confidential_terms ?? [],
  publishing: raw.publishing ?? []
});

const normalizePullRequest = (
  raw: RawConfig['pull_request'] = {}
): ProjectConfig['pullRequest'] => ({
  titlePattern: raw.title_pattern ?? null,
  autoMerge: raw.auto_merge ?? false,
  copilotReview: raw.copilot_review ?? false,
  reviewBots: raw.review_bots ?? []
});

/** What the people of the project meet: the interview, whose approval counts, the board's look. */
const normalizePeople = (
  raw: RawConfig
): Pick<ProjectConfig, 'intake' | 'approvals' | 'board'> => ({
  intake: { interview: raw.intake?.interview ?? true },
  approvals: { selfApproval: raw.approvals?.self_approval ?? true },
  board: { look: raw.board?.look ?? DEFAULT_BOARD_LOOK }
});

/** What the agents run with: the checks, the hosts they reach, where the strongest model works. */
const normalizeRuns = (raw: RawConfig): Pick<ProjectConfig, 'verify' | 'runtime' | 'models'> => ({
  verify: raw.verify ?? [],
  runtime: { allowedHosts: raw.runtime?.allowed_hosts ?? [] },
  models: { strongPaths: raw.models?.strong_paths ?? [] }
});

export type ConfigResult =
  | { readonly ok: true; readonly config: ProjectConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

type ConfigFileResult =
  | (Extract<ConfigResult, { ok: true }> & { readonly raw: unknown })
  | Extract<ConfigResult, { ok: false }>;

export const parseProjectConfig = (input: unknown): ConfigResult => {
  const parsed = projectConfigSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`
      )
    };
  }
  const raw = parsed.data;
  const lanes = normalizeLanes(raw.lanes);
  return {
    ok: true,
    config: {
      docs: normalizeDocs(raw.docs),
      ...normalizePeople(raw),
      ...normalizeRuns(raw),
      guards: normalizeGuards(raw.guards),
      release: { onMerge: raw.release?.on_merge ?? 'production' },
      pullRequest: normalizePullRequest(raw.pull_request),
      lanes,
      laneMatcher: compileLaneMatcher({ red: lanes.red.paths, green: lanes.green.paths })
    }
  };
};

/** A config file as `parseProjectConfig` reads it, with the document it holds, which is what is stored. */
export const parseProjectConfigYaml = (yaml: string): ConfigFileResult => {
  let document: unknown;
  try {
    document = Bun.YAML.parse(yaml);
  } catch (error) {
    return { ok: false, errors: [`yaml: ${(error as Error).message}`] };
  }
  const parsed = parseProjectConfig(document);
  return parsed.ok ? { ...parsed, raw: document } : parsed;
};
