import { createHash } from "node:crypto";
import { db } from "./db.js";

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

export function readyForListing(seller) {
  return seller.language === "kn" && !!(seller.role && seller.name && seller.business_name &&
    seller.category && seller.area && seller.region && seller.delivery && seller.about);
}

export async function firstInvitation(id, seller) {
  const key = process.env.FLAGSMITH_ENVIRONMENT_KEY;
  if (!key || !readyForListing(seller)) return null;
  const excluded = db.prepare(`SELECT 1 FROM visits WHERE chat_id=?
    UNION ALL SELECT 1 FROM items WHERE chat_id=?
    UNION ALL SELECT 1 FROM first_listing_trials WHERE chat_id=? LIMIT 1`).get(id, id, id);
  if (excluded) return null;
  const identity = createHash("sha256").update("first-listing:" + seller.token).digest("hex");
  try {
    const response = await fetch("https://edge.api.flagsmith.com/api/v1/identities/?identifier=" + identity, {
      headers: { "X-Environment-Key": key }, signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const { flags } = await response.json();
    const flag = flags.find(f => f.feature.name === "first_listing_prompt");
    const variant = flag?.feature_state_value;
    if (flag?.enabled && Object.hasOwn(prompts, variant)) {
      return { text: prompts[variant], buttons: [], variant };
    }
  } catch (err) {
    console.warn("Flagsmith first listing:", err.message);
  }
  return null;
}

export function recordInvitation(id, variant) {
  db.prepare("INSERT OR IGNORE INTO first_listing_trials(chat_id,variant) VALUES(?,?)").run(id, variant);
}
