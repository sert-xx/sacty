import { DatabaseSync } from 'node:sqlite';
import { digest } from '@sacty/contracts/digest';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import { isCommand, type Command, type Outcome, type Route } from './contract.js';

interface Entry {
  command: Command;
  outcome: Outcome | 'sending';
  attempt: number;
  until: number;
}

/**
 * A small experiment-local journal, outside the worktree and the model's files.
 * Keep it away from untrusted processes. Each intent belongs to one target and one route.
 * Existing user tasks and the product's databases are never opened by this probe.
 */
export class Journal {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS operations (
        intent TEXT PRIMARY KEY, route TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL,
        outcome TEXT NOT NULL, attempt INTEGER NOT NULL, deadline INTEGER NOT NULL
      ) STRICT`);
  }

  read(intent: string, route: Route): Entry | undefined {
    const row = this.db.prepare('SELECT * FROM operations WHERE intent=?').get(intent);
    if (!row) return;
    const command = parseJson(String(row.payload));
    if (
      row.route !== route ||
      !isCommand(command) ||
      command.action !== 'replace' ||
      command.intent !== intent ||
      digest(command) !== row.operation
    )
      throw new Error('反映記録が一致しません');
    return {
      command,
      outcome: row.outcome as Entry['outcome'],
      attempt: Number(row.attempt),
      until: Number(row.deadline),
    };
  }

  /** SQL statements finish before sending. An incomplete operation can only be reconciled. */
  claim(command: Command, route: Route, now: number, retry?: Entry): boolean {
    const until = now + 65_000;
    if (!retry) {
      return (
        this.db
          .prepare(`INSERT INTO operations VALUES (?,?,?,?, 'sending',1,?) ON CONFLICT(intent) DO NOTHING`)
          .run(command.intent, route, digest(command), canonicalJson(command), until).changes === 1
      );
    }
    return (
      this.db
        .prepare(
          `UPDATE operations SET outcome='sending',attempt=attempt+1,deadline=?
      WHERE intent=? AND route=? AND operation=? AND attempt=? AND outcome IN ('not_applied','not_sent')`,
        )
        .run(until, command.intent, route, digest(command), retry.attempt).changes === 1
    );
  }

  record(command: Command, attempt: number, outcome: Outcome) {
    // A delayed answer cannot revert a confirmed update or replace a later attempt.
    return (
      this.db
        .prepare(
          `UPDATE operations SET outcome=?,deadline=CASE WHEN ? THEN 0 ELSE deadline END
      WHERE intent=? AND operation=? AND attempt=? AND outcome!='applied'`,
        )
        .run(outcome, outcome === 'unknown' ? 0 : 1, command.intent, digest(command), attempt).changes === 1
    );
  }
  close() {
    this.db.close();
  }
}
