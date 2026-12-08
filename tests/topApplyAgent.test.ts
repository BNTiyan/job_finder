import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { POST as applyTopRoute } from "../src/app/api/apply-top/route";
import {
  executeTopApplyPlan,
  prepareTopApplyPlan,
  selectTopJobsForApply,
} from "../src/lib/topApplyAgent";
import { Job, ResumeData } from "../src/types";

const sampleResume: ResumeData = {
  skills: ["Python", "PyTorch", "Kubernetes", "TypeScript"],
  keywords: ["llm", "distributed systems"],
  rawText: "Senior ML Engineer with Python, PyTorch, Kubernetes, TypeScript, and LLM experience.",
};

const makeJob = (i: number, source: Job["source"] = "greenhouse"): Job => ({
  id: source === "greenhouse" ? `gh-acme-${i}` : `${source}-acme-${i}`,
  title: `ML Engineer ${i}`,
  company: "Acme AI",
  companyId: "acme",
  location: "San Francisco, CA",
  description: "Build Python and PyTorch systems on Kubernetes.",
  applyUrl: `https://example.com/jobs/${i}`,
  postedAt: "2026-12-07T10:00:00Z",
  source,
  jobType: "Full-time",
  matchScore: 60 + i,
});

test("selectTopJobsForApply ranks and caps at 10 unique jobs", () => {
  const jobs = Array.from({ length: 14 }, (_, i) => makeJob(i + 1));
  jobs.push(makeJob(14)); // duplicate
  const top = selectTopJobsForApply(jobs, 10);
  assert.equal(top.length, 10);
  assert.equal(top[0].id, "gh-acme-14");
  assert.equal(top[9].id, "gh-acme-5");
});

test("prepareTopApplyPlan inspects Greenhouse forms and drafts grounded answers", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      `<form id="application_form" action="/submit">
        <input type="hidden" name="authenticity_token" value="tok123" />
        <div class="custom_question">
          <label>Why are you interested in Acme AI?</label>
          <textarea name="job_application[answers][why]"></textarea>
        </div>
        <div class="custom_question">
          <label>Will you now or in the future require sponsorship?</label>
          <select name="job_application[answers][visa]">
            <option value="">Please select</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
      </form>`,
      { status: 200, headers: { "Content-Type": "text/html" } }
    );

  try {
    const jobs = [makeJob(1, "greenhouse"), makeJob(2, "workday")];
    const plan = await prepareTopApplyPlan(jobs, sampleResume, { firstName: "Ada" }, { useLlm: false });
    assert.equal(plan.length, 2);

    // Job 2 (score 62) ranks first and is Workday -> guided-open
    assert.equal(plan[0].rank, 1);
    assert.equal(plan[0].mode, "guided-open");

    // Job 1 (score 61) is Greenhouse -> auto-submit with inspected custom questions
    assert.equal(plan[1].rank, 2);
    assert.equal(plan[1].mode, "auto-submit");
    assert.equal(plan[1].whyFitSource, "resume-fallback");
    assert.match(plan[1].whyFit, /Python, PyTorch, Kubernetes/);
    assert.equal(plan[1].questions.length, 2);
    assert.equal(plan[1].questions[0].value, plan[1].whyFit);
    assert.equal(plan[1].questions[1].value, "yes");
  } finally {
    globalThis.fetch = saved;
  }
});

test("executeTopApplyPlan submits Greenhouse apps with resume and keeps non-Greenhouse guided", async () => {
  const saved = globalThis.fetch;
  let postedBody: FormData | null = null;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      postedBody = init.body as FormData;
      return new Response("OK", { status: 200 });
    }
    return new Response(
      `<form id="application_form" action="https://boards.greenhouse.io/submit">
        <input type="hidden" name="token" value="abc" />
      </form>`,
      { status: 200 }
    );
  };

  try {
    const results = await executeTopApplyPlan(
      [
        { job: makeJob(1, "greenhouse"), mode: "auto-submit", whyFit: "Fit note" },
        { job: makeJob(2, "lever"), mode: "guided-open", whyFit: "Fit note" },
      ],
      {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        phone: "555-0100",
        linkedin: "https://linkedin.com/in/ada",
        github: "https://github.com/ada",
        portfolio: "",
        location: "New York, NY",
      },
      { name: "ada.txt", type: "text/plain", base64: Buffer.from("resume").toString("base64") }
    );

    assert.equal(results[0].status, "submitted");
    assert.equal(results[1].status, "ready-to-open");
    assert.ok(postedBody);
    assert.equal((postedBody as FormData).get("job_application[email]"), "ada@example.com");
    assert.ok((postedBody as FormData).get("job_application[resume]"));
  } finally {
    globalThis.fetch = saved;
  }
});

test("POST /api/apply-top validates payloads cleanly", async () => {
  const badAction = await applyTopRoute(
    new NextRequest("http://localhost/api/apply-top", {
      method: "POST",
      body: JSON.stringify({ action: "unknown" }),
    })
  );
  assert.equal(badAction.status, 400);

  const missingProfile = await applyTopRoute(
    new NextRequest("http://localhost/api/apply-top", {
      method: "POST",
      body: JSON.stringify({
        action: "execute",
        items: [{ job: makeJob(1, "lever"), mode: "guided-open" }],
        profile: { firstName: "", lastName: "", email: "" },
      }),
    })
  );
  assert.equal(missingProfile.status, 400);
});
