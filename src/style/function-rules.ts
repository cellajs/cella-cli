// review:unreviewed

import ts from '@typescript/typescript6';
import { type Finding, lineColumn, parseSource, type Rule } from './rule';

/** The two rules on a file's top-level functions; `cella style --fix` settles what they find. */
export const functionRules: Rule[] = [
  {
    id: 'function-declaration',
    reads: isScript,
    check: (file, source) => {
      const sourceFile = parseSource(file, source);
      return arrowsWithBody(sourceFile).map(({ statement, name }) => ({
        ...findingAt(file, source, statement.getStart(sourceFile), 'function-declaration'),
        term: name.text,
        message: 'a top-level function with a body is a function declaration; a const arrow holds one expression (`--fix` rewrites it)',
      }));
    },
    fix: (file, source) => {
      const sourceFile = parseSource(file, source);
      return arrowsWithBody(sourceFile).reduceRight((text, found) => {
        const { declarationList, end } = found.statement;
        return text.slice(0, declarationList.getStart(sourceFile)) + declarationOf(found, source, sourceFile) + text.slice(end);
      }, source);
    },
  },
  {
    id: 'helper-order',
    reads: (file) => isScript(file) && !/\.(?:test|stories)\.tsx?$|\/(?:tests|stories|mocks)\//.test(file),
    check: (file, source) =>
      misplacedHelpers(unitsOf(parseSource(file, source)).units).map(({ name, nameStart }) => ({
        ...findingAt(file, source, nameStart, 'helper-order'),
        term: name,
        message: 'stands above the functions that call it; a private function goes below its first caller (`--fix` moves it)',
      })),
    fix: orderHelpers,
  },
];

/** Hand-written TypeScript. An alignment's codemod is left alone: apps run an extracted copy of it. */
function isScript(file: string): boolean {
  return /\.(?:ts|tsx|mts)$/.test(file) && !file.endsWith('.d.ts') && !file.startsWith('cella/alignments/');
}

function findingAt(file: string, source: string, offset: number, rule: string): Omit<Finding, 'message'> {
  return { file, ...lineColumn(source, offset), rule };
}

interface ArrowWithBody {
  statement: ts.VariableStatement;
  name: ts.Identifier;
  arrow: ts.ArrowFunction;
  body: ts.Block;
}

/** The top-level `const name = (...) => { ... }` statements. A type on the const or an outer `this` has no declaration form. */
function arrowsWithBody(sourceFile: ts.SourceFile): ArrowWithBody[] {
  return sourceFile.statements.flatMap((statement) => {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) return [];
    const { declarations } = statement.declarationList;
    const { name, type, initializer: arrow } = declarations[0];
    if (declarations.length > 1 || type || !ts.isIdentifier(name) || !arrow || !ts.isArrowFunction(arrow)) return [];
    const { body } = arrow;
    return ts.isBlock(body) && !readsThis(body) ? [{ statement, name, arrow, body }] : [];
  });
}

function readsThis(node: ts.Node): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node)) return false;
  return !!ts.forEachChild(node, readsThis);
}

function declarationOf({ name, arrow, body }: ArrowWithBody, source: string, sourceFile: ts.SourceFile): string {
  const isAsync = arrow.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword);
  const typeParameters = arrow.typeParameters ? `<${source.slice(arrow.typeParameters.pos, arrow.typeParameters.end)}>` : '';
  const paren = arrow.getChildren(sourceFile).find(({ kind }) => kind === ts.SyntaxKind.OpenParenToken);
  const signature = paren
    ? source.slice(paren.getStart(sourceFile), arrow.equalsGreaterThanToken.getFullStart())
    : `(${arrow.parameters[0].getText(sourceFile)})`;
  // TypeScript infers `never` for an arrow that always throws and `void` for a declaration that does
  const never = !arrow.type && alwaysThrows(body) ? (isAsync ? ': Promise<never>' : ': never') : '';
  return `${isAsync ? 'async ' : ''}function ${name.text}${typeParameters}${signature}${never} ${body.getText(sourceFile)}`;
}

function alwaysThrows(body: ts.Block): boolean {
  const last = body.statements.at(-1);
  return !!last && ts.isThrowStatement(last) && !returns(body);
}

function returns(node: ts.Node): boolean {
  return ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && !!ts.forEachChild(node, returns));
}

