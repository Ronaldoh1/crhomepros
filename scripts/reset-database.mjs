#!/usr/bin/env node
/**
 * reset-database.mjs — wipe CR Home Pros back to "out of the box"
 * ----------------------------------------------------------------
 * Deletes ALL transaction data (estimates, contracts, invoices, clients,
 * messages, referrals, leads, contacts, projects, public projects, reviews)
 * and ALL client/job-uploaded files in Storage, so the app is exactly as it
 * was handed over, with zero transactions. Document numbering restarts at
 * 0001 automatically once the documents are gone (numbers are derived, not
 * stored in a counter).
 *
 * It does NOT touch website content and config: the `site/`, `blog/`,
 * `team/`, `services/` storage folders, or the `banners` / `site_settings`
 * collections. Those are the website itself, not transactions.
 *
 * SAFETY:
 *   - Prints exactly what it will delete, with live counts, BEFORE deleting.
 *   - Requires you to type a confirmation phrase.
 *   - --dry-run shows the counts and deletes nothing.
 *   - Uses the same Firebase admin credentials the app already uses
 *     (from .env.local). No new setup.
 *
 * RUN (from the repo root, on the machine that has .env.local):
 *   node scripts/reset-database.mjs --dry-run     # see what would go
 *   node scripts/reset-database.mjs               # do it (asks to confirm)
 *
 * CREDENTIALS: by default reads FIREBASE_ADMIN_* from .env.local. If those are
 * missing (e.g. they live only in Vercel as Sensitive values that can't be
 * pulled), point the script at a service-account JSON downloaded from the
 * Firebase console instead — the key stays in native PEM form, no escaping:
 *   node scripts/reset-database.mjs --key-file ./service-account.json --dry-run
 */

import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { readFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

const DRY_RUN = process.argv.includes('--dry-run')

// --key-file ./service-account.json  (optional; overrides env credentials)
function argValue(flag) {
  const i = process.argv.indexOf(flag)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null
}
const KEY_FILE = argValue('--key-file')

// Transaction collections to wipe. Everything a client or job created.
const COLLECTIONS = [
  'admin_documents',  // contracts + invoices
  'field_notes',      // estimates
  'clients',          // client portal records
  'client_messages',  // notes/questions from clients
  'referrals',
  'leads',
  'contacts',         // contact-form submissions
  'past_projects',    // the Projects page records
  'public_projects',  // public gallery entries
  'reviews',
]

// Storage folders to wipe (client/job uploads only). Website assets
// (site/, blog/, team/, services/) are intentionally left alone.
const STORAGE_PREFIXES = [
  'admin/',             // field-estimate photos, generated docs
  'clients/',           // client-uploaded files
  'projects/',          // before/after project photos
  'signed-documents/',  // uploaded signed-doc scans
]

// ── Load env from .env.local (same vars the app uses) ──
function loadEnv() {
  const path = '.env.local'
  if (!existsSync(path)) return
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!m) continue
    let [, k, v] = m
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (!(k in process.env)) process.env[k] = v
  }
}
loadEnv()

// Credentials: a --key-file service-account JSON wins; otherwise env vars.
let projectId, clientEmail, privateKey
if (KEY_FILE) {
  if (!existsSync(KEY_FILE)) {
    console.error(`\n❌ --key-file not found: ${KEY_FILE}\n`)
    process.exit(1)
  }
  let sa
  try {
    sa = JSON.parse(readFileSync(KEY_FILE, 'utf8'))
  } catch (e) {
    console.error(`\n❌ Could not parse ${KEY_FILE} as JSON: ${e?.message || e}\n`)
    process.exit(1)
  }
  projectId = sa.project_id
  clientEmail = sa.client_email
  // Key is already real PEM in the JSON; still normalize any \n just in case.
  privateKey = (sa.private_key || '').replace(/\\n/g, '\n')
  console.log(`ℹ️  Using credentials from ${KEY_FILE}`)
} else {
  projectId = process.env.FIREBASE_ADMIN_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL
  privateKey = (process.env.FIREBASE_ADMIN_PRIVATE_KEY || '').replace(/\\n/g, '\n')
}

