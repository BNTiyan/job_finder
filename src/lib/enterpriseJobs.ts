import { COMPANY_MAP } from "@/data/companies";
import { sponsorshipStatus } from "./sponsorship";
import { Job } from "@/types";

const requestOptions = () => ({ cache: "no-store" as const, signal: AbortSignal.timeout(20_000) });
const plain = (text: string) => text.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function jobType(title: string, type = ""): Job["jobType"] {
  if (/\b(intern|internship|co-op)\b/i.test(`${title} ${type}`)) return "Intern";
  if (/part[ _-]?time/i.test(type)) return "Part-time";
  if (/contract|temporary/i.test(type)) return "Contract";
  return "Full-time";
}

const ICIMS_ORIGINS: Record<string, string> = {
  rivian: "https://careers.rivian.com",
  amd: "https://careers.amd.com",
};

const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

/** Parse Amazon's calendar string (e.g. "December  7, 2026") into YYYY-MM-DD in UTC. */
export function parseAmazonDate(raw?: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed;
  const match = trimmed.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (!match) return "";
  const month = MONTHS[match[1].toLowerCase()];
  if (!month) return "";
  const day = match[2].padStart(2, "0");
  return `${match[3]}-${month}-${day}`;
}

/** Shared iCIMS career-search feed (Rivian, AMD) with pagination, full descriptions and source dates. */
export async function fetchIcimsJobs(companyId: string, originOverride?: string): Promise<Job[]> {
  const company = COMPANY_MAP.get(companyId);
  const origin = originOverride || company?.scrapedUrl || ICIMS_ORIGINS[companyId];
  if (!origin) return [];
  const jobs: Job[] = [];
  for (let page = 1; page <= 20; page++) {
    const response = await fetch(`${origin}/api/jobs?page=${page}&sortBy=posted_date&descending=true&limit=100`, requestOptions());
    if (!response.ok) throw new Error(`${company?.name ?? companyId} careers returned HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.jobs)) throw new Error(`Unexpected ${company?.name ?? companyId} careers response`);
    for (const { data: j } of data.jobs) {
      if (!j?.title || !j.req_id || j.searchable === false) continue;
      const fullText = [j.description, j.responsibilities, j.qualifications].filter(Boolean).join(" ");
      jobs.push({
        id: `icims-${companyId}-${j.req_id}`, title: j.title, company: company?.name ?? companyId, companyId,
        location: [j.city, j.state, j.country].filter(Boolean).join(", "),
        description: plain(fullText).slice(0, 12000),
        applyUrl: j.apply_url || `${origin}/careers-home/jobs/${j.slug || j.req_id}`,
        postedAt: j.posted_date || "", source: "icims",
        sponsorshipStatus: sponsorshipStatus(fullText), jobType: jobType(j.title, j.employment_type),
      });
    }
    if (!data.jobs.length || page * 100 >= data.totalCount) break;
  }
  return jobs;
}

/** Amazon's public JSON search endpoint filtered to USA and sorted by recency. */
export async function fetchAmazonJobs(): Promise<Job[]> {
  const jobs: Job[] = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const response = await fetch(
      `https://www.amazon.jobs/en/search.json?result_limit=100&offset=${offset}&sort=recent&normalized_country_code[]=USA`,
      requestOptions()
    );
    if (!response.ok) throw new Error(`Amazon careers returned HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.jobs)) throw new Error("Unexpected Amazon careers response");
    for (const j of data.jobs) {
      if (!j?.title || !j.id_icims) continue;
      if (j.country_code && !/^(US|USA)$/i.test(j.country_code)) continue;
      const fullText = [j.description_short || j.description, j.basic_qualifications, j.preferred_qualifications].filter(Boolean).join(" ");
      jobs.push({
        id: `amz-${j.id_icims}`,
        title: j.title,
        company: "Amazon",
        companyId: "amazon",
        location: j.normalized_location || j.location || "USA",
        description: plain(fullText).slice(0, 12000),
        applyUrl: j.job_path ? `https://www.amazon.jobs${j.job_path}` : "https://www.amazon.jobs/en/",
        postedAt: parseAmazonDate(j.posted_date),
        source: "company",
        sponsorshipStatus: sponsorshipStatus(fullText),
        jobType: jobType(j.title, j.job_schedule_type || ""),
      });
    }
    if (!data.jobs.length || offset + data.jobs.length >= (data.hits ?? 0)) break;
  }
  return jobs;
}

/** Workday's public search + posting details; no fabricated collection timestamps. */
export async function fetchPublicWorkdayJobs(companyId: string): Promise<Job[]> {
  const company = COMPANY_MAP.get(companyId);
  if (!company?.scrapedUrl) return [];
  const url = new URL(company.scrapedUrl);
  const tenant = url.hostname.split(".")[0];
  const site = url.pathname.split("/").filter(p => p && !/^[a-z]{2}-[a-z]{2}$/i.test(p))[0];
  const api = `${url.origin}/wday/cxs/${tenant}/${site}`;
  const listings: { title: string; externalPath: string; postedOn?: string }[] = [];
  for (let offset = 0; offset < 20000; offset += 20) {
    const response = await fetch(`${api}/jobs`, {
      ...requestOptions(), method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText: "" }),
    });
    if (!response.ok) throw new Error(`Workday ${companyId} returned HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.jobPostings)) throw new Error("Unexpected Workday careers response");
    // Older dated listings cannot enter the 48-hour feed; unknown dates need details.
    listings.push(...data.jobPostings.filter((j: { postedOn?: string }) => {
      const days = j.postedOn?.match(/(\d+)\+? days? ago/i)?.[1];
      return !days || Number(days) <= 2;
    }));
    if (!data.jobPostings.length || offset + data.jobPostings.length >= data.total) break;
  }
  const jobs: Job[] = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (cursor < listings.length) {
      const posting = listings[cursor++];
      try {
        const response = await fetch(`${api}${posting.externalPath}`, requestOptions());
        if (!response.ok) throw new Error(`Posting HTTP ${response.status}`);
        const { jobPostingInfo: j } = await response.json();
        if (!j?.title || j.canApply === false) continue;
        jobs.push({
          id: `wd-${companyId}-${j.jobReqId || j.id}`, title: j.title, company: company.name, companyId,
          location: [j.location, j.country?.descriptor].filter(Boolean).join(", "),
          description: plain(j.jobDescription || "").slice(0, 12000),
          applyUrl: j.externalUrl || `${url.origin}/${site}${posting.externalPath}`,
          postedAt: j.startDate || "", source: "workday", sponsorshipStatus: sponsorshipStatus(j.jobDescription || ""), jobType: jobType(j.title, j.timeType),
        });
      } catch { console.warn(`Could not retrieve ${companyId} posting ${posting.externalPath}`); }
    }
  }));
  return jobs;
}
