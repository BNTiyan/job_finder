"use client";

import { useState } from "react";
import { Job, ResumeData } from "@/types";
import { useProfile } from "@/context/ProfileContext";
import { UploadedResumeFile } from "./ResumeUpload";
import type {
  TopApplyExecutionResult,
  TopApplyPlanItem,
} from "@/lib/topApplyAgent";

interface Props {
  jobs: Job[];
  resumeData: ResumeData | null;
  resumeFile: UploadedResumeFile | null;
}

export default function TopApplyAgent({ jobs, resumeData, resumeFile }: Props) {
  const { profile, isProfileComplete } = useProfile();
  const [open, setOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<TopApplyPlanItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, TopApplyExecutionResult>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!resumeData || jobs.length === 0) return null;

  const topJobs = jobs.slice(0, 10);
  const strongCount = topJobs.filter((j) => (j.matchScore ?? 0) >= 70).length;
  const greenhouseCount = topJobs.filter((j) => j.source === "greenhouse").length;

  async function launchAgent() {
    setOpen(true);
    setPreparing(true);
    setError(null);
    setResults({});
    try {
      const res = await fetch("/api/apply-top", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prepare",
          jobs: topJobs,
          resume: resumeData,
          profile,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to prepare Top-10 plan.");
      const items: TopApplyPlanItem[] = data.items ?? [];
      setPlan(items);
      setSelectedIds(new Set(items.map((item) => item.job.id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to prepare applications.");
    } finally {
      setPreparing(false);
    }
  }

  function toggleSelected(jobId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  }

  function updateWhyFit(jobId: string, value: string) {
    setPlan((prev) =>
      prev.map((item) => (item.job.id === jobId ? { ...item, whyFit: value } : item))
    );
  }

  function updateQuestion(jobId: string, name: string, value: string) {
    setPlan((prev) =>
      prev.map((item) =>
        item.job.id === jobId
          ? {
              ...item,
              questions: item.questions.map((q) => (q.name === name ? { ...q, value } : q)),
            }
          : item
      )
    );
  }

  async function runAgent() {
    if (!isProfileComplete) {
      setError("Complete First Name, Last Name, and Email in the Auto-Fill Profile tab on the right first.");
      return;
    }
    const approved = plan.filter((item) => selectedIds.has(item.job.id));
    if (approved.length === 0) {
      setError("Select at least one job to process.");
      return;
    }

    setExecuting(true);
    setError(null);
    try {
      const res = await fetch("/api/apply-top", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute",
          profile,
          resumeFile: resumeFile ?? undefined,
          items: approved.map((item) => ({
            job: item.job,
            mode: item.mode,
            whyFit: item.whyFit,
            customAnswers: Object.fromEntries(item.questions.map((q) => [q.name, q.value])),
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Agent execution failed.");
      const nextMap: Record<string, TopApplyExecutionResult> = {};
      for (const r of (data.results ?? []) as TopApplyExecutionResult[]) {
        nextMap[r.jobId] = r;
      }
      setResults(nextMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Agent execution failed.");
    } finally {
      setExecuting(false);
    }
  }

  async function copyFitAnswer(jobId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(jobId);
      setTimeout(() => setCopiedId((curr) => (curr === jobId ? null : curr)), 2000);
    } catch {
      // Clipboard may be blocked in non-HTTPS contexts.
    }
  }

  function downloadTailoredResume(item: TopApplyPlanItem) {
    const activeResume = resumeData;
    if (!activeResume) return;
    const sourceText = activeResume.rawText?.trim();
    if (!sourceText) {
      setError("This resume has no extractable text to tailor. Re-upload a text-based PDF, DOCX, or TXT file.");
      return;
    }

    const highlights = item.matchedSkills.length > 0
      ? item.matchedSkills
      : activeResume.skills.slice(0, 6);
    const tailoredText = [
      `TARGET ROLE: ${item.job.title} at ${item.job.company}`,
      highlights.length > 0 ? `RELEVANT SKILLS: ${highlights.join(" · ")}` : "",
      "",
      "RESUME (original extracted content)",
      "",
      sourceText,
    ].filter(Boolean).join("\n");
    const blob = new Blob([tailoredText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const safeName = `${item.job.company}-${item.job.title}`
      .replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
    anchor.href = url;
    anchor.download = `${safeName || "tailored-resume"}.txt`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  const readyToOpenList = Object.values(results).filter(
    (r) => r.status === "ready-to-open" || r.status === "failed"
  );

  return (
    <>
      {/* Banner */}
      <div className="mb-6 p-5 bg-gradient-to-r from-indigo-50 via-blue-50 to-emerald-50 border border-indigo-200 rounded-xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-indigo-950 font-bold text-lg flex items-center gap-2">
            <span>🤖</span> Top-{topJobs.length} Auto-Apply Agent Ready
          </h3>
          <p className="text-indigo-800 text-sm mt-1">
            {strongCount > 0 ? `${strongCount} strong matches (70%+) · ` : ""}
            {greenhouseCount} Greenhouse direct auto-submit · {topJobs.length - greenhouseCount} guided Magic Fill.
          </p>
        </div>
        <button
          onClick={launchAgent}
          className="whitespace-nowrap px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold rounded-lg shadow-md hover:shadow-lg transition-all active:scale-95"
        >
          Launch Top-{topJobs.length} Agent
        </button>
      </div>

      {/* Agent Review Modal */}
      {open && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            {/* Header */}
            <div className="px-6 py-4 border-b flex items-center justify-between bg-gray-50">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  🤖 Top-{topJobs.length} Auto-Apply Agent
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Review drafted answers before submitting Greenhouse apps or opening guided tabs. External ATS forms may ask you to upload the master resume there.
                  {resumeFile ? ` Master resume attached: ${resumeFile.name}` : " Upload your master resume to attach it to applications."}
                </p>
              </div>
              <button
                onClick={() => setOpen(false)}
                className="text-gray-400 hover:text-gray-700 text-xl font-bold px-2"
                aria-label="Close agent modal"
              >
                ×
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {!isProfileComplete && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Your <strong>Auto-Fill Profile</strong> (tab on the right edge) needs First Name, Last Name, and Email before submitting.
                </div>
              )}

              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                  {error}
                </div>
              )}

              {preparing ? (
                <div className="py-12 text-center">
                  <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                  <p className="text-sm text-gray-600">
                    Ranking top {topJobs.length} matches, inspecting forms, and drafting tailored answers...
                  </p>
                </div>
              ) : (
                plan.map((item) => {
                  const res = results[item.job.id];
                  const checked = selectedIds.has(item.job.id);
                  return (
                    <div
                      key={item.job.id}
                      className={`border rounded-xl p-4 transition-colors ${
                        checked ? "border-indigo-200 bg-white" : "border-gray-200 bg-gray-50 opacity-70"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelected(item.job.id)}
                            className="mt-1 w-4 h-4 text-indigo-600 rounded"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-gray-400">#{item.rank}</span>
                              <span className="font-semibold text-gray-900 text-sm">{item.job.title}</span>
                              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                                {item.job.matchScore ?? 0}% match
                              </span>
                              <span
                                className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                                  item.mode === "auto-submit"
                                    ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                                    : "bg-gray-100 text-gray-700 border-gray-200"
                                }`}
                              >
                                {item.mode === "auto-submit"
                                  ? "Greenhouse Auto-Submit"
                                  : `${item.job.source} · Guided + Magic Fill`}
                              </span>
                            </div>
                            <p className="text-xs text-blue-600 mt-0.5">
                              {item.job.company} · {item.job.location}
                            </p>
                          </div>
                        </label>

                        {res && (
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-full whitespace-nowrap ${
                              res.status === "submitted"
                                ? "bg-green-100 text-green-800"
                                : res.status === "failed"
                                ? "bg-red-100 text-red-700"
                                : "bg-blue-100 text-blue-800"
                            }`}
                          >
                            {res.status === "submitted"
                              ? "✅ Submitted"
                              : res.status === "failed"
                              ? "⚠️ Needs Manual"
                              : "↗ Ready to Open"}
                          </span>
                        )}
                      </div>

                      {item.matchedSkills.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {item.matchedSkills.map((skill) => (
                            <span
                              key={skill}
                              className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="mt-3">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-semibold text-gray-700">
                            Tailored Fit Answer ({item.whyFitSource === "local-llm" ? "Local LLM" : "Resume Draft"})
                          </label>
                          <button
                            type="button"
                            onClick={() => copyFitAnswer(item.job.id, item.whyFit)}
                            className="text-xs text-indigo-600 hover:underline"
                          >
                            {copiedId === item.job.id ? "Copied!" : "Copy answer"}
                          </button>
                        </div>
                        <textarea
                          rows={3}
                          value={item.whyFit}
                          onChange={(e) => updateWhyFit(item.job.id, e.target.value)}
                          className="w-full text-xs border border-gray-300 rounded-lg p-2 focus:ring-indigo-500 focus:border-indigo-500"
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-gray-500">
                          Creates a TXT copy with role-relevant skill highlights and your original extracted resume text.
                        </p>
                        <button
                          type="button"
                          onClick={() => downloadTailoredResume(item)}
                          className="text-xs font-semibold text-indigo-700 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 rounded-lg px-3 py-1.5"
                        >
                          Download tailored resume (.txt)
                        </button>
                      </div>

                      {item.questions.length > 0 && (
                        <div className="mt-3 space-y-2 border-t pt-2">
                          <p className="text-[11px] font-semibold text-gray-500 uppercase">
                            Detected Greenhouse Screening Questions
                          </p>
                          {item.questions.map((q) => (
                            <div key={q.name} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                              <label className="text-xs text-gray-700">{q.label}</label>
                              {q.kind === "select" && q.options?.length ? (
                                <select
                                  value={q.value}
                                  onChange={(e) => updateQuestion(item.job.id, q.name, e.target.value)}
                                  className="text-xs border border-gray-300 rounded p-1.5 bg-white"
                                >
                                  {q.options.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  type="text"
                                  value={q.value}
                                  onChange={(e) => updateQuestion(item.job.id, q.name, e.target.value)}
                                  className="text-xs border border-gray-300 rounded p-1.5"
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {item.notes && (
                        <p className="mt-2 text-[11px] text-gray-500">{item.notes}</p>
                      )}

                      {res && (
                        <div className="mt-2 flex items-center justify-between gap-2 text-xs bg-gray-50 rounded-lg p-2">
                          <span className="text-gray-700">{res.message}</span>
                          {res.status !== "submitted" && (
                            <a
                              href={res.applyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => copyFitAnswer(item.job.id, item.whyFit)}
                              className="text-blue-600 font-semibold hover:underline whitespace-nowrap"
                            >
                              Open & Copy Answer ↗
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t bg-gray-50 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-gray-500">
                {selectedIds.size} of {plan.length} selected
              </span>
              <div className="flex items-center gap-3">
                {readyToOpenList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      readyToOpenList.forEach((r) => window.open(r.applyUrl, "_blank"));
                    }}
                    className="px-4 py-2 border border-blue-300 bg-blue-50 text-blue-700 text-sm font-semibold rounded-lg hover:bg-blue-100"
                  >
                    Open {readyToOpenList.length} Guided Tab{readyToOpenList.length > 1 ? "s" : ""} ↗
                  </button>
                )}
                <button
                  type="button"
                  onClick={runAgent}
                  disabled={preparing || executing || selectedIds.size === 0}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-bold rounded-lg shadow"
                >
                  {executing ? "Running Agent..." : `Execute Top-${selectedIds.size} Apply`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