/**
 * One top-level statement with the comments on it, or a comment a blank line sets apart.
 * - `helper`: a private function declaration, the one kind the order rule moves by itself.
 * - `inline`: a private const arrow. It stays above its use, so a function it calls belongs to the arrow's callers.
 * - `type`: a private type, which goes with the helpers when only they use it.
 * - `entry`: everything else, such as an export, a constant or a call at load.
 */
interface Unit {
  kind: 'helper' | 'inline' | 'type' | 'entry';
  name: string;
  nameStart: number;
  text: string;
  /** Whether a blank line parts it from the unit above. */
  apart: boolean;
  /** The identifiers it reads, in reading order. */
  uses: Set<string>;
}

/** The file's units in order, between its imports and what follows its last statement. */
function unitsOf(sourceFile: ts.SourceFile): { head: string; units: Unit[]; tail: string } {
  const source = sourceFile.text;
  const exported = lateExports(sourceFile);
  const units: Unit[] = [];
  let end = source.match(/^#!.*/)?.[0].length ?? 0;
  let headEnd = end;
  for (const statement of sourceFile.statements) {
    let start = end;
    end = ts.getTrailingCommentRanges(source, statement.end)?.at(-1)?.end ?? statement.end;
    if (ts.isImportDeclaration(statement) && units.length === 0) {
      headEnd = end;
      continue;
    }
    const detachedEnd = detachedCommentEnd(source, statement, sourceFile);
    if (detachedEnd !== undefined) {
      units.push({ kind: 'entry', name: '', nameStart: start, ...unitText(source, start, detachedEnd), uses: new Set() });
      start = detachedEnd;
    }
    const name = nameOf(statement);
    const text = unitText(source, start, end);
    const previous = units.at(-1);
    // An overload is one function with its implementation
    if (previous && name && ts.isFunctionDeclaration(statement) && previous.name === name.text) {
      previous.text += `${text.apart ? '\n\n' : '\n'}${text.text}`;
      for (const use of usesOf(statement, name.text)) previous.uses.add(use);
      continue;
    }
    units.push({
      kind: kindOf(statement, exported),
      name: name?.text ?? '',
      nameStart: statement.getStart(sourceFile),
      ...text,
      uses: usesOf(statement, name?.text),
    });
  }
  return { head: source.slice(0, headEnd), units, tail: source.slice(end) };
}

/** The names an `export { ... }` or an `export default name` exports away from their declaration. */
function lateExports(sourceFile: ts.SourceFile): Set<string> {
  const names = sourceFile.statements.flatMap((statement) => {
    if (ts.isExportAssignment(statement)) return ts.isIdentifier(statement.expression) ? [statement.expression.text] : [];
    if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier) return [];
    const { exportClause } = statement;
    return exportClause && ts.isNamedExports(exportClause) ? exportClause.elements.map(({ name, propertyName }) => (propertyName ?? name).text) : [];
  });
  return new Set(names);
}

/** The end of the last comment above `statement` that a blank line sets apart from it; undefined without one. */
function detachedCommentEnd(source: string, statement: ts.Statement, sourceFile: ts.SourceFile): number | undefined {
  const comments = ts.getLeadingCommentRanges(source, statement.pos) ?? [];
  return comments.findLast(({ end }, index) => {
    const next = comments[index + 1]?.pos ?? statement.getStart(sourceFile);
    return /\n[^\S\n]*\n/.test(source.slice(end, next));
  })?.end;
}

function unitText(source: string, start: number, end: number): Pick<Unit, 'text' | 'apart'> {
  const text = source.slice(start, end);
  return { text: text.trim(), apart: /^[^\S\n]*\n[^\S\n]*\n/.test(text) };
}

function nameOf(statement: ts.Statement): ts.Identifier | undefined {
  if (ts.isVariableStatement(statement)) {
    const { name } = statement.declarationList.declarations[0];
    return ts.isIdentifier(name) ? name : undefined;
  }
  const isNamed = ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement);
  return isNamed || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) ? statement.name : undefined;
}

function kindOf(statement: ts.Statement, exported: Set<string>): Unit['kind'] {
  const name = nameOf(statement);
  const isExport = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  if (!name || isExport || exported.has(name.text)) return 'entry';
  if (ts.isFunctionDeclaration(statement)) return 'helper';
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return 'type';
  const initializer = ts.isVariableStatement(statement) && statement.declarationList.declarations[0].initializer;
  return initializer && ts.isArrowFunction(initializer) ? 'inline' : 'entry';
}

