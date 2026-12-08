import { Job } from "@/types";
import { getAnswerForQuestion } from "@/data/applicationAnswers";
import * as cheerio from "cheerio";

export interface UserProfile {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  linkedin: string;
  github: string;
  portfolio: string;
  location: string;
  gender?: string;
  race?: string;
  resumeUrl?: string;
}

export interface ResumeFilePayload {
  name: string;
  type: string;
  base64: string;
}

export interface InspectedQuestion {
  name: string;
  label: string;
  kind: "text" | "textarea" | "select";
  options?: string[];
  suggestedAnswer: string;
}

export interface GreenhouseFormInspection {
  ok: boolean;
  submitUrl?: string;
  hiddenFields?: Record<string, string>;
  questions: InspectedQuestion[];
  message?: string;
}

export interface GreenhouseApplyOptions {
  customAnswers?: Record<string, string>;
  whyFit?: string;
  resumeFile?: ResumeFilePayload;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const FIT_QUESTION_PATTERN = /\b(why|fit|interest|interested|about yourself|cover letter|motivation)\b/i;

export function resolveGreenhouseFormUrl(job: Job): string {
  if (job.id.startsWith("gh-")) {
    const [, companyId, ...jobIdParts] = job.id.split("-");
    const jobId = jobIdParts.join("-");
    if (companyId && jobId) {
      return `https://boards.greenhouse.io/embed/job_app?for=${companyId}&token=${jobId}`;
    }
  }
  return job.applyUrl;
}

function pickSelectOption(
  options: Array<{ value: string; text: string }>,
  preferred: string | string[]
): string {
  const targets = Array.isArray(preferred) ? preferred : [preferred];
  for (const target of targets) {
    const match = options.find((opt) =>
      opt.text.toLowerCase().includes(target.toLowerCase())
    );
    if (match) return match.value || match.text;
  }
  if (options.length > 1) {
    return options[1].value || options[1].text;
  }
  return options[0]?.value || options[0]?.text || "";
}

/** Fetch and inspect a Greenhouse application form without submitting it. */
export async function inspectGreenhouseForm(
  job: Job,
  profile?: Partial<UserProfile>
): Promise<GreenhouseFormInspection> {
  try {
    const fetchUrl = resolveGreenhouseFormUrl(job);
    const response = await fetch(fetchUrl, {
      headers: { "User-Agent": BROWSER_UA },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      return {
        ok: false,
        questions: [],
        message: `Failed to access application page (HTTP ${response.status}).`,
      };
    }

    const html = await response.text();
    const finalHost = new URL(response.url || fetchUrl).hostname;
    if (finalHost === "job-boards.greenhouse.io" || /recaptcha|captcha/i.test(html)) {
      return {
        ok: false,
        questions: [],
        message: "This Greenhouse application uses an interactive form or CAPTCHA. Open the posting and complete it in your browser.",
      };
    }
    const $ = cheerio.load(html);
    const form = $("form#application_form, form#application-form");
    if (!form.length) {
      return {
        ok: false,
        questions: [],
        message: "Greenhouse's application form is not available for automatic inspection. Open the posting and complete it in your browser.",
      };
    }

    const submitUrl = form.attr("action");
    if (!submitUrl) {
      return {
        ok: false,
        questions: [],
        message: "Could not find the form submission URL.",
      };
    }

    const hiddenFields: Record<string, string> = {};
    $("input[type='hidden']").each((_, el) => {
      const name = $(el).attr("name");
      const val = $(el).val();
      if (name && val) hiddenFields[name] = val.toString();
    });

    const questions: InspectedQuestion[] = [];
    $(".custom_question").each((_, el) => {
      const label = $(el).find("label").text().trim();
      const input = $(el).find("input[type='text'], select, textarea").first();
      const name = input.attr("name");
      if (!name || !label || !input.length) return;

      const tag = input[0].tagName?.toLowerCase();
      const answerOrAnswers = getAnswerForQuestion(label, profile);

      if (tag === "select") {
        const optionList = $(el)
          .find("option")
          .toArray()
          .map((opt) => ({
            value: $(opt).attr("value") || "",
            text: $(opt).text().trim(),
          }));
        questions.push({
          name,
          label,
          kind: "select",
          options: optionList.map((o) => o.text).filter(Boolean),
          suggestedAnswer: pickSelectOption(optionList, answerOrAnswers),
        });
      } else {
        const suggested = Array.isArray(answerOrAnswers)
          ? answerOrAnswers[0]
          : answerOrAnswers;
        questions.push({
          name,
          label,
          kind: tag === "textarea" ? "textarea" : "text",
          suggestedAnswer: suggested,
        });
      }
    });

    return { ok: true, submitUrl, hiddenFields, questions };
  } catch (error) {
    console.error(`Greenhouse inspection failed for ${job.id}:`, error);
    return {
      ok: false,
      questions: [],
      message: "Could not inspect Greenhouse application form.",
    };
  }
}

export async function applyToGreenhouse(
  job: Job,
  profile: UserProfile,
  options?: GreenhouseApplyOptions
) {
  console.log(`[Auto-Apply] Submitting application to Greenhouse: ${job.company} - ${job.title}...`);
  try {
    const inspected = await inspectGreenhouseForm(job, profile);
    if (!inspected.ok || !inspected.submitUrl) {
      return {
        success: false,
        message: inspected.message || "Failed to access company application page.",
      };
    }

    const formData = new FormData();
    for (const [name, val] of Object.entries(inspected.hiddenFields ?? {})) {
      formData.append(name, val);
    }

    formData.append("job_application[first_name]", profile.firstName);
    formData.append("job_application[last_name]", profile.lastName);
    formData.append("job_application[email]", profile.email);
    formData.append("job_application[phone]", profile.phone || "");
    if (profile.location) formData.append("job_application[location]", profile.location);

    if (profile.linkedin) formData.append("job_application[answers][LinkedIn]", profile.linkedin);
    if (profile.github) formData.append("job_application[answers][GitHub]", profile.github);
    if (profile.portfolio) formData.append("job_application[answers][Portfolio]", profile.portfolio);

    if (options?.resumeFile?.base64) {
      const buffer = Buffer.from(options.resumeFile.base64, "base64");
      const blob = new Blob([buffer], {
        type: options.resumeFile.type || "application/pdf",
      });
      formData.append("job_application[resume]", blob, options.resumeFile.name || "resume.pdf");
    }

    for (const q of inspected.questions) {
      const override = options?.customAnswers?.[q.name];
      const useWhyFit =
        !override &&
        options?.whyFit &&
        q.kind === "textarea" &&
        FIT_QUESTION_PATTERN.test(q.label);
      const value = override ?? (useWhyFit ? options!.whyFit! : q.suggestedAnswer);
      formData.append(q.name, value);
    }

    const targetUrl = inspected.submitUrl.startsWith("http")
      ? inspected.submitUrl
      : `https://boards.greenhouse.io${inspected.submitUrl}`;

    const submitResponse = await fetch(targetUrl, {
      method: "POST",
      body: formData,
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(20_000),
    });

    if (submitResponse.ok) {
      return { success: true, message: "Successfully submitted application payload!" };
    }
    return {
      success: false,
      message: `Submission rejected by server (Status ${submitResponse.status}). Bot protections or required fields may be active.`,
    };
  } catch (err) {
    console.error(err);
    return { success: false, message: "An error occurred while building the submission payload." };
  }
}

export async function applyToLever(job: Job, _profile: UserProfile) {
  console.log(`[Auto-Apply] Lever direct POST unavailable for ${job.company} - ${job.title}`);
  return {
    success: false,
    message: "Lever requires browser submission. Open the application page and use Magic Fill.",
  };
}
