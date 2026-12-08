import * as fs from 'node:fs';
import * as path from 'node:path';

import { getMetadataArgsStorage } from 'typeorm';
import * as ts from 'typescript';

interface EntitySchemaInfo {
  name: string;
  tableName: string;
  columns: Set<string>;
  relations: Map<string, string>;
}

interface QueryBuilderViolation {
  file: string;
  line: number;
  message: string;
}

const SRC_ROOT = path.resolve(__dirname, '../..');
const MODULES_ROOT = path.join(SRC_ROOT, 'modules');
const MIGRATIONS_ROOT = path.join(SRC_ROOT, 'migrations');

function walkFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

function resolveTargetName(target: unknown): string | null {
  if (typeof target === 'function' && target.name) {
    return target.name;
  }
  if (typeof target === 'string') {
    return target;
  }
  return null;
}

function loadEntitySchemas(): Map<string, EntitySchemaInfo> {
  // Load every *.entity.ts so TypeORM decorator metadata registers all entities & base classes
  const entityFiles = walkFiles(MODULES_ROOT, (f) => f.endsWith('.entity.ts'));
  for (const file of entityFiles) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require(file);
  }

  const storage = getMetadataArgsStorage();
  const schemas = new Map<string, EntitySchemaInfo>();
  const ctorByName = new Map<string, new (...args: unknown[]) => unknown>();

  for (const table of storage.tables) {
    if (typeof table.target !== 'function' || !table.target.name) continue;
    const name = table.target.name;
    ctorByName.set(name, table.target as new (...args: unknown[]) => unknown);
    schemas.set(name, {
      name,
      tableName: table.name || name,
      columns: new Set<string>(),
      relations: new Map<string, string>(),
    });
  }

  const collectChainNames = (ctor: new (...args: unknown[]) => unknown): Set<string> => {
    const chain = new Set<string>();
    let cur: unknown = ctor;
    while (typeof cur === 'function' && cur.name && cur.name !== 'Object') {
      chain.add(cur.name);
      cur = Object.getPrototypeOf(cur);
    }
    return chain;
  };

  for (const [entityName, schema] of schemas.entries()) {
    const ctor = ctorByName.get(entityName);
    if (!ctor) continue;
    const chain = collectChainNames(ctor);

    for (const col of storage.columns) {
      const owner = resolveTargetName(col.target);
      if (!owner || !chain.has(owner)) continue;
      schema.columns.add(col.propertyName);
      if (col.options?.name) {
        schema.columns.add(col.options.name);
      }
    }

    for (const rel of storage.relations) {
      const owner = resolveTargetName(rel.target);
      if (!owner || !chain.has(owner)) continue;
      let targetEntityName: string | null = null;
      if (typeof rel.type === 'function') {
        try {
          const resolved = (rel.type as () => unknown)();
          targetEntityName = resolveTargetName(resolved);
        } catch {
          targetEntityName = resolveTargetName(rel.type);
        }
      } else {
        targetEntityName = resolveTargetName(rel.type);
      }
      if (targetEntityName) {
        schema.relations.set(rel.propertyName, targetEntityName);
      }
    }

    for (const jc of storage.joinColumns) {
      const owner = resolveTargetName(jc.target);
      if (!owner || !chain.has(owner)) continue;
      if (jc.name) {
        schema.columns.add(jc.name);
      }
    }
  }

  return schemas;
}

function getStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function unwrapCallChain(expr: ts.Expression): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  let cur: ts.Expression = expr;
  while (ts.isCallExpression(cur)) {
    calls.push(cur);
    if (ts.isPropertyAccessExpression(cur.expression)) {
      cur = cur.expression.expression;
    } else {
      break;
    }
  }
  return calls.reverse();
}

