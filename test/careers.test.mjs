import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.js";
import { estimateResumeExperience } from "../worker/experience.js";
import { companiesFromStartupMap } from "../worker/discovery.js";

const now = new Date("2026-12-09T16:00:00Z");
const recent = "2026-12-09T10:00:00Z";
const old = "2026-11-12T10:00:00Z";
const applyForm = '<form id="application-form"><input name="email" type="email"><button type="submit">Submit application</button></form>';
const employer = "https://job-boards.greenhouse.io/rubrik/jobs/";

function directoryFixture(url) {
  if (url.hostname === "yc-oss.github.io") return Response.json([]);
  if (url.hostname === "www.bangalorestartupmap.com") return new Response(null, { status: 503 });
  if (url.hostname !== "overpass-api.de") return null;
  const hsr = url.searchParams.get("data").includes("12.895");
  const rows = hsr ? [{ name: "Tiny Tech", website: "https://tinytech.dev", suburb: "HSR Layout" }] : [
    { name: "Rubrik", website: "https://job-boards.greenhouse.io/rubrik" },
    ...Array.from({ length: 13 }, (_, i) => ({ name: "Tech " + String(i).padStart(2, "0"),
      website: "https://job-boards.greenhouse.io/tech" + i })),
    { name: "ZZ Workday", website: "https://fixture.wd5.myworkdayjobs.com/External" },
  ];
  return Response.json({ elements: rows.map(row => ({ tags: {
    office: "it", name: row.name, website: row.website, "addr:suburb": row.suburb,
  } })) });
}

function html(schema, content = applyForm) {
  return new Response('<script type="application/ld+json">' + JSON.stringify(schema) + '</script>' + content,
    { headers: { "Content-Type": "text/html" } });
}

function schema(id, fields = {}) {
  return { "@type": "JobPosting", title: "Product Engineer", url: employer + id,
    datePosted: recent, jobLocation: { address: { addressLocality: "Hubli" } },
    hiringOrganization: { name: "Rubrik" }, description: "Build React and TypeScript interfaces.",
    ...fields };
}

async function dispatch(path, body) {
  const response = await worker.fetch(new Request("https://fixture.test" + path, {
    method: "POST", headers: { Origin: "https://fixture.test", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }), {});
  assert.equal(response.status, 200);
  return response.json();
}

test("counts overlapping months once and retains separate internship and full-time experience", () => {
  const result = estimateResumeExperience("Work Experience\nFrontend Developer Intern | Jan 2025 – Jun 2025\n" +
    "Full Stack Developer\nMay 2025 – Dec 2025\nEducation\nBSc 2020 – 2024", now);
  assert.equal(result.total_months, 12);
  assert.equal(result.internship_months, 6);
  assert.equal(result.full_time_months, 8);
  assert.equal(result.roles.length, 2);
  assert.equal(result.needs_review, false);
  assert.equal(estimateResumeExperience("Work Experience\nSoftware Engineer 2025 – Present", now).needs_review, true);
});

test("matches by skills in either city, preserves distinct requisitions, and declines stale or broken applications", async t => {
  t.mock.method(Date, "now", () => +now);
  const seen = [];
  const rows = [101, 102, 103, 104, 105].map(id => ({ id, title: "Product Engineer", location: { name: "Hubli" },
    content: "Build React and TypeScript interfaces.", first_published: id === 104 ? old : recent }));
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    seen.push(url.href);
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    const id = Number(url.pathname.split("/").at(-1));
    if (id === 103) return html(schema(id), '<button>Apply Now</button>');
    if (id === 105) return html(schema(id, { jobLocation: { address: { addressLocality: "Pune" } } }));
    return html(schema(id));
  });
  const result = await dispatch("/search", { source: "careers", titles: ["Frontend Developer"], skills: ["React", "TypeScript"],
    location: "both" });
  assert.equal(result.matching_count, 2);
  assert.equal(result.city_counts.Hubballi, 2);
  assert.equal(result.city_counts.Bengaluru, 0);
  assert.equal(result.application_unverified_count, 1);
  assert.equal(result.jobs[0].posting_date, recent);
  assert.equal(new Set(result.jobs.map(job => job.listing_url)).size, 2);
  assert.ok(!seen.includes(employer + "104"));
});

test("never treats Ashby's last-published date or an unrelated redirect as verified", async t => {
  t.mock.method(Date, "now", () => +now);
  const link = "https://jobs.ashbyhq.com/sarvam/" + "12345678-1234-1234-1234-123456789abc";
  const hiringPost = employer + "1001";
  const calls = [];
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    calls.push(url.href);
    if (url.href === link) return html(schema(1, { url: link }));
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ id: 1001, first_published: recent });
    assert.equal(url.href, hiringPost);
    return new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/private" } });
  });
  assert.equal((await dispatch("/check-link", { url: link })).status, "date_unverified");
  assert.equal((await dispatch("/check-link", { url: hiringPost })).status, "link_unverified");
  assert.equal((await dispatch("/check-link", { url: "https://127.0.0.1/private" })).status, "unsupported_link");
  assert.equal(calls.length, 3);
});

