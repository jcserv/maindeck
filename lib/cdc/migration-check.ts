import {
  parse,
  parsePlPgSQL,
  type AlterTableCmd,
  type AlterTableStmt,
  type AlterTableType,
  type ColumnDef,
  type Constraint,
  type CreateStmt,
  type CreateTableAsStmt,
  type DropStmt,
  type Node,
  type RangeVar,
  type RenameStmt,
  type TypeName,
} from "libpg-query";

type Classification = "block" | "flag" | "pass" | "unclassified";

export interface Migration {
  name: string;
  sql: string;
}

export interface Finding {
  migration: string;
  statement: string;
  change: string;
  classification: Classification;
  action: string | null;
}

type Outcome = Omit<Finding, "migration" | "statement">;

interface ColumnType {
  name: string;
  typmods: number[];
  isArray: boolean;
}

interface PrimaryKey {
  table: string;
  columns: string[] | null;
}

interface Context {
  isCaptured: (table: string) => boolean;
  hasModel: (table: string) => boolean;
  columns: Map<string, Map<string, ColumnType>>;
  enums: Set<string>;
  primaryKeys: Map<string, PrimaryKey>;
  temporaryTables: Set<string>;
}

const BACKFILL = "Backfill";
const REBUILD_VIEWS = "Rebuild views";
const REPLACE_COLUMN = "Add a new column, backfill, drop the old one";
const DECLARE_PRECISION = "Declare the numeric with a precision and scale";
const EXCLUDE_COLUMN = "Add the column to debezium.source.column.exclude.list";
const CAPTURE_TABLE =
  "Run pnpm cdc:setup right after the migration and add a dbt model in dbt/models/staging/, as section 6 of docs/runbook/cdc.md describes; to keep the table out, add it to CDC_EXCLUDED_TABLES in cdc/config.env";
const CHECK_COLUMN =
  "Confirm the column may leave Postgres; if not, add it to debezium.source.column.exclude.list";
const UPDATE_PRIMARY_KEY =
  "Update primary_key in the table's dbt model in dbt/models/staging/, then rebuild views";
const EXTEND_CHECK =
  "Section 6 of docs/CDC_ICEBERG_SPEC.md has no rule for this: decide how the change log handles it, then add the rule to lib/cdc/migration-check.ts";

const HARMLESS_TABLE_ACTIONS: ReadonlySet<AlterTableType> = new Set<AlterTableType>([
  "AT_ColumnDefault",
  "AT_DropNotNull",
  "AT_SetNotNull",
  "AT_AddIdentity",
  "AT_SetIdentity",
  "AT_DropIdentity",
  "AT_SetStatistics",
  "AT_SetStorage",
  "AT_AddConstraint",
  "AT_AlterConstraint",
  "AT_ValidateConstraint",
  "AT_DropConstraint",
  "AT_ClusterOn",
  "AT_DropCluster",
  "AT_SetRelOptions",
  "AT_ResetRelOptions",
  "AT_ChangeOwner",
  "AT_EnableRowSecurity",
  "AT_DisableRowSecurity",
  "AT_ForceRowSecurity",
  "AT_NoForceRowSecurity",
]);

const SERIAL_TYPES: Readonly<Record<string, string>> = {
  smallserial: "int2",
  serial2: "int2",
  serial: "int4",
  serial4: "int4",
  bigserial: "int8",
  serial8: "int8",
};

const WIDENINGS: Readonly<Record<string, readonly string[]>> = {
  int2: ["int4", "int8"],
  int4: ["int8"],
  float4: ["float8"],
};

const pass = (change: string): Outcome => ({ change, classification: "pass", action: null });
const flag = (change: string, action: string): Outcome => ({
  change,
  classification: "flag",
  action,
});
const block = (change: string, action: string): Outcome => ({
  change,
  classification: "block",
  action,
});
const unclassified = (change: string): Outcome => ({
  change,
  classification: "unclassified",
  action: EXTEND_CHECK,
});

type NodeKind = Node extends infer N ? (N extends unknown ? keyof N : never) : never;

function unwrap<K extends NodeKind>(node: Node, kind: K): Extract<Node, Record<K, unknown>>[K] {
  return (node as Extract<Node, Record<K, unknown>>)[kind];
}

function lastName(nodes: Node[]): string {
  return unwrap(nodes.at(-1)!, "String").sval!;
}

