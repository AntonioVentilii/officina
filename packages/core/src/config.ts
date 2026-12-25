import { parseDocument } from 'yaml';
import { z } from 'zod';
import type { GuardPaths } from './guards';
import { compileLaneMatcher, fromRoot, type Lane, type LaneMatcher } from './lanes';
import { APPROVER_ROLES } from './roles';

/** The board's three looks, the default first. A member's own pick wins over the project's default. */
export const BOARD_LOOKS = ['fucina', 'modernista', 'tecnica'] as const;

/** The look a project's board has when its config names none. */
export const DEFAULT_BOARD_LOOK: (typeof BOARD_LOOKS)[number] = 'fucina';
export type BoardLook = (typeof BOARD_LOOKS)[number];

/** What merging into a project's default branch deploys. */
const RELEASE_ON_MERGE = ['production', 'staging', 'nothing'] as const;

/** Where a project keeps the agent docs the code standard asks for, unless its config says otherwise. */
export const DEFAULT_STANDARDS_DIR = 'docs/ai';

/**
 * The pages the agent docs folder holds unless a project lists its own: an index, the governance
 * and meta-update map, the folder taxonomy, the patterns in use, the catalog of shared code, how
 * tests are written, and the pull request conventions.
 */
export const DEFAULT_STANDARDS_PAGES = [
  'README.md',
  'governance.md',
  'structure.md',
  'patterns.md',
  'reusability.md',
  'testing.md',
  'pr-and-ci.md'
] as const;

/** A path inside the repository: relative, without `..`, so it cannot point outside it. */
const repoPath = z
  .string()
  .min(1)
  .refine(
    (path) => !path.startsWith('/') && !path.split('/').includes('..'),
    'must be a relative path inside the repository'
  );

const markdownPage = repoPath.refine((path) => path.endsWith('.md'), 'must be a Markdown page');

const requirementSchema = z.union([
  z.strictObject({ role: z.enum(APPROVER_ROLES) }),
  z.strictObject({ domain: z.string().min(1), when: z.literal('user_visible').optional() }),
  z.strictObject({ requester: z.literal(true) })
]);

/** A gate's policy in a lane, left out to keep the default. */
const policySchema = z.array(requirementSchema).optional();

const laneSchema = z.strictObject({
  /** Ignored for `standard`, which is whatever is neither red nor green. */
  paths: z.array(z.string().min(1)).optional(),
  agents_build: z.boolean().optional(),
  wip: z.number().int().positive().optional(),
  diff_lines: z.number().int().positive().optional(),
  budget_usd: z.number().positive().optional(),
  fix_rounds: z.number().int().nonnegative().optional(),
  /** Green only: a result skips a person's check when nothing about it calls for one. */
  auto_verify: z.boolean().optional(),
  approvals: z.strictObject({ spec_review: policySchema, verifying: policySchema }).optional()
});

