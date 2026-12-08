import { NextRequest, NextResponse } from "next/server";
import { ResumeFilePayload, UserProfile } from "@/lib/applyService";
import {
  executeTopApplyPlan,
  prepareTopApplyPlan,
  TopApplyExecutionInput,
} from "@/lib/topApplyAgent";
import { Job, ResumeData } from "@/types";

export const dynamic = "force-dynamic";

function isValidResume(resume: unknown): resume is ResumeData {
  if (!resume || typeof resume !== "object" || Array.isArray(resume)) return false;
  const r = resume as ResumeData;
  return (
    typeof r.rawText === "string" &&
    r.rawText.length <= 50000 &&
    Array.isArray(r.skills) &&
    r.skills.length <= 300 &&
    r.skills.every((s) => typeof s === "string" && s.length <= 100)
  );
}

function isValidJob(job: unknown): job is Job {
  if (!job || typeof job !== "object" || Array.isArray(job)) return false;
  const j = job as Job;
  return (
    typeof j.id === "string" &&
    typeof j.title === "string" &&
    typeof j.company === "string" &&
    typeof j.applyUrl === "string" &&
    typeof j.source === "string"
  );
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected JSON payload." }, { status: 400 });
  }

  const action = body?.action;
  if (action !== "prepare" && action !== "execute") {
    return NextResponse.json(
      { error: "Invalid action. Expected 'prepare' or 'execute'." },
      { status: 400 }
    );
  }

  if (action === "prepare") {
    const jobs = body.jobs;
    const resume = body.resume;
    const profile = (body.profile as Partial<UserProfile> | undefined) ?? undefined;
    if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > 25 || !jobs.every(isValidJob)) {
      return NextResponse.json({ error: "Provide between 1 and 25 valid jobs." }, { status: 400 });
    }
    if (!isValidResume(resume)) {
      return NextResponse.json({ error: "Valid parsed resume data is required." }, { status: 400 });
    }
    const items = await prepareTopApplyPlan(jobs, resume, profile, {
      useLlm: body.useLlm !== false,
      inspectForms: body.inspectForms !== false,
      limit: 10,
    });
    return NextResponse.json({ items });
  }

  // action === "execute"
  const items = body.items as TopApplyExecutionInput[] | undefined;
  const profile = body.profile as UserProfile | undefined;
  const resumeFile = body.resumeFile as ResumeFilePayload | undefined;

  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 10 ||
    !items.every((i) => i && isValidJob(i.job) && (i.mode === "auto-submit" || i.mode === "guided-open"))
  ) {
    return NextResponse.json({ error: "Provide between 1 and 10 approved application items." }, { status: 400 });
  }

  if (!profile || !profile.firstName?.trim() || !profile.lastName?.trim() || !profile.email?.trim()) {
    return NextResponse.json(
      { error: "Complete First Name, Last Name, and Email in Quick Apply Profile first." },
      { status: 400 }
    );
  }

  if (resumeFile && (typeof resumeFile.base64 !== "string" || resumeFile.base64.length > 5_500_000)) {
    return NextResponse.json({ error: "Attached resume file exceeds size limit." }, { status: 400 });
  }

  const results = await executeTopApplyPlan(items, profile, resumeFile);
  const summary = {
    total: results.length,
    submitted: results.filter((r) => r.status === "submitted").length,
    failed: results.filter((r) => r.status === "failed").length,
    readyToOpen: results.filter((r) => r.status === "ready-to-open").length,
  };

  return NextResponse.json({ results, summary });
}
