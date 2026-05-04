const { spawn } = require('child_process');
const fs = require('fs/promises');
const path = require('path');

const MS_PER_MONTH = 1000 * 60 * 60 * 24 * 30;

const DEFAULT_SETTINGS = {
  staleMonths: 3,
  // Branches never analyzed as stale candidates (long-lived / shared).
  protectedBranches: ['main', 'master', 'staging', 'prod', 'production', 'develop'],
  // Branches that feature branches are expected to merge into. Only these are
  // used for is-ancestor / unmerged-commit / PR-merge comparisons. main/master
  // are NOT here by default — typical workflow merges features into staging.
  mergeTargets: ['staging', 'prod', 'production', 'develop'],
  includeRemotes: true,
  treatReleaseAsProtected: true,
};

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout && child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr && child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const git = (cwd, args) => run('git', ['-C', cwd, ...args]);

function monthsSince(dateStr) {
  if (!dateStr) return null;
  const t = new Date(dateStr).getTime();
  if (Number.isNaN(t)) return null;
  return (Date.now() - t) / MS_PER_MONTH;
}

async function pathExists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function shortBranchName(name) {
  return name.startsWith('origin/') ? name.slice('origin/'.length) : name;
}

function matchesBitbucketMerge(subject, branchName) {
  const b = escapeRegex(shortBranchName(branchName));
  const patterns = [
    new RegExp(`Merged in ${b}\\b`, 'i'),
    new RegExp(`from ${b}\\b.*\\bto\\b`, 'i'),
    new RegExp(`pull request.*\\b${b}\\b`, 'i'),
  ];
  return patterns.some((re) => re.test(subject));
}

// Resolve a list of configured branch names to concrete refs present in the repo,
// in the given priority order. Local refs are preferred over remote ones.
function resolveRefs(branchRefs, names) {
  const result = [];
  for (const name of names) {
    const local = branchRefs.find((r) => r.name === name && !r.remote);
    if (local) { result.push(local.fullName); continue; }
    const remote = branchRefs.find((r) => r.name === name && r.remote);
    if (remote) result.push(remote.fullName);
  }
  return result;
}

async function listBranchRefs(cwd, includeRemotes) {
  const refspecs = ['refs/heads/'];
  if (includeRemotes) refspecs.push('refs/remotes/origin/');
  const res = await git(cwd, [
    'for-each-ref',
    '--format=%(refname)|%(refname:short)|%(committerdate:iso8601)|%(objectname)|%(authorname)',
    ...refspecs,
  ]);
  if (res.code !== 0) throw new Error(`git for-each-ref failed: ${res.stderr}`);

  const refs = res.stdout.split('\n').filter(Boolean).map((line) => {
    const [refname, short, date, sha, author] = line.split('|');
    const remote = refname.startsWith('refs/remotes/');
    return {
      fullName: short,
      name: remote ? short.replace(/^origin\//, '') : short,
      remote,
      lastCommitDate: date,
      sha,
      author,
    };
  }).filter((r) => r.name !== 'HEAD');

  const byName = new Map();
  for (const r of refs) {
    const existing = byName.get(r.name);
    if (!existing || (existing.remote && !r.remote)) byName.set(r.name, r);
  }
  return [...byName.values()];
}

async function getFinalBranchMerges(cwd, finalBranchRef) {
  const res = await git(cwd, ['log', finalBranchRef, '--merges', '--format=%cI%x09%s']);
  if (res.code !== 0) return [];
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [date, ...rest] = line.split('\t');
    return { date, subject: rest.join('\t') };
  });
}

function isProtected(name, settings) {
  if (settings.protectedBranches.includes(name)) return true;
  if (settings.treatReleaseAsProtected && name.startsWith('release/')) return true;
  return false;
}

// Pick the most informative final branch for a given candidate, given precomputed
// per-final evaluations. Priority:
//   1. Finals where the candidate is fully merged (is-ancestor=true), preferring
//      the one with the most recent matching PR-merge commit, tiebreak: user order.
//   2. Otherwise, the final with the smallest unmerged-commit count (closest fork
//      point), tiebreak: user order.
function pickBestFinalEval(evals) {
  const sorted = [...evals].sort((a, b) => {
    if (a.merged !== b.merged) return a.merged ? -1 : 1;
    if (a.merged) {
      if (!!a.lastMerge !== !!b.lastMerge) return a.lastMerge ? -1 : 1;
      if (a.lastMerge && b.lastMerge) {
        return new Date(b.lastMerge.date) - new Date(a.lastMerge.date);
      }
      return a.priority - b.priority;
    }
    const au = a.uniqueCommits == null ? Infinity : a.uniqueCommits;
    const bu = b.uniqueCommits == null ? Infinity : b.uniqueCommits;
    if (au !== bu) return au - bu;
    return a.priority - b.priority;
  });
  return sorted[0];
}