function tableName(relation: RangeVar): string {
  return `${relation.schemaname ?? "public"}.${relation.relname}`;
}

function columnType(typeName: TypeName): ColumnType {
  const name = lastName(typeName.names!);
  return {
    name: SERIAL_TYPES[name] ?? name,
    typmods: (typeName.typmods ?? []).map((node) =>
      "A_Const" in node ? (node.A_Const.ival?.ival ?? 0) : NaN,
    ),
    isArray: typeName.arrayBounds !== undefined,
  };
}

function isUnboundedNumeric(type: ColumnType): boolean {
  return type.name === "numeric" && type.typmods.length === 0;
}

function isStoredAsString(type: ColumnType, enums: ReadonlySet<string>): boolean {
  return type.name === "text" || type.name === "varchar" || enums.has(type.name);
}

function isSafeTypeChange(
  from: ColumnType,
  to: ColumnType,
  enums: ReadonlySet<string>,
): boolean {
  if (from.isArray !== to.isArray) return false;
  if (isStoredAsString(from, enums) && isStoredAsString(to, enums)) return true;
  if (from.name !== to.name) {
    return !from.isArray && (WIDENINGS[from.name]?.includes(to.name) ?? false);
  }
  const [fromSize = Infinity, fromScale = 0] = from.typmods;
  const [toSize = Infinity, toScale = 0] = to.typmods;
  return toSize >= fromSize && toScale === fromScale;
}

function isCastOfColumn(expression: Node, column: string): boolean {
  if ("TypeCast" in expression) return isCastOfColumn(expression.TypeCast.arg!, column);
  return "ColumnRef" in expression && lastName(expression.ColumnRef.fields!) === column;
}

function rememberColumn(ctx: Context, table: string, name: string, type: ColumnType): void {
  const columns = ctx.columns.get(table) ?? new Map<string, ColumnType>();
  columns.set(name, type);
  ctx.columns.set(table, columns);
}

function rememberPrimaryKey(
  ctx: Context,
  table: string,
  constraint: Constraint,
  column?: string,
): boolean {
  if (constraint.contype !== "CONSTR_PRIMARY") return false;
  const columns = column
    ? [column]
    : (constraint.keys?.map((key) => unwrap(key, "String").sval!) ?? null);
  ctx.primaryKeys.set(
    constraint.conname ?? constraint.indexname ?? `${table.split(".").at(-1)}_pkey`,
    { table, columns },
  );
  return true;
}

// ADD PRIMARY KEY USING INDEX does not name its columns, so any column may be in that key.
function isInPrimaryKey(ctx: Context, table: string, column: string): boolean {
  return [...ctx.primaryKeys.values()].some(
    (key) => key.table === table && (key.columns?.includes(column) ?? true),
  );
}

function renamePrimaryKey(ctx: Context, from: string, to: string): void {
  const key = ctx.primaryKeys.get(from);
  if (!key) return;
  ctx.primaryKeys.delete(from);
  ctx.primaryKeys.set(to, key);
}

function movePrimaryKey(ctx: Context, from: string, to: string): void {
  for (const key of ctx.primaryKeys.values()) {
    if (key.table === from) key.table = to;
  }
}

function renamePrimaryKeyColumn(ctx: Context, table: string, from: string, to: string): void {
  for (const key of ctx.primaryKeys.values()) {
    if (key.table !== table || !key.columns) continue;
    key.columns = key.columns.map((column) => (column === from ? to : column));
  }
}

function addColumn(ctx: Context, table: string, column: ColumnDef): Outcome {
  const label = `${table}.${column.colname}`;
  const type = columnType(column.typeName!);
  rememberColumn(ctx, table, column.colname!, type);
  const columnConstraints = (column.constraints ?? []).map((node) => unwrap(node, "Constraint"));
  const isPrimaryKey = columnConstraints
    .map((constraint) => rememberPrimaryKey(ctx, table, constraint, column.colname))
    .includes(true);

  if (isUnboundedNumeric(type)) return block(`${label}: numeric without precision`, DECLARE_PRECISION);
  if (!ctx.isCaptured(table)) return pass(`${label}: add column`);

  const constraints = new Set(columnConstraints.map(({ contype }) => contype));
  if (constraints.has("CONSTR_GENERATED")) {
    return flag(`${label}: add generated column`, EXCLUDE_COLUMN);
  }
  if (
    constraints.has("CONSTR_DEFAULT") ||
    constraints.has("CONSTR_IDENTITY") ||
    lastName(column.typeName!.names!) in SERIAL_TYPES
  ) {
    return flag(
      `${label}: add column with a default`,
      isPrimaryKey ? `${UPDATE_PRIMARY_KEY}, backfill` : BACKFILL,
    );
  }
  if (isPrimaryKey) return flag(`${label}: add primary key column`, UPDATE_PRIMARY_KEY);
  return flag(`${label}: add column`, CHECK_COLUMN);
}

