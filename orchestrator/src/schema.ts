// The database as Kysely reads it: one entry per table, mapping the table name
// to the row type src/rows.ts declares.
//
// rows.ts remains the single definition of a row, column for column, and
// test/row-types.test.ts compares it against a database that has run the whole
// migration chain. This file adds the one fact a query builder needs on top of
// that: which columns may be omitted from an INSERT because SQLite supplies a
// value. A `NOT NULL DEFAULT` column is `Generated<T>` here; a nullable column
// is already optional to Kysely, since `null` is assignable to it.
//
// The reason this file exists: queries are built from these types rather than
// annotated after the fact, so deleting a column here makes every query that
// still selects it a compile error naming the file and line. That is what makes
// it possible to drop a column without first searching the codebase for its
// readers.
import type { Generated } from 'kysely';
import type {
  ChalkboardRow,
  CheckRunRow,
  CommentRow,
  GithubPrRow,
  HostPortRow,
  MessageRow,
  ProjectRow,
  SchemaMigrationLockRow,
  SchemaMigrationRow,
  SideMessageRow,
  SideQuestionRow,
  SignalRow,
  TaskRow,
  TaskActivityLogRow,
  TaskSuggestionRow,
  ThreadRow,
  TurnRow,
} from './rows.ts';

// `K` are the columns SQLite defaults, so an INSERT may omit them and a SELECT
// still gets the plain value back.
type Defaulted<T, K extends keyof T> = Omit<T, K> & { [P in K]: Generated<T[P]> };

export interface Database {
  project: Defaulted<ProjectRow, 'request_query_enabled' | 'memories_enabled' | 'github_prs_enabled'>;
  task: Defaulted<
    TaskRow,
    | 'session_started' | 'is_waiting_on_user' | 'paused' | 'system_paused' | 'unread'
    | 'draft_saved' | 'mergeability' | 'tokens_used' | 'cache_read_tokens'
    | 'input_tokens' | 'output_tokens' | 'cache_creation_tokens' | 'context_tokens'
    | 'cost_usd'
  >;
  turn: Defaulted<
    TurnRow,
    | 'tokens_used' | 'cache_read_tokens' | 'input_tokens' | 'output_tokens'
    | 'cache_creation_tokens' | 'cost_usd'
  >;
  signal: Defaulted<SignalRow, 'id'>;
  thread: Defaulted<ThreadRow, 'submitted'>;
  comment: CommentRow;
  message: MessageRow;
  side_question: SideQuestionRow;
  side_message: SideMessageRow;
  check_run: CheckRunRow;
  task_suggestion: Defaulted<TaskSuggestionRow, 'dismissed'>;
  task_activity_log: TaskActivityLogRow;
  github_pr: GithubPrRow;
  chalkboard: ChalkboardRow;
  host_port: HostPortRow;
  schema_migration: SchemaMigrationRow;
  schema_migration_lock: Defaulted<SchemaMigrationLockRow, 'is_locked'>;
}
