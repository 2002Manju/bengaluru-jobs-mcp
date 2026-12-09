import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import worker from "../worker/index.js";

const env = { BRAVE_SEARCH_API_KEY: "fixture-key" };
const now = new Date("2026-12-09T16:00:00Z");
const role = "Full Stack Developer";
const city = "Bengaluru";
const linkedin = id => "https://www.linkedin.com/jobs/view/" + id + "/";
const naukri = id => "https://www.naukri.com/job-listings-full-stack-developer-bengaluru-" + id;
const daysAgo = days => new Date(+now - days * 86400000).toISOString();
const job = (hours, fields = {}) => ({
  "@type": "JobPosting",
  title: role,
  datePosted: new Date(+now - hours * 3600000).toISOString(),
  hiringOrganization: { name: "Fixture Employer" },
  jobLocation: { address: { addressLocality: city } },
  description: "Build with React and Node.js. 2–5 years of experience. Recruiter email: recruiter@example.test",
  ...fields,
});
const indexed = (url, schema = null) => ({ url, title: role + " at Fixture Employer | Bengaluru",
  description: "Bengaluru. Apply now.", ...(schema && { schemas: [{ "@graph": [schema] }] }) });
const html = (schema, action = '<button type="button">Apply now</button>', after = "") => new Response(
  '<main><script type="application/ld+json">' + JSON.stringify({ "@graph": [schema] }) +
  '</script>' + action + after + '</main>', { headers: { "Content-Type": "text/html" } },
);

function installFixtures(t, byQuery, pages) {
  t.mock.method(Date, "now", () => +now);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.search.brave.com") {
      assert.equal(options.headers["X-Subscription-Token"], env.BRAVE_SEARCH_API_KEY);
      const freshness = url.searchParams.get("freshness");
      const query = url.searchParams.get("q");
      calls.push({ freshness, query });
      return Response.json({ web: { results: byQuery(query, freshness) } });
    }
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers["X-Subscription-Token"], undefined);
    assert.equal(typeof pages[url.href], "function", "Unexpected URL: " + url.href);
    return pages[url.href]();
  });
  return calls;
}

async function website(args, origin = "https://site.test") {
  const result = await worker.fetch(new Request("https://site.test/search", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  }), env);
  return { status: result.status, data: await result.json() };
}

