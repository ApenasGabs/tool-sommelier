export type LinkKind = 'github' | 'instagram' | 'npm' | 'pypi';

export type SourceKind = LinkKind | 'web';

export interface DetectedLink {
  kind: LinkKind;
  url: string;
  /** owner/repo for github, package name for npm/pypi, shortcode for instagram */
  id: string;
}

export interface RepoRef {
  owner: string;
  name: string;
}

export type Confidence = 'high' | 'low';

export interface ResolvedRepo extends RepoRef {
  confidence: Confidence;
  via: string;
  /** Human-readable reasons explaining how the repository was identified. */
  evidence?: string[];
}

export interface RepoData {
  fullName: string;
  url: string;
  description: string | null;
  homepage: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  forks: number;
  openIssues: number;
  license: string | null;
  archived: boolean;
  isFork: boolean;
  createdAt: string;
  pushedAt: string;
  latestReleaseAt: string | null;
  contributors: number | null;
}

export interface Signal {
  key: string;
  points: number;
  max: number;
  note: string;
}

export interface HealthReport {
  score: number;
  signals: Signal[];
  hypeFlags: string[];
  abandoned: boolean;
}

export type FitLevel = 'high' | 'medium' | 'none';

export interface ProjectMatch {
  project: string;
  reasons: string[];
  score: number;
}

export interface FitReport {
  level: FitLevel;
  matches: ProjectMatch[];
  interests: string[];
}

export type VerdictLevel = 'green' | 'yellow' | 'red';

export interface Verdict {
  level: VerdictLevel;
  reasons: string[];
}

export interface ReadmeDigestData {
  title: string | null;
  intro: string | null;
  features: string[];
  gettingStarted: { section: string; steps: string[] } | null;
}

export interface Explanation {
  digest: ReadmeDigestData | null;
  /** Optional pt-BR summary written by the LLM from the README (only when enabled). */
  summary?: { what: string; how: string };
  /** Message copy only: repository description translated to the output locale (when there is no README intro). */
  description?: string;
  /** Message copy only: set when the shown excerpts were machine-translated (e.g. `mymemory`). */
  translatedBy?: string;
}

export interface ToolEvaluation {
  repo: RepoData;
  confidence: Confidence;
  via: string;
  evidence: string[];
  explanation: Explanation;
  health: HealthReport;
  fit: FitReport;
  verdict: Verdict;
}

export interface SourceInfo {
  kind: SourceKind;
  url: string;
  author?: string;
  caption?: string;
}

export interface PostOverview {
  /** Clean caption, OCR excerpt, or LLM summary describing what the post is about. */
  summary: string;
  /** Optional spoken excerpt from the video transcript when caption is short or missing. */
  transcriptExcerpt?: string;
  /** Set when synthesized by the LLM (already in pt-BR). */
  generatedByLlm?: boolean;
  /** Message copy only: set when the overview excerpts were machine-translated. */
  translatedBy?: string;
}

export interface EvaluationResult {
  input: string;
  source: SourceInfo;
  tools: ToolEvaluation[];
  /** Descriptive fallback when no GitHub tool could be identified. */
  postOverview?: PostOverview;
  warnings: string[];
  evaluatedAt: string;
  durationMs: number;
}

export interface ProfileProject {
  name: string;
  languages?: string[];
  topics?: string[];
  dependencies?: string[];
}

export interface Profile {
  interests?: string[];
  projects?: ProfileProject[];
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;