// Resolve the storage bucket. The original crhomepros.firebasestorage.app is
// offline (402); the live one is <projectId>.firebasestorage.app. When a
// --key-file is used, always derive from the service account's project and
// ignore any stale/polluted env var. An explicit --bucket wins over everything.
// trim() strips trailing newlines that a `vercel env pull` can bake into values.
let bucketName
const bucketOverride = argValue('--bucket')
if (bucketOverride) {
  bucketName = bucketOverride.trim()
} else if (KEY_FILE) {
  bucketName = `${projectId}.firebasestorage.app`
} else {
  bucketName = (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`).trim()
}
// Final guard: the known-dead bucket name always maps to the live one.
if (bucketName === 'crhomepros.firebasestorage.app') {
  bucketName = 'crhomepros-9309c.firebasestorage.app'
  console.log('ℹ️  Using live bucket crhomepros-9309c.firebasestorage.app (the old one is offline).')
}

if (!projectId || !clientEmail || !privateKey) {
  console.error('\n❌ Missing Firebase admin credentials.')
  console.error('   Either set FIREBASE_ADMIN_PROJECT_ID / FIREBASE_ADMIN_CLIENT_EMAIL / FIREBASE_ADMIN_PRIVATE_KEY in .env.local,')
  console.error('   or pass a service-account JSON:  --key-file ./service-account.json\n')
  process.exit(1)
}

if (!getApps().length) {
  initializeApp({ credential: cert({ projectId, clientEmail, privateKey }), storageBucket: bucketName })
}
const db = getFirestore()
const bucket = getStorage().bucket()

const ask = (q) => new Promise((res) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  rl.question(q, (a) => { rl.close(); res(a.trim()) })
})

async function countCollection(name) {
  const snap = await db.collection(name).count().get().catch(async () => {
    // fallback if count() unavailable
    const s = await db.collection(name).get(); return { data: () => ({ count: s.size }) }
  })
  return snap.data().count
}

async function deleteCollection(name) {
  let deleted = 0
  while (true) {
    const snap = await db.collection(name).limit(400).get()
    if (snap.empty) break
    const batch = db.batch()
    snap.docs.forEach((d) => batch.delete(d.ref))
    await batch.commit()
    deleted += snap.size
    process.stdout.write(`\r   ${name}: deleted ${deleted}…`)
  }
  process.stdout.write(`\r   ${name}: deleted ${deleted}            \n`)
  return deleted
}

async function countStorage(prefix) {
  const [files] = await bucket.getFiles({ prefix })
  return files.length
}

async function deleteStorage(prefix) {
  let files
  try {
    ;[files] = await bucket.getFiles({ prefix })
  } catch (e) {
    console.log(`   ${prefix} — skipped (bucket "${bucketName}" not reachable: ${e?.message || e})`)
    return 0
  }
  let n = 0
  for (const f of files) { await f.delete().catch(() => {}); n++; if (n % 20 === 0) process.stdout.write(`\r   ${prefix}: deleted ${n}…`) }
  process.stdout.write(`\r   ${prefix}: deleted ${n}            \n`)
  return n
}

async function main() {
  console.log(`\n${DRY_RUN ? '🔎 DRY RUN — nothing will be deleted' : '⚠️  LIVE RUN'}`)
  console.log(`   Project: ${projectId}`)
  console.log(`   Bucket:  ${bucketName}\n`)

  console.log('Collections to clear:')
  let totalDocs = 0
  for (const c of COLLECTIONS) {
    const n = await countCollection(c).catch(() => 0)
    totalDocs += n
    console.log(`   ${c.padEnd(18)} ${n} records`)
  }
  console.log('\nStorage folders to clear:')
  let totalFiles = 0
  for (const p of STORAGE_PREFIXES) {
    const n = await countStorage(p).catch(() => 0)
    totalFiles += n
    console.log(`   ${p.padEnd(18)} ${n} files`)
  }
  console.log(`\n   TOTAL: ${totalDocs} records + ${totalFiles} files`)
  console.log('\nLeaving UNTOUCHED: site/, blog/, team/, services/ storage; banners & site_settings collections.\n')

  if (DRY_RUN) { console.log('Dry run complete. Re-run without --dry-run to actually clear.\n'); process.exit(0) }
  if (totalDocs === 0 && totalFiles === 0) { console.log('Already empty — nothing to do.\n'); process.exit(0) }

  const phrase = 'RESET CR HOME PROS'
  console.log('This permanently deletes the data above. It cannot be undone.')
  const a = await ask(`Type exactly "${phrase}" to proceed: `)
  if (a !== phrase) { console.log('\nCancelled — nothing was deleted.\n'); process.exit(0) }

  console.log('\nClearing collections…')
  for (const c of COLLECTIONS) await deleteCollection(c)
  console.log('\nClearing storage…')
  for (const p of STORAGE_PREFIXES) await deleteStorage(p)

  console.log('\n✅ Done. The database is back to zero. Document numbering will restart at 0001.\n')
  process.exit(0)
}

main().catch((e) => { console.error('\n❌ Failed:', e?.message || e, '\n'); process.exit(1) })
