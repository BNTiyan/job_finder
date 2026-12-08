import { Job, ResumeData } from "@/types";
import { generateFitAnswer } from "./localLlm";
import {
  applyToGreenhouse,
  inspectGreenhouseForm,
  ResumeFilePayload,
  UserProfile,
} from "./applyService";

export type AgentExecutionMode = "auto-submit" | "guided-open";

export interface AgentQuestionDraft {
  name: string;
  label: string;
  kind: "text" | "textarea" | "select";
  options?: string[];
  value: string;
}

export interface TopApplyPlanItem {
  rank: number;
  job: Job;
  mode: AgentExecutionMode;
  whyFit: string;
  whyFitSource: "local-llm" | "resume-fallback";
  matchedSkills: string[];
  questions: AgentQuestionDraft[];
  notes?: string;
}

export interface TopApplyExecutionInput {
  job: Job;
  mode: AgentExecutionMode;
  whyFit?: string;
  customAnswers?: Record<string, string>;
}

export interface TopApplyExecutionResult {
  jobId: string;
  company: string;
  title: string;
  mode: AgentExecutionMode;
  status: "submitted" | "failed" | "ready-to-open";
  message: string;
  applyUrl: string;
}

const FIT_QUESTION_PATTERN = /\b(why|fit|interest|interested|about yourself|cover letter|motivation)\b/i;

/** Select up to `limit` unique highest-scoring jobs for the Top-10 Auto-Apply agent. */
export function selectTopJobsForApply(jobs: Job[], limit = 10): Job[] {
  const capped = Math.max(1, Math.min(limit, 10));
  const seen = new Set<string>();
  const unique: Job[] = [];
  const sorted = [...jobs].sort(
    (a, b) =>
      (b.matchScore ?? 0) - (a.matchScore ?? 0) ||
      (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0)
  );
  for (const job of sorted) {
    if (!job?.id || seen.has(job.id)) continue;
    seen.add(job.id);
    unique.push(job);
    if (unique.length >= capped) break;
  }
  return unique;
}

/** Extract resume skills/keywords that explicitly appear in the job title or description. */
export function extractMatchedSkills(job: Job, resume: ResumeData): string[] {
  const haystack = `${job.title} ${job.description}`.toLowerCase();
  const candidates = [...(resume.skills ?? []), ...(resume.keywords ?? [])];
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const skill = raw.trim();
    const key = skill.toLowerCase();
    if (!skill || seen.has(key)) continue;
    if (haystack.includes(key)) {
      seen.add(key);
      matched.push(skill);
      if (matched.length >= 6) break;
    }
  }
  return matched;
}

/** Deterministic, strictly resume-grounded fallback note when the local LLM is unavailable. */
export function buildFallbackFitAnswer(
  job: Job,
  resume: ResumeData,
  matchedSkills = extractMatchedSkills(job, resume)
): string {
  const cited = matchedSkills.length > 0 ? matchedSkills : (resume.skills ?? []).slice(0, 4);
  const jobContext = `${job.title} ${job.description}`.toLowerCase();
  const resumeText = resume.rawText ?? "";
  const evidence: string[] = [];
  if (/\b(agent|llm|platform|sdk|infrastructure)\b/.test(jobContext) && /fannie mae/i.test(resumeText)) {
    evidence.push("At Fannie Mae, I built production LLM agent infrastructure on AWS Bedrock and an internal Agent SDK adopted by 5+ engineering teams.");
  }
  if (/\b(platform|sdk|developer|agent|rag)\b/.test(jobContext) && /rivian/i.test(resumeText)) {
    evidence.push("At Rivian, I shipped a self-service agent platform that reduced team ramp-up time by about 40%.");
  }
  if (/\b(ml|machine learning|mlops|model|training|feature pipeline)\b/.test(jobContext) && /robert bosch/i.test(resumeText)) {
    evidence.push("At Robert Bosch, I automated ML delivery workflows and cut release cycles from 3 days to 4 hours.");
  }
  if (/\b(computer vision|automotive|adas|multimodal|validation)\b/.test(jobContext) && /continental automotive/i.test(resumeText)) {
    evidence.push("At Continental Automotive, I built a reusable ADAS validation platform that reduced manual validation effort by 60–70%.");
  }
  const experience = evidence.slice(0, 2).join(" ");
  if (cited.length > 0) {
    return `I am excited to apply for the ${job.title} role at ${job.company}. My background includes hands-on experience with ${cited.join(", ")}, which aligns closely with the technical requirements of this position. ${experience} I look forward to contributing these skills to the team.`;
  }
  return `I am excited to apply for the ${job.title} role at ${job.company}. ${experience} I look forward to bringing relevant experience from my background to this position.`;
}

