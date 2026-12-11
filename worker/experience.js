export function estimateResumeExperience(text, today = new Date()) {
  const months = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
  const point = "(?:" + months + ")\\.?\\s+20\\d{2}|(?:0?[1-9]|1[0-2])[/.-]20\\d{2}|20\\d{2}";
  const range = new RegExp("\\b(" + point + ")\\s*(?:[-–—]|\\bto\\b)\\s*(" + point + "|present|current|now)\\b", "i");
  const current = today.getFullYear() * 12 + today.getMonth();
  const monthNames = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
  function monthIndex(value) {
    if (/^(?:present|current|now)$/i.test(value)) return current;
    const year = Number(value.match(/20\d{2}$/)?.[0]);
    const index = /^\d/.test(value) ? Number(value.match(/^\d+(?=[/.-])/)?.[0]) - 1
      : monthNames.indexOf(value.slice(0, 3).toLowerCase());
    return year * 12 + (index >= 0 ? index : NaN);
  }
  const roles = new Map();
  const fullTime = new Set();
  const internships = new Set();
  let section = "";
  let heading = "";
  let needsReview = false;
  const position = /\b(?:developer|engineer|recruiter|generalist|executive|specialist|analyst|intern|associate|manager|consultant|coordinator|assistant|designer|lead)\b/i;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const sectionName = line.replace(/[\s:]/g, "");
    if (/^(?:(?:professional|work|employment|relevant|career|internship)?experience|workhistory|employmenthistory|internships?)$/i.test(sectionName)) {
      section = /internship/i.test(sectionName) ? "internship" : "work";
      heading = "";
      continue;
    }
    if (/^(?:(?:technical|core|key|personal|academic|professional|selected))?(?:projects|education|skills|certifications?|achievements|languages|interests|summary|publications)$/i.test(sectionName)) {
      section = "";
      heading = "";
      continue;
    }
    if (!section) continue;
    const match = line.match(range);
    const label = (match ? line.slice(0, match.index) : line)
      .split(/\||\s+[–—-]\s+|\s{2,}/)[0].trim();
    if (label.length <= 70 && position.test(label) && !/[.!?]$/.test(label)) heading = label;
    if (!match) {
      if (/\b20\d{2}\b.*\b(?:present|current)\b/i.test(line) || (/\b20\d{2}\b/.test(line) && position.test(label))) needsReview = true;
      continue;
    }
    const start = monthIndex(match[1]);
    const end = monthIndex(match[2]);
    if (!heading || !Number.isInteger(start) || !Number.isInteger(end) || start > end ||
        end > current || end - start > 65 * 12 || /\b(?:part[ -]?time|freelanc\w*|contract(?:or)?)\b/i.test(line + " " + heading)) {
      needsReview = true;
      continue;
    }
    const intern = section === "internship" || /\bintern(?:ship)?\b/i.test(heading);
    const pool = intern ? internships : fullTime;
    if (!roles.has(heading)) roles.set(heading, { all: new Set(), fullTime: new Set(), lastMonth: end });
    const role = roles.get(heading);
    role.lastMonth = Math.max(role.lastMonth, end);
    for (let m = start; m <= end; m++) {
      pool.add(m);
      role.all.add(m);
      if (!intern) role.fullTime.add(m);
    }
    heading = "";
  }
  return {
    total_months: new Set([...fullTime, ...internships]).size,
    full_time_months: fullTime.size,
    internship_months: internships.size,
    roles: [...roles].sort(([, a], [, b]) => b.lastMonth - a.lastMonth).slice(0, 10)
      .map(([title, role]) => ({ title, months: role.all.size, full_time_months: role.fullTime.size })),
    needs_review: needsReview || roles.size === 0,
  };
}
