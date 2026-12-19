#!/usr/bin/env node
/**
 * Circular dependency check for application source (#1695).
 *
 * Builds the runtime import graph of `src/` with the TypeScript parser that the
 * project already uses, then reports every strongly connected component with
 * more than one module. Any such component is a cycle. The script exits 1 when
 * at least one cycle exists, so it can gate CI.
 *
 * Edges considered:
 *   • import x from '...'  /  import '...'  /  export ... from '...'
 *   • import('...')        /  require('...')
 * Ignored:
 *   • `import type` and `export type` edges (erased at runtime, cannot cause
 *     an initialisation-order cycle)
 *   • test files, stories and test helpers (not shipped)
 *   • packages that do not resolve to a file in src/ (node_modules)
 *
 * Usage: node scripts/check-circular-deps.js [--verbose]
 */

'use strict';

const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];
const verbose = process.argv.includes('--verbose');

const EXCLUDED_FILE = /(\.test\.|\.spec\.|\.stories\.|\.d\.ts$)/;
const EXCLUDED_DIR =
  /(^|[\\/])(__tests__|__snapshots__|test|tests|stories|mocks|fixtures)([\\/]|$)/;

/** Walk a directory and collect source files eligible for the graph. */
function collectFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIR.test(full + path.sep)) collectFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !EXCLUDED_FILE.test(entry.name)) {
      if (!EXCLUDED_DIR.test(full)) out.push(full);
    }
  }
  return out;
}

/** Resolve an import specifier to a file inside src/, or null. */
function resolveSpecifier(fromFile, specifier) {
  let base;
  if (specifier.startsWith('@/')) {
    base = path.join(SRC, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null; // bare package specifier
  }

  const candidates = [];
  for (const ext of EXTENSIONS) candidates.push(base + ext);
  for (const ext of EXTENSIONS) candidates.push(path.join(base, 'index' + ext));
  candidates.push(base); // already has an extension

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      if (!candidate.startsWith(SRC + path.sep)) return null;
      return candidate;
    }
  }
  return null;
}

/** Collect runtime module specifiers from one file. */
function runtimeSpecifiers(file) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const specs = [];

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly = clause && clause.isTypeOnly;
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const arg = node.arguments[0];
      if ((isDynamicImport || isRequire) && arg && ts.isStringLiteralLike(arg)) {
        specs.push(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return specs;
}

/** Tarjan's strongly connected components, iterative to avoid stack limits. */
function stronglyConnectedComponents(graph) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];

  for (const start of graph.keys()) {
    if (indices.has(start)) continue;
    const work = [{ node: start, edges: [...(graph.get(start) || [])], next: 0 }];
    indices.set(start, index);
    lowlink.set(start, index);
    index++;
    stack.push(start);
    onStack.add(start);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (frame.next < frame.edges.length) {
        const to = frame.edges[frame.next++];
        if (!indices.has(to)) {
          indices.set(to, index);
          lowlink.set(to, index);
          index++;
          stack.push(to);
          onStack.add(to);
          work.push({ node: to, edges: [...(graph.get(to) || [])], next: 0 });
        } else if (onStack.has(to)) {
          lowlink.set(frame.node, Math.min(lowlink.get(frame.node), indices.get(to)));
        }
      } else {
        work.pop();
        if (work.length > 0) {
          const parent = work[work.length - 1].node;
          lowlink.set(parent, Math.min(lowlink.get(parent), lowlink.get(frame.node)));
        }
        if (lowlink.get(frame.node) === indices.get(frame.node)) {
          const component = [];
          let member;
          do {
            member = stack.pop();
            onStack.delete(member);
            component.push(member);
          } while (member !== frame.node);
          components.push(component);
        }
      }
    }
  }
  return components;
}

function main() {
  const files = collectFiles(SRC);
  const graph = new Map(files.map((f) => [f, new Set()]));

  for (const file of files) {
    for (const spec of runtimeSpecifiers(file)) {
      const target = resolveSpecifier(file, spec);
      if (target && graph.has(target) && target !== file) {
        graph.get(file).add(target);
      }
    }
  }

  const sccs = stronglyConnectedComponents(new Map([...graph].map(([k, v]) => [k, [...v]]))).filter(
    (c) => c.length > 1,
  );

  const rel = (f) => path.relative(ROOT, f);
  console.log(`Checked ${files.length} source files for circular dependencies.`);

  if (sccs.length === 0) {
    console.log('No circular dependencies found.');
    process.exit(0);
  }

  console.error(`Found ${sccs.length} circular dependency group(s):\n`);
  sccs.forEach((component, i) => {
    console.error(`  Cycle ${i + 1} (${component.length} modules):`);
    const sorted = component.map(rel).sort();
    for (const m of sorted) console.error(`    - ${m}`);
    if (verbose) {
      console.error('    imports within the cycle:');
      const members = new Set(component);
      for (const m of component) {
        for (const t of graph.get(m)) {
          if (members.has(t)) console.error(`      ${rel(m)} -> ${rel(t)}`);
        }
      }
    }
    console.error('');
  });
  process.exit(1);
}

main();
