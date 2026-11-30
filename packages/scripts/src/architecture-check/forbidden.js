"use strict";

/**
 * `forbidden` in architecture.config.json: what a repository has decided must
 * never be in it again, checked on every run rather than once.
 *
 *   "forbidden": [
 *     { "reason": "...", "paths": ["legacy/**"] },
 *     { "reason": "...", "content": "legacy/|@acme/legacy\\b",
 *       "in": ["src/**"], "except": ["docs/history.md"] }
 *   ]
 *
 * An entry with `paths` fails for every tracked file matching one of its
 * globs. An entry with `content` (a JavaScript regular expression, tested
 * line by line) fails for every line that matches, in tracked text files
 * matching `in` (default: every file) and not `except`. An entry may have
 * both. `exclude` does not apply: it hides files from the size rules, and a
 * file it hides must not escape this one. The config file itself is never
 * checked for text, since it has to name what it forbids.
 *
 * Under `--base`, an entry the base had that is now gone or changed is a
 * policy change, refused without `--allow-forbidden-change`. A new entry
 * only tightens, so it needs nothing.
 */

const fs = require("fs");
const path = require("path");
const { isBinary } = require("./lines");
const { matchAny } = require("./glob");

const MAX_LINES_PER_ENTRY = 20;

function isStringList(value) {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0);
}

/** Config-shape errors for the `forbidden` list. */
function validateForbidden(list, label) {
  const errors = [];
  if (!Array.isArray(list)) return [`${label}: forbidden must be an array`];
  list.forEach((entry, i) => {
    const where = `${label}: forbidden[${i}]`;
    if (!entry || typeof entry !== "object") {
      errors.push(`${where} must be an object`);
      return;
    }
    if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
      errors.push(`${where} is missing a non-empty "reason"`);
    }
    if (entry.paths === undefined && entry.content === undefined) {
      errors.push(`${where} needs "paths", "content", or both`);
    }
    if (entry.paths !== undefined && (!isStringList(entry.paths) || entry.paths.length === 0)) {
      errors.push(`${where}.paths must be a non-empty array of non-empty glob strings`);
    }
    if (entry.content !== undefined) {
      if (typeof entry.content !== "string" || entry.content.length === 0) {
        errors.push(`${where}.content must be a non-empty string`);
      } else {
        try {
          new RegExp(entry.content);
        } catch (err) {
          errors.push(`${where}.content is not a valid regular expression: ${err.message}`);
        }
      }
    }
    for (const key of ["in", "except"]) {
      if (entry[key] !== undefined && !isStringList(entry[key])) {
        errors.push(`${where}.${key} must be an array of non-empty glob strings`);
      }
    }
  });
  return errors;
}

function compileContent(entry) {
  try {
    return typeof entry.content === "string" && entry.content.length > 0 ? new RegExp(entry.content) : null;
  } catch {
    return null; // reported by validateForbidden
  }
}

/**
 * @param {Object} params
 * @param {Array<Object>} params.forbidden
 * @param {string} params.cwd
 * @param {string[]} params.trackedFiles
 * @param {string} params.configRelPath
 * @returns {Array<{level: string, path: string, message: string, action?: string}>}
 */
function evaluateForbidden({ forbidden, cwd, trackedFiles, configRelPath }) {
  const findings = [];
  if (!Array.isArray(forbidden) || forbidden.length === 0) return findings;

  const textCache = new Map();
  function linesOf(relPath) {
    if (textCache.has(relPath)) return textCache.get(relPath);
    let lines = null;
    try {
      const buf = fs.readFileSync(path.join(cwd, relPath));
      if (!isBinary(buf)) lines = buf.toString("utf8").split("\n");
    } catch {
      lines = null; // tracked but gone from disk: nothing to read
    }
    textCache.set(relPath, lines);
    return lines;
  }

  for (const entry of forbidden) {
    if (!entry || typeof entry !== "object") continue;
    const reason = typeof entry.reason === "string" ? entry.reason : "";

    if (isStringList(entry.paths)) {
      for (const relPath of trackedFiles) {
        if (!matchAny(entry.paths, relPath)) continue;
        findings.push({
          level: "error",
          path: relPath,
          message: `forbidden path: ${reason}`,
          action: "remove the file; this path is forbidden by architecture.config.json",
        });
      }
    }

    const re = compileContent(entry);
    if (!re) continue;
    const within = isStringList(entry.in) ? entry.in : null;
    const except = isStringList(entry.except) ? entry.except : [];
    let reported = 0;
    for (const relPath of trackedFiles) {
      if (relPath === configRelPath) continue;
      if (within && !matchAny(within, relPath)) continue;
      if (matchAny(except, relPath)) continue;
      const lines = linesOf(relPath);
      if (!lines) continue;
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        reported += 1;
        if (reported <= MAX_LINES_PER_ENTRY) {
          findings.push({
            level: "error",
            path: relPath,
            message: `forbidden text on line ${i + 1}: ${reason}`,
            action: `remove what matches /${entry.content}/`,
          });
        }
      }
    }
    if (reported > MAX_LINES_PER_ENTRY) {
      findings.push({
        level: "error",
        path: configRelPath,
        message: `forbidden text: ${reported - MAX_LINES_PER_ENTRY} more matching lines not listed (${reason})`,
      });
    }
  }
  return findings;
}

/** An entry the base had that is gone or changed now loosens the policy. */
function evaluateBaseForbiddenDiff({ forbidden, baseForbidden, allowForbiddenChange }) {
  if (allowForbiddenChange || !Array.isArray(baseForbidden)) return [];
  const now = new Set((Array.isArray(forbidden) ? forbidden : []).map((e) => JSON.stringify(e)));
  const findings = [];
  for (const entry of baseForbidden) {
    if (now.has(JSON.stringify(entry))) continue;
    findings.push({
      level: "error",
      path: "architecture.config.json",
      message: `POLICY CHANGE: forbidden entry removed or changed versus base ("${entry && entry.reason}")`,
      action:
        "keep the entry as it was, or run locally with --allow-forbidden-change once loosening it is a deliberate decision (never pass that flag in CI)",
    });
  }
  return findings;
}

module.exports = { validateForbidden, evaluateForbidden, evaluateBaseForbiddenDiff };
