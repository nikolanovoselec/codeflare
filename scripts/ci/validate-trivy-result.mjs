#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Owner-authorized temporary exception for npm's bundled copy only. npm and
// pacote still require tar 7's Node stream API. Remove these entries once the
// image can ship a compatible fixed npm runtime. The IDE copy is patched.
const REVIEWED_FINDINGS = [118, 119, 229, 230, 231, 234, 235, 236, 238, 239, 240, 241, 244, 245, 246, 247, 248, 249, 250, 251, 252].map(id => ({
  target: 'Node.js',
  vulnerabilityId: `CVE-2026-140${id}`,
  packageName: 'tar',
  packagePath: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
  packagePurl: 'pkg:npm/tar@7.5.24',
  installedVersion: '7.5.24',
  fixedVersion: id === 240 ? '8.0.2' : '8.0.0',
  severity: 'HIGH',
  expiresAt: '2026-12-09T00:00:00Z',
}));

function isExpired({ expiresAt }, now) {
  return expiresAt !== undefined && !(now < new Date(expiresAt));
}

function matchesReviewedFinding(reviewed, finding) {
  const targetMatches = reviewed.targetPattern
    ? new RegExp(reviewed.targetPattern).test(finding.target)
    : reviewed.target === finding.target;
  return targetMatches
    && reviewed.vulnerabilityId === finding.vulnerabilityId
    && reviewed.packageName === finding.packageName
    && reviewed.packagePath === finding.packagePath
    && reviewed.packagePurl === finding.packagePurl
    && reviewed.installedVersion === finding.installedVersion
    && reviewed.fixedVersion === finding.fixedVersion
    && reviewed.severity === finding.severity;
}

export function validateTrivyResult(report, reviewedFindings = REVIEWED_FINDINGS, now = new Date()) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.Results)) {
    throw new Error('Trivy report must contain a Results array');
  }

  const seen = reviewedFindings.map(() => 0);
  const findings = [];
  const evidence = [];

  for (const result of report.Results) {
    if (!result || typeof result !== 'object' || typeof result.Target !== 'string') {
      throw new Error('Trivy report contains a malformed result');
    }
    if (result.Vulnerabilities == null) continue;
    if (!Array.isArray(result.Vulnerabilities)) {
      throw new Error(`Trivy result for ${result.Target} has a malformed Vulnerabilities field`);
    }

    for (const vulnerability of result.Vulnerabilities) {
      const required = [
        vulnerability?.VulnerabilityID,
        vulnerability?.PkgName,
        vulnerability?.InstalledVersion,
        vulnerability?.FixedVersion,
        vulnerability?.Severity,
      ];
      if (required.some((value) => typeof value !== 'string' || value.length === 0)) {
        throw new Error(`Trivy report contains a malformed vulnerability for ${result.Target}`);
      }

      const finding = {
        target: result.Target,
        vulnerabilityId: vulnerability.VulnerabilityID,
        packageName: vulnerability.PkgName,
        packagePath: typeof vulnerability.PkgPath === 'string' && vulnerability.PkgPath.length > 0
          ? vulnerability.PkgPath
          : undefined,
        packagePurl: typeof vulnerability.PkgIdentifier?.PURL === 'string' && vulnerability.PkgIdentifier.PURL.length > 0
          ? vulnerability.PkgIdentifier.PURL
          : undefined,
        installedVersion: vulnerability.InstalledVersion,
        fixedVersion: vulnerability.FixedVersion,
        severity: vulnerability.Severity,
      };
      const reviewedIndex = reviewedFindings.findIndex((reviewed, index) =>
        seen[index] < (reviewed.occurrences ?? 1) && matchesReviewedFinding(reviewed, finding));
      if (reviewedIndex === -1) {
        findings.push(
          `unexpected HIGH/CRITICAL finding: ${finding.vulnerabilityId} ${finding.packageName} `
          + `${finding.installedVersion} -> ${finding.fixedVersion} at ${finding.target} `
          + `[path=${finding.packagePath ?? '<unavailable>'}; purl=${finding.packagePurl ?? '<unavailable>'}]`,
        );
      } else {
        seen[reviewedIndex] += 1;
        if (isExpired(reviewedFindings[reviewedIndex], now)) {
          findings.push(`expired reviewed finding: ${finding.vulnerabilityId} ${finding.packageName} at ${finding.packagePath}`);
          continue;
        }
        evidence.push(
          `${finding.vulnerabilityId} ${finding.packageName} ${finding.installedVersion} at ${finding.target} `
          + `[path=${finding.packagePath ?? '<unavailable>'}; purl=${finding.packagePurl ?? '<unavailable>'}]`,
        );
      }
    }
  }

  for (const [index, finding] of reviewedFindings.entries()) {
    const occurrences = finding.occurrences ?? 1;
    if (seen[index] < occurrences) {
      findings.push(
        `missing reviewed finding: ${finding.vulnerabilityId} ${finding.packageName} `
        + `${finding.installedVersion} at ${finding.target} `
        + `[path=${finding.packagePath ?? '<unavailable>'}; purl=${finding.packagePurl ?? '<unavailable>'}]; `
        + 'remove or re-review the exception',
      );
    }
  }

  if (findings.length > 0) throw new Error(findings.join('\n'));

  return {
    accepted: [...new Set(reviewedFindings.map((finding) => `${finding.target}@${finding.installedVersion}`))],
    evidence,
  };
}

// Explicit policies are for controlled in-process fixtures; the CLI always uses
// the reviewed production policy above, never a flag or environment override.
export async function main(path = process.argv[2], reviewedFindings = REVIEWED_FINDINGS) {
  if (!path) throw new Error('usage: validate-trivy-result.mjs <trivy-result.json>');

  const report = JSON.parse(await readFile(path, 'utf8'));
  const result = validateTrivyResult(report, reviewedFindings);
  console.log(`Validated bounded Trivy exceptions: ${result.accepted.join(', ')}`);
  for (const identity of result.evidence) console.log(`Observed reviewed Trivy identity: ${identity}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--check-reuse') {
    // The policy is part of the image input hash, and a passing scan requires
    // every listed identity, so retained images under it share this cutoff.
    const now = new Date();
    if (REVIEWED_FINDINGS.some(finding => isExpired(finding, now))) process.exitCode = 1;
  } else {
    main().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  }
}