/** Every identifier in `statement` that reads a binding: a property's name is none. */
function usesOf(statement: ts.Statement, ownName: string | undefined): Set<string> {
  const uses = new Set<string>();
  statement.forEachChild(function visit(node) {
    if (ts.isIdentifier(node) && node.text !== ownName && !isPropertyName(node)) uses.add(node.text);
    node.forEachChild(visit);
  });
  return uses;
}

function isPropertyName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isJsxAttribute(parent)) {
    return parent.name === node;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

/**
 * The helpers no caller stands above. A caller counts once it is in place itself, which starts at the entries: two
 * helpers that call each other cannot hold one another up. A helper no entry reaches has no place.
 */
function misplacedHelpers(units: Unit[]): Unit[] {
  const inPlace = new Set<Unit>();
  for (const unit of units) {
    if (unit.kind === 'entry' || [...callersOf(unit, units)].some((caller) => inPlace.has(caller))) inPlace.add(unit);
  }
  const reached = reachedFromEntries(units);
  return units.filter((unit) => unit.kind === 'helper' && !inPlace.has(unit) && reached.has(unit));
}

function reachedFromEntries(units: Unit[]): Set<Unit> {
  const reached = new Set(units.filter(({ kind }) => kind === 'entry'));
  // A set also iterates what is added on the way
  for (const user of reached) {
    for (const unit of units) if (user.uses.has(unit.name)) reached.add(unit);
  }
  return reached;
}

/** The entries and helpers that reach `unit`, directly or through private const arrows and types. */
function callersOf(unit: Unit, units: Unit[], seen = new Set<Unit>()): Set<Unit> {
  const callers = new Set<Unit>();
  for (const user of units) {
    if (user === unit || seen.has(user) || !user.uses.has(unit.name)) continue;
    seen.add(user);
    if (user.kind === 'entry' || user.kind === 'helper') callers.add(user);
    else for (const caller of callersOf(user, units, seen)) callers.add(caller);
  }
  return callers;
}

/**
 * Moves each misplaced helper below its first caller, in call order. A declaration is hoisted, so a move changes no
 * behavior: every other statement keeps its place among the others, and with it the order of what runs at load.
 */
function orderHelpers(file: string, source: string): string {
  const { head, units, tail } = unitsOf(parseSource(file, source));
  const misplaced = misplacedHelpers(units);
  if (misplaced.length === 0) return source;
  const ordered = placeBelowCallers(units, new Set(misplaced));
  const body = ordered.map((unit, index) => {
    const above = ordered[index - 1];
    if (!above) return `${head ? '\n\n' : ''}${unit.text}`;
    const keepsGap = units[units.indexOf(unit) - 1] === above && !unit.apart;
    return `${keepsGap ? '\n' : '\n\n'}${unit.text}`;
  });
  return head + body.join('') + tail;
}

function placeBelowCallers(units: Unit[], misplaced: Set<Unit>): Unit[] {
  const byName = new Map(units.filter(({ name }) => name).map((unit) => [unit.name, unit]));
  const moving = withOwnTypes(units, misplaced);
  const placed = new Set<Unit>();

  const placeUses = (unit: Unit, seen: Set<Unit>) => {
    for (const use of unit.uses) {
      const used = byName.get(use);
      if (!used || seen.has(used)) continue;
      seen.add(used);
      if (misplaced.has(used) && !placed.has(used)) {
        placeTypes(used);
        placed.add(used);
        placeUses(used, seen);
      } else if (used.kind === 'inline' || used.kind === 'type') placeUses(used, seen);
    }
  };
  const placeTypes = (unit: Unit) => {
    for (const use of unit.uses) {
      const type = byName.get(use);
      if (type?.kind !== 'type' || !moving.has(type) || placed.has(type)) continue;
      moving.delete(type);
      placeTypes(type);
      placed.add(type);
    }
  };

  for (const unit of units) {
    if (moving.has(unit) || placed.has(unit)) continue;
    placed.add(unit);
    if (unit.kind === 'entry' || unit.kind === 'helper') placeUses(unit, new Set());
  }
  for (const unit of units) placed.add(unit);
  return [...placed];
}

/** `helpers` and the private types nothing else uses. */
function withOwnTypes(units: Unit[], helpers: Set<Unit>): Set<Unit> {
  const moving = new Set(helpers);
  const types = units.filter(({ kind }) => kind === 'type');
  for (let size = 0; size !== moving.size; ) {
    size = moving.size;
    for (const type of types) {
      const users = units.filter((unit) => unit !== type && unit.uses.has(type.name));
      if (users.length > 0 && users.every((user) => moving.has(user))) moving.add(type);
    }
  }
  return moving;
}