async function rpc(method, params) {
  const request = new Request("https://site.test/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await worker.fetch(request, env)).json();
}

test("website search prioritizes the first 24 hours and matches all ten portals", async t => {
  const source = linkedin(1001);
  const calls = installFixtures(t, query => query.includes("in.linkedin.com") ? [indexed(source)] : [],
    { [source]: () => html(job(3)) });
  const { status, data } = await website({ titles: [role], skills: ["React", "Node.js"], location: city, limit: 1 });
  assert.equal(status, 200);
  assert.equal(calls.length, 11);
  assert.ok(calls.every(call => call.freshness === "pd"));
  assert.equal(data.searched_platforms.length, 10);
  assert.equal(data.window_hours, 24);
  assert.equal(data.jobs[0].apply_link, source);
  assert.equal(data.jobs[0].posting_date, job(3).datePosted);
  assert.equal(data.jobs[0].recruiter_email, "recruiter@example.test");
  assert.equal(data.jobs[0].required_experience, "2–5 years of experience");
  assert.deepEqual(data.jobs[0].matching_skills, ["React", "Node.js"]);
  assert.equal(data.jobs[0].experience_match, "not_compared");
  assert.equal(data.within_24_hours, 1);
});

test("wider discovery reaches every portal and expands only as far as needed", async t => {
  const source = naukri(1011);
  const calls = installFixtures(t, (query, freshness) =>
    query.includes("naukri.com") && freshness === "pw" ? [indexed(source)] : [],
  { [source]: () => html(job(60)) });
  const { data } = await website({ titles: [role, "Backend Developer"], location: city, limit: 1 });
  assert.equal(calls.length, 30);
  assert.ok(calls.every(({ query }) => query.endsWith("Bangalore apply") || query.endsWith("Bangalore hiring")));
  assert.ok(calls.some(({ query }) => query === "site:naukri.com Backend Developer Bangalore apply"));
  assert.ok(calls.some(({ freshness, query }) => freshness === "pw" &&
    query === "site:naukri.com Full Stack Developer Bangalore apply"));
  assert.equal(data.window_hours, 72);
  assert.equal(data.jobs[0].posting_date, job(60).datePosted);
  assert.equal(data.within_24_hours, 0);
});

test("rejects stale, closed, date-unverified and broken application links and deduplicates across portals", async t => {
  const ids = [1101, 1102, 1103, 1104, 1105, 1106, 1107, 1108, 1109];
  const linked = ids.map(linkedin);
  const cross = naukri(1111);
  const ats = "https://jobs.lever.co/fixture/invalid-id";
  const calls = installFixtures(t, query => query.includes("in.linkedin.com") ? [
    indexed(linked[0]), indexed(linked[1], job(1)), indexed(linked[2]), indexed(linked[3], job(2)),
    indexed(linked[4], job(200)), indexed(linked[5]), indexed(linked[6]), indexed(linked[7]), indexed(linked[8]),
  ] : query.includes("naukri.com") ? [indexed(cross)] : [], {
    [linked[0]]: () => html(job(86)),
    [linked[1]]: () => new Response(null, { status: 410 }),
    [linked[2]]: () => html(job(4, { datePosted: null })),
    [linked[3]]: () => new Response(null, { status: 302, headers: { Location: "/login" } }),
    [linked[5]]: () => html(job(8), '<a href="' + ats + '">Apply</a>'),
    [ats]: () => new Response(null, { status: 404 }),
    [linked[6]]: () => html(job(8), '<button disabled>Apply</button>'),
    [linked[7]]: () => html(job(8), undefined, "<p>No longer accepting applications</p>"),
    [linked[8]]: () => html(job(8), undefined, "<p>Reposted 1 hour ago</p>"),
    [cross]: () => html(job(88)),
  });
  const { data } = await website({ titles: [role], location: city, limit: 4 });
  assert.equal(calls.length, 22);
  assert.equal(data.window_hours, 96);
  assert.equal(data.stale_listing_count, 1);
  assert.equal(data.date_unverified_count, 2);
  assert.equal(data.closed_listing_count, 2);
  assert.equal(data.link_unverified_count, 1);
  assert.equal(data.application_unverified_count, 2);
  assert.deepEqual(data.jobs.map(item => item.apply_link), [linked[0]]);
});

test("verifies candidates without an indexed city and still requires live location, date and application evidence", async t => {
  const [valid, wrongCity, noCity, noDate, noApply] = [1211, 1212, 1213, 1214, 1215].map(linkedin);
  const fetched = new Set();
  const page = (link, schema, action) => () => {
    fetched.add(link);
    return html(schema, action);
  };
  installFixtures(t, query => query.includes("in.linkedin.com") ?
    [valid, wrongCity, noCity, noDate, noApply].map(url => ({ url, title: role, description: "Apply now." })) : [], {
    [valid]: page(valid, job(3, { jobLocation: { address: { addressLocality: "Bangalore" } } })),
    [wrongCity]: page(wrongCity, job(3, { jobLocation: { address: { addressLocality: "Pune" } } })),
    [noCity]: page(noCity, job(3, { jobLocation: null })),
    [noDate]: page(noDate, job(3, { datePosted: null })),
    [noApply]: page(noApply, job(3), '<button disabled>Apply now</button>'),
  });
  const { status, data } = await website({ titles: [role], location: city });
  assert.equal(status, 200);
  assert.deepEqual(fetched, new Set([valid, wrongCity, noCity, noDate, noApply]));
  assert.deepEqual(data.jobs.map(item => item.listing_url), [valid]);
  assert.equal(data.jobs[0].posting_date, job(3).datePosted);
  assert.equal(data.jobs[0].apply_link, valid);
  assert.equal(data.application_unverified_count, 1);
  assert.equal(data.date_unverified_count, 3);
});

test("HR listings with generic index titles must prove their role on the live page", async t => {
  const valid = "https://www.naukri.com/job-listings-fixture-company-1501";
  const wrongRole = "https://www.naukri.com/job-listings-fixture-company-1502";
  const category = "https://www.naukri.com/hr-recruiter-jobs-in-bengaluru";
  const indeed = "https://in.indeed.com/viewjob?jk=123abc";
  const tracked = "https://in.indeed.com/rc/clk?jk=123abc&from=search";
  const otherDomain = "https://example.test/job-listings-fixture-company-1503";
  const seen = [];
  const page = (url, name, datePosted = job(3).datePosted) => () => {
    seen.push(url);
    return html(job(3, { title: name, datePosted }));
  };
  installFixtures(t, query => {
    const urls = query.includes("naukri.com") ? [valid, wrongRole, category, otherDomain]
      : query.includes("in.indeed.com") ? [tracked] : [];
    return urls.map(url => ({ url, title: "Careers at Fixture Employer" }));
  }, {
    [valid]: page(valid, "HR - Operations Associate"),
    [wrongRole]: page(wrongRole, "Software Engineer"),
    [indeed]: page(indeed, "Talent Acquisition Specialist", null),
  });
  const { data } = await website({ titles: ["HR Recruiter", "HR Operations Specialist"], location: city });
  assert.deepEqual(new Set(seen), new Set([valid, wrongRole, indeed]));
  assert.deepEqual(data.jobs.map(item => item.listing_url), [valid]);
  assert.equal(data.date_unverified_count, 2);
  assert.deepEqual(data.discovery_by_platform.Naukri, {
    live_title_required: 2, search_or_category_url: 1, unsupported_listing_url: 1,
  });
  assert.deepEqual(data.discovery_by_platform["Indeed India"], { live_title_required: 1 });
});

test("uses unspent first-pass checks for candidates discovered in the wider window", async t => {
  const links = Array.from({ length: 7 }, (_, i) => linkedin(1400 + i));
  installFixtures(t, (query, freshness) => query.includes("in.linkedin.com") && freshness === "pw" ?
    links.map(url => ({ url, title: role, description: "Apply now." })) : [],
    Object.fromEntries(links.map((link, i) => [link, () => html(i < 6 ? job(3, { datePosted: null }) : job(60))])));
  const { data } = await website({ titles: [role, "Frontend Developer"], location: city, limit: 1 });
  assert.deepEqual(data.jobs.map(item => item.listing_url), [links[6]]);
  assert.equal(data.date_unverified_count, 6);
  assert.equal(data.unchecked_candidate_count, 0);
});

test("only searches the selected location and honors optional candidate experience", async t => {
  const source = linkedin(1201);
  const second = linkedin(1202);
  const calls = installFixtures(t, query => query.includes("in.linkedin.com") ? [
    { ...indexed(source), title: role + " at Fixture Employer | Pune" },
    { ...indexed(second), title: role + " at Fixture Employer | Pune" },
  ] : [], {
    [source]: () => html(job(2, { jobLocation: { address: { addressLocality: "Pune" } } })),
    [second]: () => html(job(2)),
  });
  const { data } = await website({ titles: [role], location: "Pune", years_experience: 8 });
  assert.ok(calls.every(({ query }) => query.includes("Pune") && !query.includes("Bengaluru")));
  assert.equal(data.experience_mismatch_count, 1);
  assert.equal(data.matching_count, 0);
  assert.equal((await website({ titles: [role] }, "https://unrelated.test")).status, 403);
});

test("HTTP MCP initializes, lists existing tools and returns live verification fields", async t => {
  const source = linkedin(1301);
  installFixtures(t, query => query.includes("linkedin") ? [indexed(source)] : [],
    { [source]: () => html(job(2)) });
  const initialized = await rpc("initialize", { protocolVersion: "2099-01-01" });
  assert.equal(initialized.result.serverInfo.version, "1.2.1");
  assert.equal(initialized.result.protocolVersion, "2026-07-28");
  assert.equal((await rpc("initialize", { protocolVersion: "2025-11-25" })).result.protocolVersion, "2025-11-25");
  const listed = await rpc("tools/list");
  assert.equal(listed.result.tools.length, 4);
  const reply = await rpc("tools/call", { name: "search_live_linkedin_jobs",
    arguments: { keyword: role, location: city } });
  assert.equal(reply.result.structuredContent.jobs[0].listing_url, source);
  assert.equal(reply.result.structuredContent.jobs[0].title, role);
});

test("stdio MCP launcher starts and registers all tools", async t => {
  const child = spawn(process.execPath, ["scripts/stdio.mjs"], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const responses = [];
  const done = new Promise((resolve, reject) => {
    lines.on("line", line => {
      responses.push(JSON.parse(line));
      if (responses.length === 2) resolve(responses);
    });
    child.on("error", reject);
    child.on("exit", code => reject(new Error("stdio launcher exited: " + code)));
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "qa", version: "1" } } }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  const [initialize, listed] = await done;
  assert.equal(initialize.result.serverInfo.version, "1.2.1");
  assert.equal(listed.result.tools.length, 4);
});

test("résumé extraction prioritizes current work over a historical internship", async () => {
  const page = await worker.fetch(new Request("https://site.test/"), {});
  const script = (await page.text()).match(/<script>([\s\S]+)<\/script>/)[1];
  const fields = new Map();
  const document = { getElementById(id) {
    if (!fields.has(id)) fields.set(id, { value: "", addEventListener() {} });
    return fields.get(id);
  } };
  const fillCriteria = new Function("document", script + "\nreturn fillCriteria;")(document);
  fillCriteria("QA Résumé\nProfessional Summary\nHR operations and recruitment\nWork Experience\n" +
    "HR Recruiter\n2024–Present\nFrontend Developer Intern\n2023\nTechnical Skills\nOnboarding, Excel, ATS");
  assert.match(fields.get("roles").value, /^HR Recruiter/);
  assert.doesNotMatch(fields.get("roles").value, /frontend|intern/i);
  assert.match(fields.get("skills").value, /Onboarding/);
});