function changeColumnType(ctx: Context, table: string, name: string, column: ColumnDef): Outcome {
  const label = `${table}.${name}`;
  const from = ctx.columns.get(table)?.get(name);
  const to = columnType(column.typeName!);
  rememberColumn(ctx, table, name, to);

  if (isUnboundedNumeric(to)) return block(`${label}: numeric without precision`, DECLARE_PRECISION);
  if (!ctx.isCaptured(table)) return pass(`${label}: change type`);
  if (!from) return unclassified(`${label}: change type of a column with no known current type`);
  if (!isSafeTypeChange(from, to, ctx.enums)) {
    return block(`${label}: incompatible type change`, REPLACE_COLUMN);
  }
  if (column.raw_default && !isCastOfColumn(column.raw_default, name)) {
    return flag(`${label}: change type and rewrite values`, BACKFILL);
  }
  return pass(`${label}: compatible type change`);
}

function classifyTableAction(ctx: Context, table: string, action: AlterTableCmd): Outcome {
  const { subtype, name, def } = action;
  if (subtype === "AT_AddColumn") return addColumn(ctx, table, unwrap(def!, "ColumnDef"));
  if (subtype === "AT_AlterColumnType") {
    return changeColumnType(ctx, table, name!, unwrap(def!, "ColumnDef"));
  }
  const change = `${table}: ${subtype}`;
  const changesPrimaryKey =
    (subtype === "AT_AddConstraint" &&
      rememberPrimaryKey(ctx, table, unwrap(def!, "Constraint"))) ||
    (subtype === "AT_DropConstraint" && ctx.primaryKeys.delete(name!));
  if (changesPrimaryKey && ctx.isCaptured(table)) {
    return flag(`${table}: change primary key`, UPDATE_PRIMARY_KEY);
  }
  if (!ctx.isCaptured(table) || HARMLESS_TABLE_ACTIONS.has(subtype!)) return pass(change);
  if (subtype === "AT_DropColumn") {
    return flag(
      `${table}.${name}: drop column`,
      isInPrimaryKey(ctx, table, name!) ? UPDATE_PRIMARY_KEY : REBUILD_VIEWS,
    );
  }
  if (def && "ReplicaIdentityStmt" in def && def.ReplicaIdentityStmt.identity_type === "f") {
    return pass(change);
  }
  return unclassified(change);
}

function classifyAlterTable(ctx: Context, statement: AlterTableStmt): Outcome[] {
  if (statement.objtype === "OBJECT_TYPE") {
    return [unclassified(`${statement.relation!.relname}: alter composite type`)];
  }
  if (statement.objtype !== "OBJECT_TABLE") return [pass("AlterTableStmt")];
  const table = tableName(statement.relation!);
  return statement.cmds!.map((node) =>
    classifyTableAction(ctx, table, unwrap(node, "AlterTableCmd")),
  );
}

function classifyCreateTable(ctx: Context, statement: CreateStmt): Outcome[] {
  const table = tableName(statement.relation!);
  if (statement.relation!.relpersistence === "t") {
    ctx.temporaryTables.add(table);
    return [pass(`${table}: create temporary table`)];
  }

  const elements = statement.tableElts ?? [];
  const blocked: Outcome[] = [];
  for (const element of elements) {
    if ("Constraint" in element) rememberPrimaryKey(ctx, table, element.Constraint);
    if (!("ColumnDef" in element)) continue;
    const { colname, typeName, constraints = [] } = element.ColumnDef;
    for (const node of constraints) {
      rememberPrimaryKey(ctx, table, unwrap(node, "Constraint"), colname);
    }
    const type = columnType(typeName!);
    rememberColumn(ctx, table, colname!, type);
    if (isUnboundedNumeric(type)) {
      blocked.push(block(`${table}.${colname}: numeric without precision`, DECLARE_PRECISION));
    }
  }

  if (!ctx.isCaptured(table)) return [...blocked, pass(`${table}: create table`)];
  const inheritsColumns =
    statement.inhRelations !== undefined ||
    statement.ofTypename !== undefined ||
    elements.some((element) => "TableLikeClause" in element);
  return [
    ...blocked,
    inheritsColumns
      ? unclassified(`${table}: create table with columns defined elsewhere`)
      : (ctx.hasModel(table) ? flag : block)(`${table}: create table`, CAPTURE_TABLE),
  ];
}

