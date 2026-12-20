import type { Group, Row, Snapshot } from "./insights.ts";

const formats = ["Long", "Short"] as const;
const names = { Long: "Long videos", Short: "Shorts" };

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const number = (n?: number) => n !== undefined && Number.isFinite(n) ? decimal.format(n) : "—";
const percent = (n?: number) => n === undefined ? "—" : number(n) + "%";

function clock(n?: number) {
  if (n === undefined || !Number.isFinite(n)) return "—";
  const s = Math.round(n);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function chart(row: Row) {
  if (row.curveFailed) return "Fetch failed";
  if (!row.curve?.length) return "—";
  // Keep replays above 100%, leave gaps for missing observations and mark the 100% reference.
  const top = row.curve.reduce((max, p) => Math.max(max, p.watched), 1);
  const y = (watched: number) => (38 - watched / top * 35).toFixed(2);
  const points = row.curve.map(({ ratio, watched }) =>
    `<circle cx="${(120 * ratio).toFixed(2)}" cy="${y(watched)}" r="1.2"/>`).join("");
  const label = row.curve.map(p => number(p.ratio * 100) + "% elapsed · " + percent(p.watched * 100) + " watched");
  return `<svg width="122" height="40" viewBox="0 0 122 40" role="img" aria-label="Watch ratio by video position">
    <title>${label.join("\n")}</title>
    <path d="M0 ${y(1)}h121" stroke="#9b768c" stroke-dasharray="3 3"/>
    <g fill="#6550b2">${points}</g></svg>`;
}

function recommendation(snapshot: Snapshot) {
  const sequence = snapshot.picks.map(code =>
    snapshot.rows.find(row => row.eligible && row.creative?.format === "Long" && row.creative.code === code)
  ).filter(row => row !== undefined);
  if (sequence.length < 2)
    return "<p>No mix selected yet. At least two long videos need to qualify, with one leading on average view time.</p>";
  return `<ol>${sequence.map(row => `<li><b>${escape(row.title.split(" | ")[0]!)}</b>
    <small>${escape(row.creative!.music)} · ${clock(row.week?.averageSeconds)} average view</small></li>`).join("")}</ol>`;
}

function ranking(rows: Row[], format: Group["format"]) {
  const long = format === "Long";
  const score = (r: Row) => long ? r.week!.averageSeconds : r.week!.averagePercentage;
  const selected = rows.filter(r => r.eligible && r.week && r.creative?.format === format)
    .sort((a, b) => score(b) - score(a) ||
      b.week!.averagePercentage - a.week!.averagePercentage ||
      a.creative!.code.localeCompare(b.creative!.code));
  const heading = `<h3>${names[format]} <span>${selected.length}</span></h3>`;
  if (!selected.length) return heading + "<p>No qualifying videos yet.</p>";
  return `${heading}<table aria-label="${names[format]} in their first week">
    <thead><tr><th>Video</th><th>${long ? "Views" : "Engaged views"}</th><th>Avg. time</th><th>Avg. viewed</th></tr></thead>
    <tbody>${selected.map(row => `<tr><th scope="row">${escape(row.title.split(" | ")[0]!)}
      <small>${escape(row.weekStart)} – ${escape(row.weekEnd)}</small></th>
      <td>${number(long ? row.week!.views : row.week!.engagedViews)}</td>
      <td class="${long ? "key" : ""}">${clock(row.week!.averageSeconds)}</td>
      <td class="${long ? "" : "key"}">${percent(row.week!.averagePercentage)}</td></tr>`).join("")}</tbody></table>`;
}

function breakdown(groups: Group[], format: Group["format"]) {
  const selected = groups.filter(g => g.format === format);
  if (!selected.length) return "";
  const score = (g: Group) => format === "Long" ? g.medianSeconds : g.medianPercentage;
  return `<div><h3>${names[format]}</h3><table aria-label="First week medians for ${names[format]}">
    <thead><tr><th>Group</th><th>Videos</th><th>Avg. time</th><th>Avg. viewed</th></tr></thead>
    ${(["music", "setting", "character"] as const).map(axis => {
      const rows = selected.filter(g => g.axis === axis).sort((a, b) => score(b) - score(a));
      if (!rows.length) return "";
      return `<tbody><tr><th scope="rowgroup" class="axis" colspan="4">${axis}${rows.length === 1 ? " · only one group" : ""}</th></tr>
        ${rows.map(g => `<tr><th scope="row">${escape(g.label)}</th><td>${number(g.count)}</td>
          <td>${clock(g.medianSeconds)}</td><td>${percent(g.medianPercentage)}</td></tr>`).join("")}</tbody>`;
    }).join("")}</table></div>`;
}

function inventory(rows: Row[]) {
  if (!rows.length) return "<p>No uploads returned. Check the connected channel above.</p>";
  return `<div class="wide" tabindex="0" role="region" aria-label="Scrollable upload details">
  <table aria-label="Recent YouTube activity"><thead><tr>
    <th>Upload</th><th>First week status</th><th>Views</th><th>Engaged<br>views</th><th>Watch<br>minutes</th>
    <th>Avg.<br>time</th><th>Avg.<br>viewed</th><th>Watch ratio</th>
  </tr></thead><tbody>${rows.map(row => {
    const m = row.recent;
    const tag = row.creative ? row.creative.code + " · " + row.creative.format : "Unmatched";
    return `<tr><th scope="row">${escape(row.title)}<small>${escape(tag)} · ${escape(row.privacy)} · ${clock(row.seconds)} · ${escape(row.id)}</small></th>
      <td>${row.eligible ? "<strong>Eligible</strong>" : escape(row.reason)}</td>
      <td>${number(m?.views)}</td><td>${number(m?.engagedViews)}</td><td>${number(m?.minutes)}</td>
      <td>${clock(m?.averageSeconds)}</td><td>${percent(m?.averagePercentage)}</td><td>${chart(row)}</td></tr>`;
  }).join("")}</tbody></table></div>`;
}

const css = `
*{box-sizing:border-box}body{margin:0;background:#faf9f7;color:#25223c;font:15px/1.48 system-ui,sans-serif}
main,header>div{width:min(94%,1200px);margin:auto}header{background:linear-gradient(120deg,#211943,#503582);color:white}
header>div{display:flex;align-items:center;justify-content:space-between;padding:36px 0 68px;gap:24px}
header svg{width:32%;flex:none}h1,h2,h3,p{margin:0}h1,h2{font-family:Georgia,serif;line-height:1.12;font-weight:500}
h1{font-size:clamp(32px,5vw,56px);margin:8px 0;overflow-wrap:anywhere}h2{font-size:30px;margin-bottom:8px}
h3{font-size:17px}h3 span{color:#6b598a;font-weight:400;margin-left:5px}p,footer,small{color:#625d73}
small{display:block;font-weight:400;margin-top:4px;font-size:12px}header small{color:#e2d5f6;overflow-wrap:anywhere}
.kicker,.axis{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.13em}.kicker{color:#ffd59a}
aside,section{margin-bottom:36px}aside{margin-top:-36px;background:#fff6e6;border:1px solid #f6dbb3;border-radius:14px;padding:22px 26px}
aside h2{font-size:24px}ol,.split{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,480px),1fr))}
ol{margin:16px 0 0;padding-left:24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}
li{overflow-wrap:anywhere}li::marker{color:#9e4f20;font-weight:bold}.split,.wide{margin-top:18px}
.split>div,.wide{background:white;border:1px solid #e4dfec;padding:18px;border-radius:14px;min-width:0;overflow:auto}
table{width:100%;border-collapse:collapse;text-align:right;font-size:14px;font-variant-numeric:tabular-nums}
th,td{padding:12px 6px;border-bottom:1px solid #eeeaf2;font-weight:400}th:first-child,.wide :is(td,th):nth-child(2){text-align:left}
th:first-child{overflow-wrap:anywhere}tbody th{font-weight:550}thead{font-size:12px;color:#655d7a}
.axis{color:#604096;background:#f6f3fc}.key,strong{color:#5632a1;font-weight:700}
.wide table{min-width:890px}.wide th:first-child{width:34%}.wide :is(td,th):nth-child(2){width:18%}
svg{vertical-align:middle}footer{padding:0 0 32px;font-size:12px}
@media(max-width:620px){header svg{display:none}.split>div,.wide{padding:10px}th,td{padding:10px 3px}
table{font-size:13px}thead,small{font-size:11px}aside{padding:16px}h2{font-size:26px}}
@media print{header,body{background:white}header,header small,.kicker{color:#242038}header svg{display:none}
.wide table{min-width:0;font-size:10px}.wide svg{width:58px}th,td{padding:5px}tr,aside{break-inside:avoid}}
`;

export function report(snapshot: Snapshot): string {
  const { rows, groups } = snapshot;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(snapshot.title)} · Listening report</title><style>${css}</style></head>
<body><header><div><div><div class="kicker">Afterglow · Listening report</div>
<h1>${escape(snapshot.title)}</h1><small>${escape(snapshot.channelId)} · ${rows.length} uploads</small></div>
<svg aria-hidden="true" viewBox="0 0 340 120" fill="none">
  <defs><linearGradient id="sun" x2="0" y2="1"><stop stop-color="#ffe398"/><stop offset="1" stop-color="#fb897a"/></linearGradient></defs>
  <path d="M115 74a55 55 0 1 1 110 0" fill="url(#sun)"/>
  <path d="M0 76h59l5-7 5 13 6-27 6 40 6-26 6 7h154l6-8 6 20 6-36 6 44 6-29 6 9h57" stroke="#ffe2af" stroke-width="2"/>
  <path d="M128 85h84m-72 9h60m-48 9h36m-24 9h12" stroke="#fcac97" stroke-linecap="round" stroke-width="3"/>
</svg></div></header>
<main><aside><h2>Next hour-long mix</h2>${recommendation(snapshot)}</aside>
<section><h2>First week</h2>
<p>Long videos rank by average view time after 50 views. Shorts rank by average percentage viewed after 50 engaged views.</p>
<p>Each video gets seven full days after release in Pacific time. We wait two extra days for data. Durations show minutes and seconds.</p>
<div class="split">${formats.map(f => `<div>${ranking(rows, f)}</div>`).join("")}</div></section>
${groups.length ? `<section><h2>Music, setting and character</h2>
<p>Each group shows the median of qualifying videos’ first week averages. Groups with only one video give limited evidence. Other differences between videos can also affect retention.</p>
<div class="split">${formats.map(f => breakdown(groups, f)).join("")}</div></section>` : ""}
<section><h2>Recent activity</h2>
<p>${escape(snapshot.start)} – ${escape(snapshot.end)} · Requested dates for public videos. YouTube data may lag. A dash means unavailable.</p>
<p>Dots show the watch ratio from start to finish. The dashed line marks 100%. Replays can raise the ratio above it.</p>
${inventory(rows)}</section>
<footer>Private report · Generated ${escape(snapshot.created)} · YouTube Analytics and YouTube Data API</footer>
</main></body></html>`;
}
