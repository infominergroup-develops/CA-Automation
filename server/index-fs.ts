import { loadSecretsIntoEnv, useKeyFromEnv } from './firestore/secrets.ts';

/**
 * Entry point for the Firestore-backed server. Loads secrets (Secret Manager in production), then the app.
 * Config is imported only after that: a static import would read MASTER_KEY before the secrets arrive.
 * Run: npm run start:fs
 */

useKeyFromEnv();
await loadSecretsIntoEnv();
const { config } = await import('./config.ts');
const { createApp } = await import('./firestore/app.ts');
const { acceptStaffUploads, ensureCategories } = await import('./firestore/documents.ts');
const { audit } = await import('./firestore/audit.ts');
const { ensureWorkTypes } = await import('./routes-fs/master.ts');
const { sweepStaleTimers } = await import('./firestore/time.ts');
const { purgeExpiredChallenges } = await import('./firestore/challenges.ts');
const { purgeExpiredSessions } = await import('./firestore/sessions.ts');

await ensureCategories(); // adds any document type introduced by this version
await ensureWorkTypes();
const { ensureUsernames } = await import('./firestore/users.ts');
const named = await ensureUsernames(); // logins made before usernames get one, made from their email
if (named) console.log(`Usernames given to ${named} existing login${named > 1 ? 's' : ''}.`);
const { ensureSuperAdmins } = await import('./firestore/users.ts');
const supers = await ensureSuperAdmins(config.superAdminEmails);
for (const id of supers.made) await audit({ action: 'user.super_admin_given', objectType: 'user', objectId: id, details: { by: 'SUPER_ADMIN_EMAILS' } });
if (supers.skipped) console.warn(`SUPER_ADMIN_EMAILS: ${supers.skipped} email(s) skipped: not exactly one active staff login has them.`);
const { tidyNames } = await import('./firestore/names.ts');
const tidied = await tidyNames(); // names entered before they were tidied on entry: "RAVI KUMAR" -> "Ravi Kumar"
if (tidied) await audit({ action: 'names.tidied', objectType: 'name', details: { count: tidied } });
const accepted = await acceptStaffUploads(); // staff uploads need no review
if (accepted) await audit({ action: 'document.staff_uploads_accepted', objectType: 'document', details: { count: accepted } });

setInterval(() => {
  Promise.all([sweepStaleTimers(), purgeExpiredChallenges(), purgeExpiredSessions()])
    .catch((e) => console.error(`[${new Date().toISOString()}] cleanup`, e));
}, 5 * 60e3).unref();

const server = createApp().listen(config.port, () => {
  console.log(`Infominer portal (Firestore) on http://localhost:${config.port} (${config.isProd ? 'production' : 'development'})`);
});
server.requestTimeout = 0; // Node's 5-minute cap would cut off a large upload on a slow line; nginx in front times out idle ones
