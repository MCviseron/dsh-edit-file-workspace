#!/usr/bin/env node
/**
 * Check whether this plugin still matches the DeepSeek Harness it runs on.
 *
 * The plugin reaches the host through a small, explicit API surface
 * (`ctx.sessionPersistence.list/stat/locate`, `ctx.workspaceRegistry`,
 * `ctx.sessionProjectionCache`, `ctx.sessionQuery.readSession`,
 * `ctx.webServer.register`). Those live in `lib/` bundles that ship inside the
 * desktop app, so "is it still compatible?" is a byte question, not a version
 * question: we fingerprint the exact files and compare.
 *
 * Verdicts (also the exit code):
 *   0  compatible      — every tracked file matches a verified release
 *   2  widen-ranges    — new release, contracts byte-identical → only widen peer ranges
 *   3  review-required — a tracked contract file changed → read the diff before shipping
 *   1  check-failed    — the feed, npm or the install could not be read
 *
 * Usage:
 *   node scripts/check-dsh-version.mjs [--json] [--no-download] [--channel nightly]
 *                                      [--installed <version>] [--app-dir <dir>]
 */
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BASELINE_FILE, fetchPackageFiles, latestFromFeed, sha } from './compat-lib.mjs'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback
}

/**
 * Locate the installed desktop runtime.
 *
 * Runtimes live under <DSH_HOME>/dsh-runtimes, and DSH_HOME is unset in a bare
 * shell, so `~/.dsh` is the reliable default: without it this reported
 * `installed: unknown` on a perfectly normal install.
 *
 * The shipped Electron archive is asked FIRST: it is the code that actually
 * runs, while `runtime.json` is written by the installer and survives an
 * in-place update (0.3.0-rc.1 was installed over a home still carrying
 * `desktopVersion: 0.2.2-rc.5`). `runtime.json` stays as the fallback for a
 * layout where the archive is not where we expect it.
 */
function installedRuntime(appDir) {
  const bundled = desktopVersionFromArchive(appDir)
  if (bundled !== undefined) return { version: bundled, home: appDir }
  const homes = [process.env.DSH_HOME, join(homedir(), '.dsh')]
    .filter(home => typeof home === 'string' && home !== '')
  for (const home of homes) {
    const candidate = join(home, 'dsh-runtimes', 'dsh-primary-runtime', 'runtime.json')
    if (!existsSync(candidate)) continue
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'))
      if (typeof parsed.desktopVersion === 'string') return { version: parsed.desktopVersion, home }
    } catch {
      // Keep looking: a half-written runtime.json must not fail the check.
    }
  }
  // Legacy layouts that keep the runtime beside the app instead of under the home.
  const beside = join(appDir, '..', 'dsh-runtimes', 'dsh-primary-runtime', 'runtime.json')
  if (existsSync(beside)) {
    try {
      const parsed = JSON.parse(readFileSync(beside, 'utf8'))
      if (typeof parsed.desktopVersion === 'string') return { version: parsed.desktopVersion, home: appDir }
    } catch {
      // Fall through to unknown.
    }
  }
  return undefined
}

/**
 * Read the desktop version straight out of the shipped app bundle.
 *
 * An asar is a JSON index followed by the concatenated file bodies, so the
 * root `package.json` is readable with two reads and no unpacking. Any
 * malformed archive reads as `undefined`: a version probe must never be the
 * reason a check fails.
 */
function desktopVersionFromArchive(appDir) {
  let handle
  try {
    handle = openSync(join(appDir, 'resources', 'app.asar'), 'r')
    const head = Buffer.alloc(8)
    readSync(handle, head, 0, 8, 0)
    const headerSize = head.readUInt32LE(4)
    const headerBytes = Buffer.alloc(headerSize)
    readSync(handle, headerBytes, 0, headerSize, 8)
    const jsonLength = headerBytes.readUInt32LE(4)
    const index = JSON.parse(headerBytes.subarray(8, 8 + jsonLength).toString('utf8'))
    const manifest = index.files?.['package.json']
    if (manifest === undefined) return undefined
    const size = Number(manifest.size)
    const body = Buffer.alloc(size)
    readSync(handle, body, 0, size, 8 + headerSize + Number(manifest.offset))
    const parsed = JSON.parse(body.toString('utf8'))
    return typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  } finally {
    if (handle !== undefined) {
      try {
        closeSync(handle)
      } catch {
        // A leaked read handle on a probe is not worth failing the check over.
      }
    }
  }
}

