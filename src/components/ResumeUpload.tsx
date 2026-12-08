"use client";

import { useEffect, useRef, useState } from "react";
import { ResumeData } from "@/types";

export interface UploadedResumeFile {
  name: string;
  type: string;
  base64: string;
}

interface Props {
  onResumeProcessed: (data: ResumeData | null) => void;
  onFileSelected?: (file: UploadedResumeFile | null) => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function ResumeUpload({ onResumeProcessed, onFileSelected }: Props) {
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resumeData, setResumeData] = useState<ResumeData | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const restored = useRef(false);

  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    try {
      const saved = localStorage.getItem("job_finder_resume_data");
      if (!saved) return;
      const data = JSON.parse(saved) as ResumeData;
      if (typeof data.rawText !== "string" || !Array.isArray(data.skills) || !Array.isArray(data.keywords)) {
        localStorage.removeItem("job_finder_resume_data");
        return;
      }
      setResumeData(data);
      setFileName(localStorage.getItem("job_finder_resume_name") || "Saved resume");
      const savedFile = localStorage.getItem("job_finder_resume_file");
      if (savedFile && onFileSelected) {
        const file = JSON.parse(savedFile) as UploadedResumeFile;
        if (typeof file.name === "string" && typeof file.type === "string" &&
          typeof file.base64 === "string" && file.base64.length <= 5_500_000) {
          onFileSelected(file);
        }
      }
      onResumeProcessed(data);
    } catch {
      localStorage.removeItem("job_finder_resume_data");
    }
  }, [onFileSelected, onResumeProcessed]);

  async function handleFile(file: File) {
    setLoading(true);
    setError(null);

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch("/api/resume", { method: "POST", body: formData });
      const json = await res.json();

      if (!res.ok) {
        setError(json.error ?? "Failed to parse resume.");
        return;
      }

      const data = json as ResumeData;
      setResumeData(data);
      setFileName(file.name);
      try {
        localStorage.setItem("job_finder_resume_data", JSON.stringify(data));
        localStorage.setItem("job_finder_resume_name", file.name);
      } catch {
        setError("Resume parsed, but this browser could not save it for future sessions.");
      }
      onResumeProcessed(data);
      if (onFileSelected && file.size <= 3_800_000) {
        readFileAsBase64(file)
          .then((base64) => {
            const uploaded = { name: file.name, type: file.type, base64 };
            onFileSelected(uploaded);
            try { localStorage.setItem("job_finder_resume_file", JSON.stringify(uploaded)); } catch { /* Keep this session's attachment. */ }
          })
          .catch(() => onFileSelected(null));
      } else {
        localStorage.removeItem("job_finder_resume_file");
        onFileSelected?.(null);
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  }

  function clearResume() {
    setResumeData(null);
    setFileName(null);
    setError(null);
    localStorage.removeItem("job_finder_resume_data");
    localStorage.removeItem("job_finder_resume_name");
    localStorage.removeItem("job_finder_resume_file");
    onResumeProcessed(null);
    onFileSelected?.(null);
  }

  if (resumeData) {
    return (
      <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-6">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center">
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <div>
              <p className="text-sm font-semibold text-blue-900">{fileName}</p>
              <p className="text-xs text-blue-600">
                {resumeData.skills.length} skills extracted · Master resume saved in this browser for matching and Greenhouse applications
              </p>
            </div>
          </div>
          <button
            onClick={clearResume}
            className="text-xs text-gray-500 hover:text-gray-700 underline"
          >
            Remove
          </button>
        </div>

        {resumeData.skills.length > 0 && (
          <div>
            <p className="text-xs font-medium text-blue-800 mb-2">Detected skills:</p>
            <div className="flex flex-wrap gap-1.5">
              {resumeData.skills.map((skill) => (
                <span
                  key={skill}
                  className="px-2.5 py-0.5 bg-blue-600 text-white text-xs rounded-full font-medium"
                >
                  {skill}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mb-6">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`
          border-2 border-dashed rounded-xl p-6 text-center transition-colors cursor-pointer
          ${dragging ? "border-blue-500 bg-blue-50" : "border-gray-300 bg-gray-50 hover:border-blue-400 hover:bg-blue-50/50"}
        `}
      >
        <label className="cursor-pointer block">
          <input
            type="file"
            accept=".pdf,.docx,.txt"
            className="hidden"
            onChange={onInputChange}
          />

          {loading ? (
            <div className="flex flex-col items-center gap-3">
              <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
              <p className="text-sm text-gray-600">Parsing your resume...</p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              </div>
              <div>
                <p className="text-sm font-medium text-gray-700">
                  Upload your master resume to rank jobs and apply
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  PDF, DOCX, or TXT · Max 5MB · Drag & drop or click
                </p>
              </div>
            </div>
          )}
        </label>
      </div>

      {error && (
        <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
          <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          {error}
        </p>
      )}
    </div>
  );
}