function classifyCreateTableAs(ctx: Context, statement: CreateTableAsStmt): Outcome {
  const relation = statement.into!.rel!;
  const table = tableName(relation);
  if (relation.relpersistence === "t") ctx.temporaryTables.add(table);
  return statement.objtype === "OBJECT_TABLE" && ctx.isCaptured(table)
    ? unclassified(`${table}: create table from a query`)
    : pass(`${table}: create from a query`);
}

function classifyRename(ctx: Context, statement: RenameStmt): Outcome {
  const { renameType, relationType, relation, subname, newname, object } = statement;
  if (renameType === "OBJECT_TYPE") {
    if (ctx.enums.has(lastName(unwrap(object!, "List").items!))) ctx.enums.add(newname!);
    return pass(`rename type to ${newname}`);
  }
  if (renameType === "OBJECT_ATTRIBUTE") {
    return unclassified(`${relation!.relname}.${subname}: rename attribute`);
  }
  if (renameType === "OBJECT_TABLE") {
    const table = tableName(relation!);
    const columns = ctx.columns.get(table);
    if (columns) ctx.columns.set(tableName({ ...relation, relname: newname! }), columns);
    ctx.columns.delete(table);
    movePrimaryKey(ctx, table, tableName({ ...relation, relname: newname! }));
    return ctx.isCaptured(table)
      ? unclassified(`${table}: rename table to ${newname}`)
      : pass(`${table}: rename table`);
  }
  if (renameType === "OBJECT_COLUMN" && relationType === "OBJECT_TABLE") {
    const table = tableName(relation!);
    const type = ctx.columns.get(table)?.get(subname!);
    if (type) rememberColumn(ctx, table, newname!, type);
    ctx.columns.get(table)?.delete(subname!);
    const inPrimaryKey = isInPrimaryKey(ctx, table, subname!);
    renamePrimaryKeyColumn(ctx, table, subname!, newname!);
    return ctx.isCaptured(table)
      ? flag(
          `${table}.${subname}: rename column to ${newname}`,
          inPrimaryKey ? `${UPDATE_PRIMARY_KEY}, backfill` : "Backfill, rebuild views",
        )
      : pass(`${table}.${subname}: rename column`);
  }
  if (renameType === "OBJECT_TABCONSTRAINT") renamePrimaryKey(ctx, subname!, newname!);
  if (renameType === "OBJECT_INDEX") renamePrimaryKey(ctx, relation!.relname!, newname!);
  return pass(`rename ${renameType}`);
}

function classifyDrop(ctx: Context, statement: DropStmt): Outcome[] {
  if (statement.removeType !== "OBJECT_TABLE") return [pass("DropStmt")];
  return statement.objects!.map((node) => {
    const [relname, schemaname] = unwrap(node, "List")
      .items!.map((item) => unwrap(item, "String").sval!)
      .reverse();
    const table = tableName({ relname: relname!, ...(schemaname && { schemaname }) });
    return ctx.isCaptured(table)
      ? unclassified(`${table}: drop table`)
      : pass(`${table}: drop table`);
  });
}