async function draftWhyFitAnswer(
  job: Job,
  resume: ResumeData,
  matchedSkills: string[],
  useLlm: boolean
): Promise<{ text: string; source: "local-llm" | "resume-fallback" }> {
  if (useLlm && process.env.VERCEL !== "1" && resume.rawText?.trim()) {
    try {
      const text = await generateFitAnswer({
        jobTitle: job.title,
        jobDescription: job.description,
        companyName: job.company,
        resumeText: resume.rawText,
      });
      if (text.trim()) return { text: text.trim(), source: "local-llm" };
    } catch {
      // Fall back to deterministic resume-grounded summary when local LLM is offline.
    }
  }
  return {
    text: buildFallbackFitAnswer(job, resume, matchedSkills),
    source: "resume-fallback",
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}

/**
 * Prepare a reviewable Top-10 application plan:
 * - Ranks top 10 matches
 * - Drafts tailored resume-backed "Why I'm a good fit" answers (local LLM or deterministic fallback)
 * - Inspects Greenhouse forms so custom questions can be reviewed before submitting
 */
export async function prepareTopApplyPlan(
  jobs: Job[],
  resume: ResumeData,
  profile?: Partial<UserProfile>,
  options?: { useLlm?: boolean; inspectForms?: boolean; limit?: number }
): Promise<TopApplyPlanItem[]> {
  const topJobs = selectTopJobsForApply(jobs, options?.limit ?? 10);
  const useLlm = options?.useLlm ?? true;
  const inspectForms = options?.inspectForms ?? true;

  return mapWithConcurrency(topJobs, 3, async (job, index) => {
    const matchedSkills = extractMatchedSkills(job, resume);
    let mode: AgentExecutionMode = job.source === "greenhouse" ? "auto-submit" : "guided-open";
    const { text: whyFit, source: whyFitSource } = await draftWhyFitAnswer(
      job,
      resume,
      matchedSkills,
      useLlm
    );

    let questions: AgentQuestionDraft[] = [];
    let notes: string | undefined;

    if (mode === "auto-submit" && inspectForms) {
      const inspected = await inspectGreenhouseForm(job, profile);
      if (inspected.ok) {
        questions = inspected.questions.map((q) => ({
          name: q.name,
          label: q.label,
          kind: q.kind,
          options: q.options,
          value:
            q.kind === "textarea" && FIT_QUESTION_PATTERN.test(q.label)
              ? whyFit
              : q.suggestedAnswer,
        }));
      } else {
        notes = inspected.message;
        mode = "guided-open";
      }
    } else if (mode === "guided-open") {
      notes = `Direct API submission is unavailable for ${job.source}. Ready to open with Magic Fill & copied fit answer.`;
    }

    return {
      rank: index + 1,
      job,
      mode,
      whyFit,
      whyFitSource,
      matchedSkills,
      questions,
      notes,
    };
  });
}

/**
 * Execute the user-approved Top-10 applications:
 * - Submits Greenhouse applications directly with custom answers & optional resume file
 * - Returns guided-open status for non-Greenhouse boards (no simulated fake submissions)
 */
export async function executeTopApplyPlan(
  items: TopApplyExecutionInput[],
  profile: UserProfile,
  resumeFile?: ResumeFilePayload
): Promise<TopApplyExecutionResult[]> {
  const approved = items.slice(0, 10);
  return mapWithConcurrency(approved, 2, async (item) => {
    if (item.mode === "auto-submit" && item.job.source === "greenhouse") {
      const res = await applyToGreenhouse(item.job, profile, {
        customAnswers: item.customAnswers,
        whyFit: item.whyFit,
        resumeFile,
      });
      return {
        jobId: item.job.id,
        company: item.job.company,
        title: item.job.title,
        mode: item.mode,
        status: res.success ? "submitted" : "failed",
        message: res.message,
        applyUrl: item.job.applyUrl,
      };
    }

    return {
      jobId: item.job.id,
      company: item.job.company,
      title: item.job.title,
      mode: "guided-open",
      status: "ready-to-open",
      message: "Prepared tailored fit answer and profile. Complete submission in the opened tab.",
      applyUrl: item.job.applyUrl,
    };
  });
}