const projectConfigSchema = z
  .strictObject({
    version: z.literal(1),
    docs: z.strictObject({
      /** What every agent reads first. A path from the repository root, like every other doc. */
      entry: markdownPage,
      spec_template: z.string().min(1).optional(),
      spec_dir: z.string().min(1).optional(),
      pr_template: z.string().min(1).optional(),
      /** The folder of agent docs every project must hold; `docs/ai` unless set. */
      standards: repoPath.optional(),
      /** The pages that folder must hold, relative to it. Left out, the default set. */
      pages: z.array(markdownPage).min(1).optional(),
      /**
       * Path glob of new files to the catalog page, relative to the docs folder, that must list them:
       * a file added under the glob without the page changing is a finding the builder must address.
       */
      catalogs: z.record(z.string().min(1), markdownPage).optional()
    }),
    /**
     * Accepted, not used yet: nothing reads it, and the schema refuses unknown keys, so it stays for
     * a config that already sets it to keep parsing.
     */
    setup: z.array(z.string().min(1)).optional(),
    intake: z
      .strictObject({
        /** An agent asks the requester follow-up questions before triage. On unless turned off. */
        interview: z.boolean().optional()
      })
      .optional(),
    verify: z.array(z.string().min(1)).optional(),
    guards: z
      .strictObject({
        /** Files whose content is confidential: agents never quote it outside (section 13). */
        confidential: z.array(z.string().min(1)).optional(),
        /** Words that mark a request as about confidential content, e.g. `investor`. */
        confidential_terms: z.array(z.string().trim().min(2)).optional(),
        /** Files that publish, deploy or open access: changing one needs the owner. */
        publishing: z.array(z.string().min(1)).optional()
      })
      .optional(),
    approvals: z
      .strictObject({
        /**
         * Whether the requester's own approval meets a role or domain requirement and the
         * maintainer floor at their task's gates. Left out, it does; set to false, someone else
         * must, unless nobody else can.
         */
        self_approval: z.boolean().optional()
      })
      .optional(),
    release: z
      .strictObject({
        /** What merging into the default branch deploys. Left out, it is taken to be production. */
        on_merge: z.enum(RELEASE_ON_MERGE).optional()
      })
      .optional(),
    pull_request: z
      .strictObject({
        /** Regular expression every pull request title must match, e.g. the repo's commit convention. */
        title_pattern: z
          .string()
          .min(1)
          .refine((pattern) => {
            try {
              new RegExp(pattern);
              return true;
            } catch {
              return false;
            }
          }, 'must be a valid regular expression')
          .optional(),
        /**
         * Once a result is verified (or auto-verified), turn on GitHub's auto-merge so the branch
         * rules decide when it lands. Left out, it is off and a person merges on GitHub.
         */
        auto_merge: z.boolean().optional(),
        /**
         * Once Officina opens a pull request, ask Copilot to review it as the member who requested
         * the task, with their own GitHub account: the GitHub App has no Copilot seat, so a branch
         * rule that asks for Copilot's review does not start it on the App's pull requests. Left
         * out, it is off.
         */
        copilot_review: z.boolean().optional(),
        /**
         * GitHub accounts of review bots the repository runs (CodeRabbit, a Claude action and the
         * like) whose comments on the pull request and review overviews reach the builder. Bots
         * that comment on the code count without being listed; Copilot's verdict is always read.
         */
        review_bots: z.array(z.string().min(1)).optional()
      })
      .optional(),
    runtime: z
      .strictObject({
        /** Extra hosts agent sandboxes may reach beyond package registries, e.g. a private registry. */
        allowed_hosts: z.array(z.string().min(1)).optional()
      })
      .optional(),
    models: z
      .strictObject({
        /**
         * Path globs where a change is hard enough that the steps whose work grows with it (spec,
         * build, onboarding, both reviews) run on the strongest model, e.g. the project's own state
         * machine. Red paths and guarded tasks already do.
         */
        strong_paths: z.array(z.string().min(1)).optional()
      })
      .optional(),
    board: z
      .strictObject({
        /** The look members see until they pick their own. Left out, it is fucina. */
        look: z.enum(BOARD_LOOKS).optional()
      })
      .optional(),
    lanes: z
      .strictObject({
        red: laneSchema.optional(),
        standard: laneSchema.optional(),
        green: laneSchema.optional()
      })
      .optional()
  })
  .refine((raw) => !raw.lanes?.red?.auto_verify && !raw.lanes?.standard?.auto_verify, {
    message: 'auto_verify is only allowed in the green lane',
    path: ['lanes']
  });

export type Requirement = z.infer<typeof requirementSchema>;
export type Policy = readonly Requirement[];
/** The stages where people approve: the spec, then the result. */
export const GATES = ['spec_review', 'verifying'] as const;
export type Gate = (typeof GATES)[number];
export const isGate = (stage: string): stage is Gate =>
  (GATES as readonly string[]).includes(stage);
export type ReleaseOnMerge = (typeof RELEASE_ON_MERGE)[number];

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

type RawLane = z.infer<typeof laneSchema>;

