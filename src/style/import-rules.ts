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