async function main() {
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))
  const channel = option('--channel', 'nightly')
  const runtime = installedRuntime(option('--app-dir', 'D:\\DeepSeek Harness'))
  const installed = option('--installed', runtime?.version)
  const latest = await latestFromFeed(channel)
  const verified = [...baseline.verifiedVersions]
  const reviewed = [...(baseline.reviewedVersions ?? [])]
  const reference = verified.at(-1)

  // `basis` says which evidence cleared the release: byte-identical fingerprints,
  // or a symbol-level review recorded in docs/dsh-compat.json.
  const report = {
    channel, installed, dshHome: runtime?.home, latest, reference, verified, reviewed,
    verdict: 'compatible', basis: 'fingerprint', changed: [], missing: [], exit: 0,
  }

  if (verified.includes(latest)) {
    report.verdict = 'compatible'
    report.basis = 'fingerprint'
    report.exit = 0
  } else if (reviewed.includes(latest)) {
    report.verdict = 'compatible'
    report.basis = 'symbol-review'
    report.review = baseline.reviews?.[latest]
    report.exit = 0
  } else if (flag('--no-download')) {
    report.verdict = 'review-required'
    report.exit = 3
    report.changed = [`(downloads disabled: cannot fingerprint ${latest})`]
  } else {
    const expected = baseline.fingerprints[reference]
    for (const [key, hash] of Object.entries(expected)) {
      const slash = key.indexOf('/')
      const pkg = key.slice(0, slash)
      const file = key.slice(slash + 1)
      try {
        const files = await fetchPackageFiles(pkg, latest)
        const body = files.get('package/' + file)
        if (body === undefined) {
          report.missing.push(key)
          continue
        }
        if (sha(body) !== hash) report.changed.push(key)
      } catch (error) {
        report.verdict = 'check-failed'
        report.exit = 1
        report.error = String(error)
        break
      }
    }
    if (report.verdict !== 'check-failed') {
      const clean = report.changed.length === 0 && report.missing.length === 0
      report.verdict = clean ? 'widen-ranges' : 'review-required'
      report.exit = clean ? 2 : 3
    }
  }

  if (flag('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`DSH installed  : ${installed ?? 'unknown'}${report.dshHome === undefined ? '' : '  (' + report.dshHome + ')'}`)
    console.log(`DSH latest     : ${latest} (${channel})`)
    console.log(`Fingerprint-ok : ${verified.join(', ')}`)
    if (reviewed.length > 0) console.log(`Symbol-reviewed: ${reviewed.join(', ')}`)
    console.log(`Verdict        : ${report.verdict}${report.verdict === 'compatible' ? '  [' + report.basis + ']' : ''}`)
    if (report.review !== undefined) console.log(`Review note    : ${report.review}`)
    if (report.changed.length > 0) {
      console.log('Changed contract files:')
      for (const file of report.changed) console.log('  - ' + file)
    }
    if (report.missing.length > 0) {
      console.log('Files no longer published:')
      for (const file of report.missing) console.log('  - ' + file)
    }
    if (report.error !== undefined) console.log('Error          : ' + report.error)
    console.log(report.exit === 0
      ? '\nNo action needed: this plugin needs no change for the latest release.'
      : report.exit === 2
        ? '\nAction: widen the peer ranges, record the fingerprints, rebuild, release a patch.'
        : report.exit === 3
          ? '\nAction: read the diff for the files above before changing anything.'
          : '\nAction: fix the check environment (feed / npm / install path).')
  }
  process.exit(report.exit)
}

main().catch((error) => {
  console.error('check failed: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
})