test("an incidental résumé skill is insufficient and internships do not satisfy full-time-only requirements", async t => {
  t.mock.method(Date, "now", () => +now);
  const rows = [301, 302, 303].map(id => ({ id, title: "Engineering role", location: { name: "Hubballi" },
    content: id === 301 ? "Key responsibilities: Legal review and customer onboarding."
      : "Key responsibilities: Build React and TypeScript interfaces.", first_published: recent }));
  const checks = new Set();
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    const id = Number(url.pathname.split("/").at(-1));
    checks.add(id);
    return html(schema(id, { description: "Key responsibilities: Build React and TypeScript interfaces. " +
      (id === 302 ? "1 year of full-time experience." : "1 year of experience.") }));
  });
  const result = await dispatch("/search", { source: "careers", skills: ["React", "TypeScript", "Onboarding"],
    experience: { total_months: 13, internship_months: 3, full_time_months: 10,
      roles: [{ title: "Full Stack Developer", months: 10, full_time_months: 10 }] } });
  assert.deepEqual(checks, new Set([302, 303]));
  assert.equal(result.experience_mismatch_count, 1);
  assert.deepEqual(result.jobs.map(job => job.listing_url), [employer + "303"]);
});

test("checks a pasted public job before returning its application link", async t => {
  t.mock.method(Date, "now", () => +now);
  const link = employer + "2001";
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ id: 2001, first_published: recent });
    assert.equal(url.href, link);
    return html(schema(2001));
  });
  const result = await dispatch("/check-link", { url: link, location: "Hubballi" });
  assert.equal(result.status, "verified");
  assert.equal(result.job.apply_link, link);
});

test("discovers an HSR employer, follows its official careers page, and shows a verified job", async t => {
  t.mock.method(Date, "now", () => +now);
  const link = "https://job-boards.greenhouse.io/tinytech/jobs/24";
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    if (url.hostname === "r.jina.ai") {
      const markdown = url.href.endsWith("/careers")
        ? "[Apply for jobs](https://job-boards.greenhouse.io/tinytech)"
        : "[Careers](https://tinytech.dev/careers)";
      return new Response(markdown, { headers: { "Content-Type": "text/plain" } });
    }
    if (url.hostname === "boards-api.greenhouse.io") {
      return Response.json({ jobs: [{ id: 24, title: "Product Engineer", location: { name: "Bengaluru" },
        content: "Build React and TypeScript interfaces.", first_published: recent }] });
    }
    assert.equal(url.href, link);
    return html(schema(24, { url: link, hiringOrganization: { name: "Tiny Tech" },
      jobLocation: { address: { addressLocality: "Bengaluru", streetAddress: "HSR Layout, Sector 2" } } }));
  });
  const result = await dispatch("/search", { source: "careers", skills: ["React", "TypeScript"], location: "HSR Layout" });
  assert.equal(result.city_counts["HSR Layout"], 1);
  assert.equal(result.jobs[0].apply_link, link);
  assert.equal(result.companies[0].name, "Tiny Tech");
  assert.equal(result.companies[0].career_page, "https://tinytech.dev/careers");
  assert.equal(result.companies[0].status, "checked");
});

test("uses the available request budget to verify candidates beyond the first eleven", async t => {
  t.mock.method(Date, "now", () => +now);
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: 500 + i, title: "Product Engineer",
    location: { name: "Hubballi" }, content: "Build React and TypeScript interfaces.", first_published: recent }));
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    const id = Number(url.pathname.split("/").at(-1));
    return html(schema(id), id === 511 ? applyForm : "");
  });
  const result = await dispatch("/search", { source: "careers", skills: ["React", "TypeScript"], location: "Hubballi" });
  assert.equal(result.unchecked_candidate_count, 0);
  assert.equal(result.checked_candidates, 12);
  assert.deepEqual(result.jobs.map(job => job.listing_url), [employer + "511"]);
});

test("continuation reaches every dynamically discovered employer and checks both cities", async t => {
  t.mock.method(Date, "now", () => +now);
  const queriedPlaces = new Set();
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const directory = directoryFixture(url);
    if (directory) return directory;
    if (url.hostname.endsWith(".myworkdayjobs.com")) {
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "manual");
      queriedPlaces.add(JSON.parse(options.body).searchText);
      return Response.json({ jobPostings: [] });
    }
    if (url.hostname === "api.lever.co") return Response.json([]);
    return Response.json({ jobs: [] });
  });
  let cursor = 0;
  const checked = new Set();
  let total;
  do {
    const result = await dispatch("/search", { source: "careers", skills: ["React"], location: "both", cursor });
    for (const employer of result.searched_employers) {
      assert.ok(!checked.has(employer));
      checked.add(employer);
    }
    total = result.employer_sources;
    assert.ok(result.next_cursor === null || result.next_cursor > cursor);
    cursor = result.next_cursor;
  } while (cursor !== null);
  assert.ok(total > 12);
  assert.equal(checked.size, total);
  assert.deepEqual(queriedPlaces, new Set(["Bangalore", "Bengaluru", "Hubli", "Hubballi"]));
});

test("reads and filters the Startup Map's public records without running its scripts", () => {
  const startups = [
    { kind: "startup", name: "Tiny Tech", sector: "SaaS", area: "HSR Layout", website: "https://tinytech.dev" },
    { kind: "startup", name: "Elsewhere", sector: "SaaS", area: "Indiranagar", website: "https://elsewhere.dev" },
    { kind: "vc", name: "Investor", sector: "Technology", area: "HSR Layout" },
  ];
  const data = "1:" + JSON.stringify(["$", "div", null, { startups }]);
  const page = '<script>self.__next_f.push([1,' + JSON.stringify(data) + '])</script>';
  assert.deepEqual(companiesFromStartupMap(page, ["HSR Layout"]).map(company => company.name), ["Tiny Tech"]);
});
