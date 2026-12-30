// Which code to read to answer a question about one line or one file: the function it is in, what that uses, and what
// uses it. Code analysis chooses, not the AI. Connections across the network are followed too, because Trace knows them.

import { full } from "./paths.mjs";

const MOST_LINES = 600;
const MOST_OF_A_FILE = 400;
const MOST_AROUND = 150; // the function asked about
const MOST_USED = 80; // one thing it uses
const AROUND_USE = 6; // lines on each side of a place that uses it
const MOST_USES = 8;
const NEAR = 2; // how many steps away a use may be

export function openReading(ts, code, { trace, ripple }) {
  const { program, checker, isOurs, siteOf } = code;

  // [{ file, start, end, why }], the code asked about first. *line* is null for the whole file.
  return function read(file, line) {
    const source = program.getSourceFile(full(file));
    if (!source) return [];
    const lineOf = (position, of = source) => of.getLineAndCharacterOfPosition(position).line + 1;
    const last = lineOf(source.end);
    const main = around();
    const chosen = [main];
    let left = MOST_LINES - sizeOf(main);
    for (const part of [...uses(), ...used()]) {
      if (sizeOf(part) > left || chosen.some((other) => isSame(part, other))) continue;
      chosen.push(part);
      left -= sizeOf(part);
    }
    return chosen;

    function around() {
      const why = "the code asked about";
      if (!line) return { file, start: 1, end: Math.min(last, MOST_OF_A_FILE), why };
      let largest = null;
      (function look(n) {
        if (lineOf(startOf(n)) > line || lineOf(n.end) < line) return;
        const isWhole = n.parent === source || ts.isFunctionLike(n) || ts.isClassElement(n);
        if (n !== source && isWhole && lineOf(n.end) - lineOf(startOf(n)) < MOST_AROUND) return void (largest = n);
        ts.forEachChild(n, look);
      })(source);
      if (largest) return { file, start: lineOf(startOf(largest)), end: lineOf(largest.end), why };
      const half = MOST_AROUND / 2;
      return { file, start: Math.max(1, line - half), end: Math.min(last, line + half), why };
    }

    // These go first: they are short, and long functions would leave no room for them.
    function uses() {
      if (!line) return [];
      const isInside = (site) => site.file === file && site.line >= main.start && site.line <= main.end;
      const places = [line, definedAt()].filter(Boolean).flatMap((at) => ripple(file, at).effects);
      return places
        .filter((effect) => !effect.test && effect.distance <= NEAR && !isInside(effect.site))
        .map(({ site }) => {
          const end = lineOf(program.getSourceFile(full(site.file)).end, program.getSourceFile(full(site.file)));
          const start = Math.max(1, site.line - AROUND_USE);
          return { file: site.file, start, end: Math.min(end, site.line + AROUND_USE), why: "uses this code" };
        })
        .filter((part, i, all) => !all.slice(0, i).some((other) => isSame(part, other)))
        .slice(0, MOST_USES);
    }

    // The line that names the function asked about, when the question is about another line of it.
    function definedAt() {
      const top = source.statements.find((n) => lineOf(n.end) >= line);
      const name = top && (top.name || top.declarationList?.declarations[0].name);
      const at = name && lineOf(name.getStart(source));
      return at >= main.start && at !== line ? at : null;
    }

    function used() {
      const [running, other] = [[], []];
      const starts = line ? [line, definedAt()].filter(Boolean) : [];
      for (const { to } of starts.flatMap((at) => trace(file, at).steps)) if (to) running.push(nodeOf(to));
      (function look(n) {
        if (lineOf(n.getStart(source)) > main.end || lineOf(n.end) < main.start) return;
        if (ts.isIdentifier(n)) {
          for (const found of declarationsOf(n)) (isRun(found) ? running : other).push(found);
        }
        ts.forEachChild(n, look);
      })(source);
      return [...running, ...other].filter(Boolean).map((n) => {
        const of = n.getSourceFile();
        const start = lineOf(startOf(n), of);
        const end = Math.min(lineOf(n.end, of), start + MOST_USED - 1);
        return { file: siteOf(n).file, start, end, why: "used by this code" };
      });
    }
  };

  // Where *name* is defined, when that is in this repo and not just inside another function.
  function declarationsOf(name) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const at = symbol?.declarations?.[0];
    if (!at || !isOurs(at.getSourceFile().fileName) || ts.isSourceFile(at)) return [];
    if (ts.isMethodDeclaration(at) && ts.isClassLike(at.parent)) return [at];
    const statement = ts.isVariableDeclaration(at) ? at.parent.parent : at;
    return statement.parent && ts.isSourceFile(statement.parent) ? [statement] : [];
  }

  function isRun(n) {
    if (!ts.isVariableStatement(n)) return ts.isFunctionLike(n);
    return n.declarationList.declarations.some((d) => d.initializer && /=>|function/.test(d.initializer.getText()));
  }

  // The function or statement that a step of a trace leads to.
  function nodeOf({ file, line }) {
    const source = program.getSourceFile(full(file));
    const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
    let found = null;
    (function look(n) {
      if (found || lineOf(n.end) < line) return;
      const isWhole = n.parent === source || ts.isFunctionLike(n);
      const isIt = lineOf(n.getStart(source)) === line || (n.parent === source && lineOf(n.getStart(source)) < line);
      if (n !== source && isWhole && isIt && lineOf(n.end) - line < MOST_USED) found = n;
      else ts.forEachChild(n, look);
    })(source);
    return found;
  }

  // With the comment right above it, which often says why it exists.
  function startOf(n) {
    const source = n.getSourceFile();
    const comments = ts.getLeadingCommentRanges(source.text, n.getFullStart()) || [];
    const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line;
    let start = n.getStart(source);
    for (const comment of [...comments].reverse()) {
      if (lineOf(start) - lineOf(comment.end) > 1) break;
      start = comment.pos;
    }
    return start;
  }
}

const sizeOf = (part) => part.end - part.start + 1;
const isSame = (a, b) => a.file === b.file && a.start <= b.end && b.start <= a.end;
