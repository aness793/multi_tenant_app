// Prints the SQL Better Auth needs for the plugins enabled in src/lib/auth.ts.
// It compares against the database in DATABASE_URL and prints only what is MISSING.
//
//   first time:      run against an EMPTY database  -> full schema (this made migrations/1700000000000_better-auth.sql)
//   after upgrades:  run against your migrated DB   -> only the diff, paste it into a NEW migration file
import { getMigrations } from "better-auth/db/migration";
import { auth } from "../src/lib/auth";

const { compileMigrations, toBeCreated, toBeAdded, schemaProblems } = await getMigrations(auth.options);
if (schemaProblems.length) console.error("-- schema problems:", schemaProblems);
if (!toBeCreated.length && !toBeAdded.length) {
  console.error("-- schema already up to date");
} else {
  console.log(await compileMigrations());
}
process.exit(0);
