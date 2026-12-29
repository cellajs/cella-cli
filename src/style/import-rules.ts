// review:unreviewed

import ts from '@typescript/typescript6';
import { isGeneratedFile } from '../utils/repo-files';
import { type Finding, isUnder, lineColumn, parseSource, type Rule } from './rule';

const extension = /\.(?:[cm]?[jt]sx?|json|css)$/;

/** Scripts that node runs by type stripping, through `shared/scripts` and the vite config. */
function isNodeRunSource(file: string): boolean {
  return (
    /\.[cm]?tsx?$/.test(file) &&
    !isGeneratedFile(file) &&
    (isUnder(file, 'shared') || isUnder(file, 'frontend/vite') || file === 'frontend/vite.config.ts')
  );
}

/** The module specifier of an import or export declaration, or of an `import()` call, when it is a string literal. */
function specifier(node: ts.Node): ts.StringLiteralLike | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
    return node.moduleSpecifier;
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const [argument] = node.arguments;
    if (argument && ts.isStringLiteralLike(argument)) return argument;
  }
}

/** The string a module is loaded by outside {@link specifier}'s forms: that of an `import()` type or a `require()`. */
function otherSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportTypeNode(node)) return node.argument;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
    const [argument] = node.arguments;
    if (argument && ts.isStringLiteralLike(argument)) return argument;
  }
}

/** Where a script holds a module specifier: each string an import, an export, an `import()` or a `require()` loads a module by. */
export function moduleSpecifiers(file: string, source: string): { offset: number; end: number }[] {
  const sourceFile = parseSource(file, source);
  const found: { offset: number; end: number }[] = [];
  sourceFile.forEachChild(function visit(node) {
    const literal = specifier(node) ?? otherSpecifier(node);
    if (literal) found.push({ offset: literal.getStart(sourceFile), end: literal.end });
    node.forEachChild(visit);
  });
  return found;
}

/** A relative import without its file extension, which node cannot resolve in a file it runs. */
export const importExtensionRule: Rule = {
  id: 'import-extension',
  reads: isNodeRunSource,
  check: (file, source) => {
    if (!/['"]\.\.?\//.test(source)) return [];
    const findings: Finding[] = [];
    parseSource(file, source).forEachChild(function visit(node) {
      const literal = specifier(node);
      if (literal && /^\.\.?\//.test(literal.text) && !extension.test(literal.text)) {
        findings.push({
          file,
          ...lineColumn(source, literal.getStart()),
          rule: 'import-extension',
          term: literal.text,
          message: 'node runs this file by type stripping and resolves no missing extension; name the file, such as ./config.ts',
        });
      }
      node.forEachChild(visit);
    });
    return findings;
  },
};