function classifyStatement(ctx: Context, node: Node): Outcome[] {
  if ("AlterTableStmt" in node) return classifyAlterTable(ctx, node.AlterTableStmt);
  if ("CreateStmt" in node) return classifyCreateTable(ctx, node.CreateStmt);
  if ("CreateTableAsStmt" in node) return [classifyCreateTableAs(ctx, node.CreateTableAsStmt)];
  if ("RenameStmt" in node) return [classifyRename(ctx, node.RenameStmt)];
  if ("DropStmt" in node) return classifyDrop(ctx, node.DropStmt);
  if ("CreateEnumStmt" in node) ctx.enums.add(lastName(node.CreateEnumStmt.typeName!));
  if ("AlterEnumStmt" in node && node.AlterEnumStmt.oldVal !== undefined) {
    const { typeName, oldVal } = node.AlterEnumStmt;
    return [flag(`${lastName(typeName!)}: rename enum value ${oldVal}`, BACKFILL)];
  }

  const kind = Object.keys(node)[0]!;
  const movesTableOrType =
    "AlterObjectSchemaStmt" in node &&
    (node.AlterObjectSchemaStmt.objectType === "OBJECT_TABLE" ||
      node.AlterObjectSchemaStmt.objectType === "OBJECT_TYPE");
  if (movesTableOrType || "AlterTypeStmt" in node || "AlterTableMoveAllStmt" in node) {
    return [unclassified(kind)];
  }
  return [pass(kind)];
}

function collectPlPgSql(node: unknown, sql: string[], dynamicSql: string[]): void {
  if (typeof node !== "object" || node === null) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === "PLpgSQL_stmt_execsql") sql.push(value.sqlstmt.PLpgSQL_expr.query);
    if (key === "PLpgSQL_stmt_dynexecute") dynamicSql.push(value.query.PLpgSQL_expr.query);
    collectPlPgSql(value, sql, dynamicSql);
  }
}

function isPlPgSql(args: Node[]): boolean {
  return args.every((node) => {
    const { defname, arg } = unwrap(node, "DefElem");
    return defname !== "language" || lastName([arg!]) === "plpgsql";
  });
}

type StatementOutcome = Omit<Finding, "migration">;

async function classifyDoBlock(
  ctx: Context,
  statement: string,
  args: Node[],
): Promise<StatementOutcome[]> {
  if (!isPlPgSql(args)) {
    return [{ statement, ...unclassified("DO block in a language other than plpgsql") }];
  }
  const nestedSql: string[] = [];
  const dynamicSql: string[] = [];
  collectPlPgSql(await parsePlPgSQL(statement), nestedSql, dynamicSql);

  const outcomes: StatementOutcome[] = dynamicSql.map((query) => ({
    statement: `EXECUTE ${query}`,
    ...unclassified("dynamic SQL in a DO block"),
  }));
  for (const sql of nestedSql) outcomes.push(...(await classifySql(ctx, sql)));
  return outcomes;
}

async function classifySql(ctx: Context, sql: string): Promise<StatementOutcome[]> {
  const { stmts = [] } = await parse(sql);
  const bytes = Buffer.from(sql);
  const outcomes: StatementOutcome[] = [];
  for (const { stmt, stmt_location: start = 0, stmt_len: length } of stmts) {
    const statement = bytes
      .subarray(start, length === undefined ? undefined : start + length)
      .toString()
      .replace(/^(?:\s+|--.*|\/\*[\s\S]*?\*\/)+/, "")
      .trimEnd();
    if ("DoStmt" in stmt!) {
      outcomes.push(...(await classifyDoBlock(ctx, statement, stmt.DoStmt.args!)));
    } else {
      outcomes.push(
        ...classifyStatement(ctx, stmt!).map((outcome) => ({ statement, ...outcome })),
      );
    }
  }
  return outcomes;
}

/**
 * Classifies every statement by its effect on the change log, per section 6 of
 * docs/CDC_ICEBERG_SPEC.md. `migrations` must be the full history in order: a
 * type change can only be judged against the type earlier migrations gave the
 * column. `isCaptured` and `hasModel` receive schema-qualified table names.
 */
export async function checkMigrations(
  migrations: readonly Migration[],
  isCaptured: (table: string) => boolean,
  hasModel: (table: string) => boolean,
): Promise<Finding[]> {
  const temporaryTables = new Set<string>();
  const ctx: Context = {
    isCaptured: (table) => !temporaryTables.has(table) && isCaptured(table),
    hasModel,
    columns: new Map(),
    enums: new Set(),
    primaryKeys: new Map(),
    temporaryTables,
  };
  const findings: Finding[] = [];
  for (const { name, sql } of migrations) {
    try {
      const outcomes = await classifySql(ctx, sql);
      findings.push(...outcomes.map((outcome) => ({ migration: name, ...outcome })));
    } catch (error) {
      throw new Error(`Cannot parse migration ${name}: ${String(error)}`, { cause: error });
    }
  }
  return findings;
}
