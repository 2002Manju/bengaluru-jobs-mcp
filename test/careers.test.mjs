import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.js";
import { estimateResumeExperience } from "../worker/experience.js";

const now = new Date("2026-12-09T16:00:00Z");
const recent = "2026-12-09T10:00:00Z";
const old = "2026-11-12T10:00:00Z";
const applyForm = '<form id="application-form"><input name="email" type="email"><button type="submit">Submit application</button></form>';
const employer = "https://job-boards.greenhouse.io/rubrik/jobs/";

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
    seen.push(url.href);
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    if (url.hostname === "ultimez.com") return new Response("No openings", { headers: { "Content-Type": "text/html" } });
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
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    if (url.hostname === "ultimez.com") return new Response("No openings", { headers: { "Content-Type": "text/html" } });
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
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ id: 2001, first_published: recent });
    assert.equal(url.href, link);
    return html(schema(2001));
  });
  const result = await dispatch("/check-link", { url: link, location: "Hubballi" });
  assert.equal(result.status, "verified");
  assert.equal(result.job.apply_link, link);
});

test("checks a Hubballi employer's public careers page and same-job application", async t => {
  t.mock.method(Date, "now", () => +now);
  const link = "https://ultimez.com/career/24-product-engineer/";
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.hostname === "boards-api.greenhouse.io" || url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.pathname === "/career/") return new Response('<a href="/career/24-product-engineer/">Open role</a>',
      { headers: { "Content-Type": "text/html" } });
    const job = schema(24, { url: link, hiringOrganization: { name: "Ultimez Technology" } });
    return url.href === link ? html(job, '<a href="/career/24-product-engineer/apply/">Apply</a>') : html(job);
  });
  const result = await dispatch("/search", { source: "careers", skills: ["React", "TypeScript"], location: "Hubballi" });
  assert.equal(result.city_counts.Hubballi, 1);
  assert.equal(result.jobs[0].apply_link, link + "apply/");
});

test("uses the available request budget to verify candidates beyond the first eleven", async t => {
  t.mock.method(Date, "now", () => +now);
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: 500 + i, title: "Product Engineer",
    location: { name: "Hubballi" }, content: "Build React and TypeScript interfaces.", first_published: recent }));
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: url.pathname.includes("/rubrik/") ? rows : [] });
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [] });
    if (url.hostname === "api.lever.co") return Response.json([]);
    if (url.hostname === "ultimez.com") return new Response("No openings", { headers: { "Content-Type": "text/html" } });
    const id = Number(url.pathname.split("/").at(-1));
    return html(schema(id), id === 511 ? applyForm : "");
  });
  const result = await dispatch("/search", { source: "careers", skills: ["React", "TypeScript"], location: "Hubballi" });
  assert.equal(result.unchecked_candidate_count, 0);
  assert.equal(result.checked_candidates, 12);
  assert.deepEqual(result.jobs.map(job => job.listing_url), [employer + "511"]);
});

test("continuation reaches every configured employer source and checks both cities", async t => {
  t.mock.method(Date, "now", () => +now);
  const queriedPlaces = new Set();
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname.endsWith(".myworkdayjobs.com")) {
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "manual");
      queriedPlaces.add(JSON.parse(options.body).searchText);
      return Response.json({ jobPostings: [] });
    }
    if (url.hostname === "ultimez.com") return new Response("No openings", { headers: { "Content-Type": "text/html" } });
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