const normalizeLane = (lane: Lane, raw: RawLane | undefined): LaneSettings => {
  const defaults = LANE_DEFAULTS[lane];
  return {
    paths: lane === 'standard' ? [] : (raw?.paths ?? []).map(fromRoot),
    // Red is the lane where agents never build; config cannot switch that off.
    agentsBuild: lane === 'red' ? false : (raw?.agents_build ?? defaults.agentsBuild),
    wip: raw?.wip ?? defaults.wip,
    diffLines: raw?.diff_lines ?? defaults.diffLines,
    budgetUsd: raw?.budget_usd ?? defaults.budgetUsd,
    fixRounds: raw?.fix_rounds ?? defaults.fixRounds,
    autoVerify: lane === 'green' && (raw?.auto_verify ?? defaults.autoVerify),
    approvals: {
      spec_review: raw?.approvals?.spec_review ?? DEFAULT_POLICY,
      verifying: raw?.approvals?.verifying ?? DEFAULT_POLICY
    }
  };
};

type RawDocs = z.infer<typeof projectConfigSchema>['docs'];

const normalizeStandards = (raw: RawDocs): StandardsDocs => {
  const dir = (raw.standards ?? DEFAULT_STANDARDS_DIR).replace(/\/+$/, '');
  const inDir = (page: string) => `${dir}/${page}`;
  return {
    dir,
    pages: (raw.pages ?? DEFAULT_STANDARDS_PAGES).map(inDir),
    catalogs: Object.entries(raw.catalogs ?? {}).map(([pattern, page]) => ({
      pattern: fromRoot(pattern),
      page: inDir(page)
    }))
  };
};

export type ConfigResult =
  | { readonly ok: true; readonly config: ProjectConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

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
  const lanes = {
    green: normalizeLane('green', raw.lanes?.green),
    standard: normalizeLane('standard', raw.lanes?.standard),
    red: normalizeLane('red', raw.lanes?.red)
  };
  return {
    ok: true,
    config: {
      docs: {
        entry: raw.docs.entry,
        specTemplate: raw.docs.spec_template ?? null,
        specDir: raw.docs.spec_dir ?? null,
        prTemplate: raw.docs.pr_template ?? null,
        standards: normalizeStandards(raw.docs)
      },
      intake: { interview: raw.intake?.interview ?? true },
      verify: raw.verify ?? [],
      approvals: { selfApproval: raw.approvals?.self_approval ?? true },
      guards: {
        confidential: (raw.guards?.confidential ?? []).map(fromRoot),
        confidentialTerms: raw.guards?.confidential_terms ?? [],
        publishing: (raw.guards?.publishing ?? []).map(fromRoot)
      },
      release: { onMerge: raw.release?.on_merge ?? 'production' },
      runtime: { allowedHosts: raw.runtime?.allowed_hosts ?? [] },
      pullRequest: {
        titlePattern: raw.pull_request?.title_pattern ?? null,
        autoMerge: raw.pull_request?.auto_merge ?? false,
        copilotReview: raw.pull_request?.copilot_review ?? false,
        reviewBots: raw.pull_request?.review_bots ?? []
      },
      models: { strongPaths: (raw.models?.strong_paths ?? []).map(fromRoot) },
      board: { look: raw.board?.look ?? DEFAULT_BOARD_LOOK },
      lanes,
      laneMatcher: compileLaneMatcher({ red: lanes.red.paths, green: lanes.green.paths })
    }
  };
};

/** The keys a section holds twice, by line: a parser keeps the last one and drops the others. */
const repeatedKeys = (yaml: string): string[] =>
  parseDocument(yaml)
    .errors.filter((error) => error.code === 'DUPLICATE_KEY')
    .map(
      (error) => `yaml: line ${error.linePos?.[0].line}: this key is already in the same section`
    );

export const parseProjectConfigYaml = (yaml: string): ConfigResult => {
  try {
    const document: unknown = Bun.YAML.parse(yaml);
    const repeated = repeatedKeys(yaml);
    return repeated.length ? { ok: false, errors: repeated } : parseProjectConfig(document);
  } catch (error) {
    return { ok: false, errors: [`yaml: ${(error as Error).message}`] };
  }
};
