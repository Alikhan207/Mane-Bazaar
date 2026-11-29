import { db } from "./src/db.js";
import "./src/first-listing.js";

console.table(db.prepare(`
  WITH variants(variant) AS (VALUES ('type_first'), ('voice_first'))
  SELECT variant, count(chat_id) AS shown, count(published_at) AS published,
    round(100.0*count(published_at)/nullif(count(chat_id),0),1) AS percent
  FROM variants LEFT JOIN first_listing_trials USING(variant) GROUP BY variant
`).all());
