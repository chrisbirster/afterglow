export type Creative = {
  code: string;
  file: string;
  format: "Short" | "Long";
  music: string;
  setting: string;
  character: string;
};

// The upload kit pairs 01–08 with excerpts 09–16. The last four Pip Shorts have
// their own scores and visit several locations, regardless of their related video.
type Release = [stem: string, seconds: number, title: string, music: string, setting: string];
const pip: Release[] = [
  ["01-Last-Train-to-Lantern-Vale", 1500,
    "Last Train to Lantern Vale | 25 Minutes of Rainy Lofi Study Beats", "Lofi beats", "Rainy train"],
  ["02-Blue-Hour-Miami", 1200,
    "Blue Hour Miami | 20 Minutes of Synthwave for Coding", "Synthwave", "Miami rooftop"],
  ["03-Snowfall-at-the-Bookshop", 900,
    "Snowfall at the Bookshop | 15 Minutes of Cozy Jazz for Reading", "Jazz", "Snowy bookshop"],
  ["04-Sleep-by-the-Lighthouse", 1800,
    "Sleep by the Lighthouse | 30 Minutes of Ocean Waves and Ambient Music", "Ambient", "Lighthouse"],
  ["05-Orbital-Post-Office", 900,
    "Orbital Post Office | 15 Minutes of Chill Electronic Music for Gaming", "Chill electronic", "Orbital post office"],
  ["06-Greenhouse-Morning", 720,
    "Greenhouse Morning | 12 Minutes of Coffee Jazz and Soft Guitar", "Jazz", "Greenhouse"],
  ["07-A-Page-by-the-Fire", 1200,
    "A Page by the Fire | 20 Minutes of Soft Piano and Fireplace Sounds", "Soft piano", "Fireplace"],
  ["08-Midnight-Spin", 600,
    "Midnight Spin | 10 Minutes of Lofi House for a Late-Night Reset", "Lofi house", "Laundromat"],
  ["09-One-Stop-to-Focus", 25,
    "Pip promised to stay awake for one study session", "Lofi beats", "Rainy train"],
  ["10-Side-B", 20,
    "I found a cassette that sounds like August", "Synthwave", "Miami rooftop"],
  ["11-Counting-Snowflakes", 20,
    "The bookshop hired a cat to count snowflakes", "Jazz", "Snowy bookshop"],
  ["12-Make-a-Wish", 20,
    "Wait for the shooting star above the lighthouse", "Ambient", "Lighthouse"],
  ["13-Interplanetary-Delivery", 22.5,
    "One last letter. No street. No planet.", "Chill electronic", "Orbital post office"],
  ["14-The-Breakfast-Inspector", 22.5,
    "The café has a very particular breakfast inspector", "Jazz", "Greenhouse"],
  ["15-Dear-Notebook", 19,
    "A quiet writing prompt for the end of the day", "Soft piano", "Fireplace"],
  ["16-Missing-Sock", 16.7,
    "Two socks went in. The only witness is a cat.", "Lofi house", "Laundromat"],
  ["17-Three-Reading-Spots", 18,
    "Which of these three reading spots would you keep?", "Jazz", "Multiple locations"],
  ["18-Pick-Your-Night-Shift", 24,
    "Pick your night shift with Pip", "Synthpop", "Multiple locations"],
  ["19-Pips-Day-Off", 20,
    "A day off, according to an orange cat", "Pizzicato", "Multiple locations"],
  ["20-The-Letter-Home", 24,
    "Pip found a letter I recognized before I opened it", "Music box", "Multiple locations"],
];

function normalize(title: string) {
  return title.normalize("NFKD").toLowerCase()
    .replace(/\p{M}|['’]/gu, "")
    .replace(/\s*#shorts\s*$/, "")
    .replace(/\.mp4\s*$/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

type Source = { creative: Creative; aliases: string[]; seconds?: number };

const sources: Source[] = pip.map(([stem, seconds, title, music, setting]) => ({
  creative: {
    code: stem.slice(0, 2), file: stem + ".mp4", format: seconds > 180 ? "Long" : "Short",
    music, setting, character: "Pip",
  },
  aliases: [stem, stem.slice(3), title].map(normalize),
  seconds,
}));

// A carol title alone cannot identify Bongo's version.
for (const [code, stem] of [
  ["21", "Bongo-Jingle-Bells"],
  ["22", "Bongo-Silent-Night"],
  ["23", "Bongo-O-Christmas-Tree"],
] as const) {
  sources.push({
    creative: {
      code, file: stem + ".mp4", format: "Short", music: "Christmas carol", setting: "Christmas", character: "Bongo",
    },
    aliases: [normalize(stem)],
  });
}

export const catalog: Creative[] = sources.map(({ creative }) => creative);

/** Match a complete title or filename. Leave renamed uploads and longer edits for a video ID override. */
export function classify(title: string, seconds: number): Creative | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const key = normalize(title);
  const matches = sources.filter((source) =>
    source.aliases.includes(key) &&
    (source.seconds ? Math.abs(seconds - source.seconds) <= 2 : seconds <= 180),
  );
  if (matches.length === 1) return matches[0]?.creative;
}
