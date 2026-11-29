// Simulated traffic for the first-listing experiment.
// Each simulated seller goes through the same Flagsmith calls as the bot:
// evaluate first_listing_prompt -> record the exposure -> maybe record the conversion.
// The publish rates below are ASSUMPTIONS for the simulation, not measured behaviour.
//
//   node scripts/simulate-first-listing.js [sellers] [typeFirstRate] [voiceFirstRate]
//   e.g. node scripts/simulate-first-listing.js 400 0.40 0.52
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { Flagsmith } from "@flagsmith/nodejs";

const FLAG = "first_listing_prompt";
const EVENT = process.env.FLAGSMITH_CONVERSION_EVENT || "first_listing_published";
const [n = 400, typeRate = 0.40, voiceRate = 0.52] = process.argv.slice(2).map(Number);
const rate = { type_first: typeRate, voice_first: voiceRate };

if (!process.env.FLAGSMITH_ENVIRONMENT_KEY) {
  console.error("Set FLAGSMITH_ENVIRONMENT_KEY in .env first."); process.exit(1);
}
const fs = new Flagsmith({ environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY, enableEvents: true });
const tally = { type_first: { shown: 0, published: 0 }, voice_first: { shown: 0, published: 0 } };
let skipped = 0;

async function seller() {
  const identity = "sim-" + randomUUID();
  const flag = (await fs.getIdentityFlags(identity)).getFlag(FLAG);
  const variant = flag?.value;
  if (!flag?.enabled || !flag.experiment?.inExperiment || !tally[variant]) { skipped++; return; }
  fs.trackExposureEvent(FLAG, { identifier: identity, value: variant, metadata: { simulated: true } });
  tally[variant].shown++;
  if (Math.random() < rate[variant]) {
    fs.trackEvent(EVENT, { identifier: identity, metadata: { simulated: true, variant } });
    tally[variant].published++;
  }
}

console.log(`Simulating ${n} sellers. Assumed publish rates: type_first ${typeRate}, voice_first ${voiceRate}`);
const queue = Array.from({ length: n }, (_, i) => i);
await Promise.all(Array.from({ length: 8 }, async () => {
  while (queue.length) { queue.pop(); try { await seller(); } catch (e) { skipped++; console.warn(e.message); } }
}));
await fs.flushEvents();
await fs.close();
console.table(Object.entries(tally).map(([variant, t]) =>
  ({ variant, shown: t.shown, published: t.published, percent: t.shown ? +(100 * t.published / t.shown).toFixed(1) : null })));
if (skipped) console.log(`${skipped} sellers not enrolled or failed (flag off, outside rollout, or network).`);
console.log("Events sent to Flagsmith. Results appear on the experiment page after processing.");