export function validateSqlReferenceAgainstAliases(
  sqlText: string,
  aliasToEntity: Map<string, string>,
  schemas: Map<string, EntitySchemaInfo>,
): string[] {
  const errors: string[] = [];
  // Strip single-quoted SQL string literals so string constants are never mistaken for alias.col
  const withoutStrings = sqlText.replace(/'(?:''|[^'])*'/g, "''");

  // Detect aliases shadowed inside an inline subquery (e.g. `FROM some_table alias`)
  const shadowedAliases = new Set<string>();
  const subqueryAliasRe =
    /\b(?:FROM|JOIN)\s+[a-zA-Z0-9_".]+\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gi;
  let sqMatch: RegExpExecArray | null;
  while ((sqMatch = subqueryAliasRe.exec(withoutStrings)) !== null) {
    shadowedAliases.add(sqMatch[1]);
  }

  const refRe = /(?<![a-zA-Z0-9_:])([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)/g;
  let match: RegExpExecArray | null;
  while ((match = refRe.exec(withoutStrings)) !== null) {
    const alias = match[1];
    const col = match[2];
    if (shadowedAliases.has(alias)) continue;
    const entityName = aliasToEntity.get(alias);
    if (!entityName) continue;
    const schema = schemas.get(entityName);
    if (!schema) continue;
    if (!schema.columns.has(col)) {
      errors.push(`Unknown column "${alias}.${col}" on entity "${entityName}"`);
    }
  }

  return errors;
}

function auditFileQueryBuilders(
  filePath: string,
  schemas: Map<string, EntitySchemaInfo>,
): { checkedRefs: number; violations: QueryBuilderViolation[] } {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  if (!sourceText.includes('createQueryBuilder')) {
    return { checkedRefs: 0, violations: [] };
  }

  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const relFile = path.relative(SRC_ROOT, filePath).replace(/\\/g, '/');
  const violations: QueryBuilderViolation[] = [];
  let checkedRefs = 0;

  // Map local alias names imported in this file (e.g. `ApplicationStatus as ApplicationStatusEntity`)
  const importAliasToEntity = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings) {
      if (ts.isNamedImports(stmt.importClause.namedBindings)) {
        for (const el of stmt.importClause.namedBindings.elements) {
          const original = el.propertyName ? el.propertyName.text : el.name.text;
          const local = el.name.text;
          if (schemas.has(original)) {
            importAliasToEntity.set(local, original);
          }
        }
      }
    }
  }

  const resolveEntityName = (rawName: string): string | null => {
    if (schemas.has(rawName)) return rawName;
    const mapped = importAliasToEntity.get(rawName);
    if (mapped && schemas.has(mapped)) return mapped;
    return null;
  };

  // Track class property repo -> entityName (e.g. `@InjectRepository(CriminalCase) criminalCaseRepo`)
  const propRepoToEntity = new Map<string, string>();
  const collectClassRepos = (node: ts.Node) => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
      if (decorators) {
        for (const dec of decorators) {
          if (
            ts.isCallExpression(dec.expression) &&
            ts.isIdentifier(dec.expression.expression) &&
            dec.expression.expression.text === 'InjectRepository' &&
            dec.expression.arguments.length >= 1
          ) {
            const arg = dec.expression.arguments[0];
            if (ts.isIdentifier(arg)) {
              const entityName = resolveEntityName(arg.text);
              if (entityName) {
                propRepoToEntity.set(node.name.text, entityName);
              }
            }
          }
        }
      }
      // Fallback: `Repository<EntityClass>` type annotation
      if (
        !propRepoToEntity.has(node.name.text) &&
        node.type &&
        ts.isTypeReferenceNode(node.type) &&
        ts.isIdentifier(node.type.typeName) &&
        node.type.typeName.text === 'Repository' &&
        node.type.typeArguments?.[0] &&
        ts.isTypeReferenceNode(node.type.typeArguments[0]) &&
        ts.isIdentifier(node.type.typeArguments[0].typeName)
      ) {
        const entityName = resolveEntityName(node.type.typeArguments[0].typeName.text);
        if (entityName) {
          propRepoToEntity.set(node.name.text, entityName);
        }
      }
    }
    ts.forEachChild(node, collectClassRepos);
  };
  collectClassRepos(sf);

  const getLine = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const inspectScope = (scopeNode: ts.Node) => {
    const localRepoToEntity = new Map<string, string>();
    const qbAliasMaps = new Map<string, Map<string, string>>();

    const resolveRepoEntity = (expr: ts.Expression): string | null => {
      if (
        ts.isPropertyAccessExpression(expr) &&
        expr.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        return propRepoToEntity.get(expr.name.text) ?? null;
      }
      if (ts.isIdentifier(expr)) {
        return localRepoToEntity.get(expr.text) ?? propRepoToEntity.get(expr.text) ?? null;
      }
      if (
        ts.isCallExpression(expr) &&
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === 'getRepository' &&
        expr.arguments.length >= 1 &&
        ts.isIdentifier(expr.arguments[0])
      ) {
        return resolveEntityName(expr.arguments[0].text);
      }
      return null;
    };

    const processChainCalls = (calls: ts.CallExpression[], aliasMap: Map<string, string>) => {
      for (const call of calls) {
        if (!ts.isPropertyAccessExpression(call.expression)) continue;
        const method = call.expression.name.text;
        const args = call.arguments;

        if (method === 'createQueryBuilder') {
          if (args.length >= 2 && ts.isIdentifier(args[0])) {
            const entityName = resolveEntityName(args[0].text);
            const alias = getStringLiteralValue(args[1]);
            if (entityName && alias) aliasMap.set(alias, entityName);
          } else if (args.length >= 1) {
            const entityName = resolveRepoEntity(call.expression.expression);
            const alias = getStringLiteralValue(args[0]);
            if (entityName && alias) aliasMap.set(alias, entityName);
          }
          continue;
        }

        if (
          method === 'leftJoin' ||
          method === 'leftJoinAndSelect' ||
          method === 'innerJoin' ||
          method === 'innerJoinAndSelect'
        ) {
          const targetArg = args[0];
          const childAlias = getStringLiteralValue(args[1]);
          if (targetArg && childAlias) {
            const relStr = getStringLiteralValue(targetArg);
            if (relStr && relStr.includes('.')) {
              const [parentAlias, relProp] = relStr.split('.');
              const parentEntityName = aliasMap.get(parentAlias);
              if (parentEntityName) {
                checkedRefs++;
                const parentSchema = schemas.get(parentEntityName);
                const childEntity = parentSchema?.relations.get(relProp);
                if (!childEntity) {
                  violations.push({
                    file: relFile,
                    line: getLine(call),
                    message: `Unknown relation "${parentAlias}.${relProp}" on entity "${parentEntityName}" in .${method}()`,
                  });
                } else {
                  aliasMap.set(childAlias, childEntity);
                }
              }
            } else if (ts.isIdentifier(targetArg)) {
              const joinedEntity = resolveEntityName(targetArg.text);
              if (joinedEntity) {
                aliasMap.set(childAlias, joinedEntity);
              }
            }
          }
          // Also validate optional join ON condition (3rd arg)
          const conditionStr = getStringLiteralValue(args[2]);
          if (conditionStr && aliasMap.size > 0) {
            checkedRefs++;
            for (const msg of validateSqlReferenceAgainstAliases(conditionStr, aliasMap, schemas)) {
              violations.push({
                file: relFile,
                line: getLine(call),
                message: `${msg} in .${method}() ON`,
              });
            }
          }
          continue;
        }

        if (
          method === 'select' ||
          method === 'addSelect' ||
          method === 'orderBy' ||
          method === 'addOrderBy' ||
          method === 'groupBy' ||
          method === 'addGroupBy'
        ) {
          const firstArg = args[0];
          const candidates: string[] = [];
          const single = getStringLiteralValue(firstArg);
          if (single) {
            candidates.push(single);
          } else if (firstArg && ts.isArrayLiteralExpression(firstArg)) {
            for (const el of firstArg.elements) {
              const item = getStringLiteralValue(el);
              if (item) candidates.push(item);
            }
          }
          for (const candidate of candidates) {
            // Skip plain alias selection like `.select('app')`
            if (!candidate.includes('.')) continue;
            checkedRefs++;
            for (const msg of validateSqlReferenceAgainstAliases(candidate, aliasMap, schemas)) {
              violations.push({
                file: relFile,
                line: getLine(call),
                message: `${msg} in .${method}()`,
              });
            }
          }
          continue;
        }

        if (method === 'where' || method === 'andWhere' || method === 'orWhere') {
          const exprStr = getStringLiteralValue(args[0]);
          if (exprStr && exprStr.includes('.') && aliasMap.size > 0) {
            checkedRefs++;
            for (const msg of validateSqlReferenceAgainstAliases(exprStr, aliasMap, schemas)) {
              violations.push({
                file: relFile,
                line: getLine(call),
                message: `${msg} in .${method}()`,
              });
            }
          }
        }
      }
    };

    const visit = (node: ts.Node) => {
      // Do not descend into nested method/function declarations (inspect each function scope separately)
      if (node !== scopeNode && (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node))) {
        inspectScope(node);
        return;
      }

      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        // Track `const cardRepo = manager.getRepository(Card)`
        const maybeRepoEntity = resolveRepoEntity(node.initializer);
        if (maybeRepoEntity) {
          localRepoToEntity.set(node.name.text, maybeRepoEntity);
        }

        // Track `const qb = this.repo.createQueryBuilder('cc')...`
        if (ts.isCallExpression(node.initializer)) {
          const chain = unwrapCallChain(node.initializer);
          const hasCreateQb = chain.some(
            (c) =>
              ts.isPropertyAccessExpression(c.expression) &&
              c.expression.name.text === 'createQueryBuilder',
          );
          if (hasCreateQb) {
            const aliasMap = new Map<string, string>();
            processChainCalls(chain, aliasMap);
            if (aliasMap.size > 0) {
              qbAliasMaps.set(node.name.text, aliasMap);
            }
            return;
          }
        }
      }

      // Handle standalone expression statements like `qb.addSelect('cc.crime_article_raw', ...)`
      if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
        const chain = unwrapCallChain(node.expression);
        if (chain.length > 0 && ts.isPropertyAccessExpression(chain[0].expression)) {
          const rootExpr = chain[0].expression.expression;
          if (ts.isIdentifier(rootExpr) && qbAliasMaps.has(rootExpr.text)) {
            processChainCalls(chain, qbAliasMaps.get(rootExpr.text)!);
            return;
          }
          const hasCreateQb = chain.some(
            (c) =>
              ts.isPropertyAccessExpression(c.expression) &&
              c.expression.name.text === 'createQueryBuilder',
          );
          if (hasCreateQb) {
            processChainCalls(chain, new Map<string, string>());
            return;
          }
        }
      }

      // Handle `await this.repo.createQueryBuilder('x')...getMany()` or `return this.repo.createQueryBuilder('x')...`
      if (
        (ts.isAwaitExpression(node) || ts.isReturnStatement(node)) &&
        node.expression &&
        ts.isCallExpression(node.expression)
      ) {
        const chain = unwrapCallChain(node.expression);
        const hasCreateQb = chain.some(
          (c) =>
            ts.isPropertyAccessExpression(c.expression) &&
            c.expression.name.text === 'createQueryBuilder',
        );
        if (hasCreateQb) {
          processChainCalls(chain, new Map<string, string>());
          return;
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(scopeNode);
  };

  inspectScope(sf);
  return { checkedRefs, violations };
}

