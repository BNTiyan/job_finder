import assert from "node:assert/strict";
import test from "node:test";
import { COMPANY_MAP } from "../src/data/companies";
import { parseAmazonDate } from "../src/lib/enterpriseJobs";
import { fetchJobsForCompany } from "../src/lib/jobFetcher";

test("NVIDIA, Tesla, and Big Tech / AI employers are registered with accurate feed modes", () => {
  assert.equal(COMPANY_MAP.get("nvidia")?.atsType, "workday");
  assert.equal(COMPANY_MAP.get("intel")?.atsType, "workday");
  assert.equal(COMPANY_MAP.get("amd")?.atsType, "icims");
  assert.equal(COMPANY_MAP.get("waymo")?.atsType, "greenhouse");
  assert.equal(COMPANY_MAP.get("waymo")?.atsSlug, "waymo");
  assert.equal(COMPANY_MAP.get("amazon")?.atsType, "custom");

  for (const id of ["tesla", "google", "meta", "apple", "microsoft", "qualcomm"]) {
    assert.equal(COMPANY_MAP.get(id)?.feedMode, "careers-only", `${id} should be careers-only`);
  }
});

test("AMD uses shared iCIMS feed and Amazon parses dated USA postings", async () => {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.startsWith("https://careers.amd.com/api/jobs")) {
        return Response.json({
          totalCount: 1,
          jobs: [
            {
              data: {
                req_id: "105664",
                slug: "105664",
                title: "GPU Software Engineer",
                city: "Austin",
                state: "TX",
                country: "United States",
                description: "<p>C++ ROCm kernel optimization</p>",
                posted_date: "2026-12-07T12:00:00Z",
                employment_type: "FULL_TIME",
              },
            },
          ],
        });
      }
      if (s.startsWith("https://www.amazon.jobs/en/search.json")) {
        return Response.json({
          hits: 2,
          jobs: [
            {
              id_icims: "10622751",
              title: "Applied Scientist",
              posted_date: "December  7, 2026",
              country_code: "USA",
              normalized_location: "Seattle, Washington, USA",
              job_path: "/en/jobs/10622751/applied-scientist",
              basic_qualifications: "Python PyTorch",
              job_schedule_type: "full-time",
            },
            {
              id_icims: "999",
              title: "Berlin Ops",
              posted_date: "December  7, 2026",
              country_code: "DEU",
              normalized_location: "Berlin, DEU",
              job_path: "/en/jobs/999/berlin",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${s}`);
    };

    const amdJobs = await fetchJobsForCompany("amd");
    assert.equal(amdJobs.length, 1);
    assert.equal(amdJobs[0].source, "icims");
    assert.equal(amdJobs[0].companyId, "amd");
    assert.match(amdJobs[0].description, /C\+\+ ROCm/);

    const amzJobs = await fetchJobsForCompany("amazon");
    assert.equal(amzJobs.length, 1);
    assert.equal(amzJobs[0].source, "company");
    assert.equal(amzJobs[0].postedAt, "2026-12-07");
    assert.equal(amzJobs[0].applyUrl, "https://www.amazon.jobs/en/jobs/10622751/applied-scientist");
    assert.equal(parseAmazonDate("Invalid Date"), "");

    globalThis.fetch = async () => {
      throw new Error("Careers-only companies must not trigger network requests");
    };
    for (const id of ["tesla", "google", "meta", "apple", "microsoft", "qualcomm"]) {
      assert.deepEqual(await fetchJobsForCompany(id), []);
    }
  } finally {
    globalThis.fetch = saved;
  }
});
