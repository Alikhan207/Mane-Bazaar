import { createHash } from "node:crypto";
import { Flagsmith } from "@flagsmith/nodejs";
import { db } from "./db.js";

// Flagsmith experiment: does a voice-first invitation help more new Kannada
// sellers publish their first listing than a typing-first one?
export const FLAG = "first_listing_prompt";
// Must match the event name of the "First listing published" metric in Flagsmith.
export const CONVERSION_EVENT = process.env.FLAGSMITH_CONVERSION_EVENT || "first_listing_published";

const prompts = {
  type_first: "ಇಂದು ಏನು ಮಾರುತ್ತಿದ್ದೀರಿ? ವಸ್ತುವಿನ ಹೆಸರು, ಬೆಲೆ ಮತ್ತು ಪ್ರಮಾಣವನ್ನು ಕನ್ನಡದಲ್ಲಿ ಟೈಪ್ ಮಾಡಿ. ಬೇಕಿದ್ದರೆ ಧ್ವನಿ ಸಂದೇಶವನ್ನೂ ಕಳುಹಿಸಬಹುದು.",
  voice_first: "ಇಂದು ಏನು ಮಾರುತ್ತಿದ್ದೀರಿ? ವಸ್ತುವಿನ ಹೆಸರು, ಬೆಲೆ ಮತ್ತು ಪ್ರಮಾಣವನ್ನು ಕನ್ನಡದಲ್ಲಿ ಧ್ವನಿ ಸಂದೇಶವಾಗಿ ಕಳುಹಿಸಿ. ಬೇಕಿದ್ದರೆ ಟೈಪ್ ಕೂಡ ಮಾಡಬಹುದು.",
};

db.exec(`
  CREATE TABLE IF NOT EXISTS first_listing_trials (
    chat_id TEXT PRIMARY KEY, variant TEXT NOT NULL,
    shown_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, published_at TEXT
  );
  CREATE TRIGGER IF NOT EXISTS record_first_listing AFTER INSERT ON items
  BEGIN
    UPDATE first_listing_trials SET published_at=CURRENT_TIMESTAMP
    WHERE chat_id=NEW.chat_id AND published_at IS NULL;
  END;
`);
// Columns added for Flagsmith events (older databases get them here).
for (const col of ["identity TEXT", "in_experiment INTEGER DEFAULT 0", "conversion_sent INTEGER DEFAULT 0"]) {
  try { db.exec(`ALTER TABLE first_listing_trials ADD COLUMN ${col}`); } catch {}
}

let client = null;
export function flagsmith() {
  const key = process.env.FLAGSMITH_ENVIRONMENT_KEY;
  if (!key) return null;
  if (!client) client = new Flagsmith({ environmentKey: key, enableEvents: true, requestTimeoutSeconds: 4 });
  return client;
}

// The Flagsmith identity: a stable hash, so no phone number or chat id leaves the app.
export const identityFor = (token) => createHash("sha256").update("first-listing:" + token).digest("hex");

export function readyForListing(seller) {
  return seller.language === "kn" && !!(seller.role && seller.name && seller.business_name &&
    seller.category && seller.area && seller.region && seller.delivery && seller.about);
}

// Evaluate the flag for a new seller. No exposure is recorded here: that happens
// in recordInvitation, once Telegram has actually delivered the message.
export async function firstInvitation(id, seller) {
  const fs = flagsmith();
  if (!fs || !readyForListing(seller)) return null;
  const excluded = db.prepare(`SELECT 1 FROM visits WHERE chat_id=?
    UNION ALL SELECT 1 FROM items WHERE chat_id=?
    UNION ALL SELECT 1 FROM first_listing_trials WHERE chat_id=? LIMIT 1`).get(id, id, id);
  if (excluded) return null;
  const identity = identityFor(seller.token);
  try {
    const flag = (await fs.getIdentityFlags(identity)).getFlag(FLAG);
    const variant = flag?.value;
    if (flag?.enabled && Object.hasOwn(prompts, variant)) {
      return { text: prompts[variant], buttons: [], variant, identity,
        inExperiment: !!flag.experiment?.inExperiment, variantKey: flag.variant, experimentId: flag.experiment?.id };
    }
  } catch (err) {
    console.warn("Flagsmith first listing:", err.message);
  }
  return null;
}

// Called after Telegram accepts the invitation: this is the exposure.
export function recordInvitation(id, inv) {
  db.prepare("INSERT OR IGNORE INTO first_listing_trials(chat_id,variant,identity,in_experiment) VALUES(?,?,?,?)")
    .run(id, inv.variant, inv.identity, inv.inExperiment ? 1 : 0);
  const fs = flagsmith();
  if (fs && inv.inExperiment && inv.variantKey !== undefined) {
    // Same payload the SDK's getExperimentFlag sends: the variant key and the experiment id.
    fs.trackExposureEvent(FLAG, { identifier: inv.identity, value: inv.variantKey, metadata: { experiment_id: inv.experimentId } });
    fs.flushEvents().catch((e) => console.warn("Flagsmith flush:", e.message));
  }
}

// Called after each reply: if this seller's first item was just saved, send the conversion once.
export function reportFirstListing(id) {
  const t = db.prepare(`SELECT identity, variant FROM first_listing_trials
    WHERE chat_id=? AND published_at IS NOT NULL AND conversion_sent=0 AND in_experiment=1`).get(id);
  const fs = flagsmith();
  if (!t || !fs) return;
  fs.trackEvent(CONVERSION_EVENT, { identifier: t.identity, metadata: { variant: t.variant } });
  db.prepare("UPDATE first_listing_trials SET conversion_sent=1 WHERE chat_id=?").run(id);
  fs.flushEvents().catch((e) => console.warn("Flagsmith flush:", e.message));
}

export async function closeFlagsmith() {
  if (client) await client.close();
}