describe('TypeORM Entity-Metadata & QueryBuilder SQL Contract', () => {
  const schemas = loadEntitySchemas();

  it('loads metadata for all TypeORM entities in server/src/modules', () => {
    expect(schemas.size).toBeGreaterThanOrEqual(45);
    expect(schemas.get('CriminalCase')?.columns.has('crime_article_raw')).toBe(true);
    expect(schemas.get('CriminalCase')?.columns.has('article')).toBe(false);
    expect(schemas.get('Neighborhood')?.columns.has('population')).toBe(false);
  });

  it('catches real historical 42703 bugs (cc.article and neighborhood.population) while passing valid columns', () => {
    const aliasMap = new Map<string, string>([
      ['cc', 'CriminalCase'],
      ['neighborhood', 'Neighborhood'],
      ['crime', 'Crime'],
    ]);

    expect(validateSqlReferenceAgainstAliases('cc.article', aliasMap, schemas)).toEqual([
      'Unknown column "cc.article" on entity "CriminalCase"',
    ]);

    expect(
      validateSqlReferenceAgainstAliases('neighborhood.population', aliasMap, schemas),
    ).toEqual(['Unknown column "neighborhood.population" on entity "Neighborhood"']);

    expect(
      validateSqlReferenceAgainstAliases(
        'COALESCE(cc.initiated_at, cc.registered_at, cc.created_at)',
        aliasMap,
        schemas,
      ),
    ).toEqual([]);

    expect(validateSqlReferenceAgainstAliases('cc.crime_article_raw', aliasMap, schemas)).toEqual(
      [],
    );

    expect(validateSqlReferenceAgainstAliases('crime.article', aliasMap, schemas)).toEqual([]);
  });

  it('guarantees src/migrations contains zero *.spec.* or *.test.* files (prevents data-source glob crash)', () => {
    const testFilesInMigrations = walkFiles(MIGRATIONS_ROOT, (f) =>
      /\.(spec|test)\.[tj]s$/i.test(f),
    );
    expect(testFilesInMigrations).toEqual([]);
  });

  it('validates all QueryBuilder relations and alias.column references across server/src/modules against entity metadata', () => {
    const moduleFiles = walkFiles(
      MODULES_ROOT,
      (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.d.ts'),
    );

    let totalCheckedRefs = 0;
    const allViolations: QueryBuilderViolation[] = [];

    for (const file of moduleFiles) {
      const { checkedRefs, violations } = auditFileQueryBuilders(file, schemas);
      totalCheckedRefs += checkedRefs;
      allViolations.push(...violations);
    }

    expect(totalCheckedRefs).toBeGreaterThan(250);
    expect(allViolations).toEqual([]);
  });
});
