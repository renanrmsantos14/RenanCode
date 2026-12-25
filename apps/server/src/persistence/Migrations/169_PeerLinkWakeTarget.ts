import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Where to send a Wake-on-LAN packet to a linked peer, kept while the peer is asleep. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE peer_environment_links ADD COLUMN wake_json TEXT`;
});