async function analyzeRepo(srcPath, { onProgress = () => {}, signal, settings: userSettings } = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(userSettings || {}) };
  const aborted = () => signal && signal.aborted;
  const checkAbort = () => {
    if (aborted()) {
      const err = new Error('Analysis cancelled');
      err.cancelled = true;
      throw err;
    }
  };

  if (!(await pathExists(path.join(srcPath, '.git')))) {
    throw new Error(`Not a git repository: ${srcPath}`);
  }

  const projectName = path.basename(srcPath);
  const copyPath = path.join(path.dirname(srcPath), `${projectName}_analysis`);

  try {
    onProgress({ phase: 'preparing', message: 'Preparing analysis copy...' });
    if (await pathExists(copyPath)) await fs.rm(copyPath, { recursive: true, force: true });
    checkAbort();

    onProgress({ phase: 'copying', message: `Copying repository to ${copyPath}...` });
    await fs.cp(srcPath, copyPath, { recursive: true });
    checkAbort();

    onProgress({ phase: 'checking', message: 'Verifying copy integrity...' });
    const status = await git(copyPath, ['status', '--porcelain']);
    if (status.code !== 0) throw new Error(`git status failed: ${status.stderr}`);

    onProgress({ phase: 'enumerating', message: 'Listing branches...' });
    const allRefs = await listBranchRefs(copyPath, settings.includeRemotes);

    const targetRefs = resolveRefs(allRefs, settings.mergeTargets);
    if (targetRefs.length === 0) {
      throw new Error(`No merge-target branch found in repo. Configured targets: ${settings.mergeTargets.join(', ')}`);
    }

    const candidates = allRefs.filter(
      (r) => !isProtected(r.name, settings) && !targetRefs.includes(r.fullName),
    );

    onProgress({ phase: 'enumerating', message: `Scanning merge history of ${targetRefs.length} target branch(es)...` });
    const mergesByFinal = new Map();
    for (const f of targetRefs) {
      checkAbort();
      mergesByFinal.set(f, await getFinalBranchMerges(copyPath, f));
    }

    const results = [];
    let i = 0;
    for (const b of candidates) {
      checkAbort();
      i += 1;
      onProgress({
        phase: 'analyzing',
        current: i,
        total: candidates.length,
        branch: b.fullName,
        message: `Analyzing ${b.fullName} (${i}/${candidates.length})`,
      });

      const ageMonths = monthsSince(b.lastCommitDate);

      const evals = [];
      for (let idx = 0; idx < targetRefs.length; idx++) {
        const f = targetRefs[idx];
        const isAncestor = await git(copyPath, ['merge-base', '--is-ancestor', b.fullName, f]);
        const merged = isAncestor.code === 0;
        const uniqueRes = await git(copyPath, ['rev-list', '--count', `${f}..${b.fullName}`]);
        const uniqueCommits = uniqueRes.code === 0 ? parseInt(uniqueRes.stdout.trim(), 10) || 0 : null;
        const matches = (mergesByFinal.get(f) || []).filter((m) => matchesBitbucketMerge(m.subject, b.name));
        const lastMerge = matches.length
          ? matches.reduce((max, m) => (new Date(m.date) > new Date(max.date) ? m : max), matches[0])
          : null;
        evals.push({ final: f, priority: idx, merged, uniqueCommits, lastMerge });
      }

      const best = pickBestFinalEval(evals);
      const lastPrAgeMonths = best.lastMerge ? monthsSince(best.lastMerge.date) : null;

      const reasons = [];
      const ageOld = ageMonths !== null && ageMonths >= settings.staleMonths;
      const prOld = !best.lastMerge || (lastPrAgeMonths !== null && lastPrAgeMonths >= settings.staleMonths);
      const noUnique = best.uniqueCommits === 0;
      const mergedOrNoUnique = best.merged || noUnique;

      if (ageOld) reasons.push(`last commit ${ageMonths.toFixed(1)} months old`);
      if (best.merged) reasons.push(`fully merged into ${best.final}`);
      else if (noUnique) reasons.push(`no unique commits vs ${best.final}`);
      if (best.lastMerge) reasons.push(`merged via PR ${lastPrAgeMonths.toFixed(1)} months ago into ${best.final}`);
      else reasons.push('no merge-PR commit found');

      const stale = ageOld && prOld && mergedOrNoUnique;

      results.push({
        name: b.fullName,
        remote: b.remote,
        author: b.author,
        lastCommitDate: b.lastCommitDate,
        ageMonths,
        finalBranch: best.final,
        merged: best.merged,
        uniqueCommits: best.uniqueCommits,
        lastPrMergeDate: best.lastMerge ? best.lastMerge.date : null,
        lastPrSubject: best.lastMerge ? best.lastMerge.subject : null,
        lastPrAgeMonths,
        stale,
        reasons,
      });
    }

    results.sort((a, b) => {
      if (a.stale !== b.stale) return a.stale ? -1 : 1;
      return (b.ageMonths || 0) - (a.ageMonths || 0);
    });

    return {
      projectName,
      srcPath,
      analyzedAt: new Date().toISOString(),
      finalBranch: targetRefs[0],
      finalBranches: targetRefs,
      settingsUsed: settings,
      staleCount: results.filter((r) => r.stale).length,
      totalAnalyzed: results.length,
      branches: results,
    };
  } finally {
    onProgress({ phase: 'cleanup', message: 'Cleaning up analysis copy...' });
    if (await pathExists(copyPath)) {
      await fs.rm(copyPath, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { analyzeRepo, DEFAULT_SETTINGS };
