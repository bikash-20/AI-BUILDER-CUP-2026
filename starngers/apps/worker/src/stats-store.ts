import {
  MAX_RECENT_EVENTS,
  type ActivityEvent,
  type ActivityEventType,
  type AdminStats,
} from "@strangers/protocol";

export interface PendingDisconnect {
  sessionToken: string;
  userId: string;
  partnerId: string;
  expiresAt: number;
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class StatsStore {
  /** Trim the event ring every N inserts instead of on every insert. */
  static readonly TRIM_EVERY_INSERTS = 25;
  private insertsSinceTrim = 0;

  constructor(private readonly sql: SqlStorage) {}

  initialize(nowMs: number): void {
    const { count: schemaCount } = this.sql
      .exec<{ count: number }>(
        `SELECT COUNT(*) as count
         FROM sqlite_master
         WHERE type = 'table'
           AND name IN ('aggregates', 'matches_by_day', 'recent_events', 'pending_disconnects')`
      )
      .one();

    if (schemaCount < 4) {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS aggregates (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          total_messages INTEGER NOT NULL DEFAULT 0,
          total_matches INTEGER NOT NULL DEFAULT 0,
          peak_online INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS matches_by_day (
          day TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS recent_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          type TEXT NOT NULL,
          meta TEXT
        );

        CREATE TABLE IF NOT EXISTS pending_disconnects (
          session_token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          partner_id TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);

      this.sql.exec(
        `INSERT OR IGNORE INTO aggregates (id, total_messages, total_matches, peak_online, started_at)
         VALUES (1, 0, 0, 0, ?)`,
        nowMs
      );
    }

    // The in-memory trim counter is lost on every DO wake, so an object that wakes
    // more often than it inserts would never trim. Clamp the persisted ring here.
    const { count } = this.sql
      .exec<{ count: number }>(`SELECT COUNT(*) as count FROM recent_events`)
      .one();
    if (count > MAX_RECENT_EVENTS) {
      this.trimRecentEvents();
    }
  }

  recordOnlineCount(online: number): void {
    const { peak_online } = this.sql
      .exec<{ peak_online: number }>(
        `SELECT peak_online FROM aggregates WHERE id = 1`
      )
      .one();
    if (online <= peak_online) return;

    this.sql.exec(
      `UPDATE aggregates SET peak_online = MAX(peak_online, ?) WHERE id = 1`,
      online
    );
  }

  recordEvent(
    type: ActivityEventType,
    nowMs: number,
    meta?: Record<string, string | number | boolean>
  ): void {
    this.sql.exec(
      `INSERT INTO recent_events (ts, type, meta) VALUES (?, ?, ?)`,
      nowMs,
      type,
      meta ? JSON.stringify(meta) : null
    );

    // The ring only needs to stay bounded, not exact: trimming every insert costs a
    // subquery scan per message, so amortize it and let the table drift by <N rows.
    this.insertsSinceTrim++;
    if (this.insertsSinceTrim >= StatsStore.TRIM_EVERY_INSERTS) {
      this.trimRecentEvents();
    }
  }

  recordMatch(nowMs: number): void {
    const day = utcDayKey(nowMs);
    this.sql.exec(
      `UPDATE aggregates SET total_matches = total_matches + 1 WHERE id = 1`
    );
    this.sql.exec(
      `INSERT INTO matches_by_day (day, count) VALUES (?, 1)
       ON CONFLICT(day) DO UPDATE SET count = count + 1`,
      day
    );
    this.recordEvent("matched", nowMs);
  }

  recordMessage(nowMs: number): void {
    this.sql.exec(
      `UPDATE aggregates SET total_messages = total_messages + 1 WHERE id = 1`
    );
    this.recordEvent("message_sent", nowMs);
  }

  getStats(online: number, nowMs: number): AdminStats {
    const agg = this.sql
      .exec<{
        total_messages: number;
        total_matches: number;
        peak_online: number;
        started_at: number;
      }>(
        `SELECT total_messages, total_matches, peak_online, started_at
         FROM aggregates WHERE id = 1`
      )
      .one();

    const day = utcDayKey(nowMs);
    const todayRows = this.sql
      .exec<{ count: number }>(
        `SELECT count FROM matches_by_day WHERE day = ?`,
        day
      )
      .toArray();
    const matchesToday = todayRows[0]?.count ?? 0;

    const eventRows = this.sql
      .exec<{ ts: number; type: string; meta: string | null }>(
        `SELECT ts, type, meta FROM recent_events ORDER BY id DESC LIMIT ?`,
        MAX_RECENT_EVENTS
      )
      .toArray();

    const recentEvents: ActivityEvent[] = eventRows.map((row) => {
      const event: ActivityEvent = {
        ts: row.ts,
        type: row.type as ActivityEventType,
      };
      if (row.meta) {
        try {
          event.meta = JSON.parse(row.meta) as Record<
            string,
            string | number | boolean
          >;
        } catch {
          // Ignore malformed metadata
        }
      }
      return event;
    });

    return {
      online,
      totalMessages: agg.total_messages,
      totalMatches: agg.total_matches,
      matchesToday,
      peakOnline: Math.max(agg.peak_online, online),
      uptimeSeconds: Math.max(0, Math.floor((nowMs - agg.started_at) / 1000)),
      recentEvents,
    };
  }

  putPendingDisconnect(entry: PendingDisconnect): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO pending_disconnects (session_token, user_id, partner_id, expires_at)
       VALUES (?, ?, ?, ?)`,
      entry.sessionToken,
      entry.userId,
      entry.partnerId,
      entry.expiresAt
    );
  }

  consumePendingDisconnect(
    sessionToken: string,
    nowMs: number
  ): PendingDisconnect | null {
    const rows = this.sql
      .exec<{
        session_token: string;
        user_id: string;
        partner_id: string;
        expires_at: number;
      }>(
        `SELECT session_token, user_id, partner_id, expires_at
         FROM pending_disconnects
         WHERE session_token = ?`,
        sessionToken
      )
      .toArray();

    const row = rows[0];
    if (!row) return null;

    this.sql.exec(
      `DELETE FROM pending_disconnects WHERE session_token = ?`,
      sessionToken
    );

    if (row.expires_at < nowMs) {
      return null;
    }

    return {
      sessionToken: row.session_token,
      userId: row.user_id,
      partnerId: row.partner_id,
      expiresAt: row.expires_at,
    };
  }

  deletePendingForUser(userId: string): number {
    const existing = this.sql
      .exec<{ count: number }>(
        `SELECT COUNT(*) as count FROM pending_disconnects WHERE user_id = ? OR partner_id = ?`,
        userId,
        userId
      )
      .one().count;
    if (existing > 0) {
      this.sql.exec(
        `DELETE FROM pending_disconnects WHERE user_id = ? OR partner_id = ?`,
        userId,
        userId
      );
    }
    return existing;
  }

  popDuePendingDisconnects(nowMs: number): PendingDisconnect[] {
    const minRows = this.sql
      .exec<{ min_exp: number | null }>(
        `SELECT MIN(expires_at) as min_exp FROM pending_disconnects`
      )
      .toArray();
    const minExp = minRows[0]?.min_exp;
    if (minExp === null || minExp === undefined) {
      return [];
    }

    const cutoff = Math.max(nowMs, minExp);
    const dueRows = this.sql
      .exec<{
        session_token: string;
        user_id: string;
        partner_id: string;
        expires_at: number;
      }>(
        `SELECT session_token, user_id, partner_id, expires_at
         FROM pending_disconnects
         WHERE expires_at <= ?`,
        cutoff
      )
      .toArray();

    if (dueRows.length > 0) {
      this.sql.exec(
        `DELETE FROM pending_disconnects WHERE expires_at <= ?`,
        cutoff
      );
    }

    return dueRows.map((row) => ({
      sessionToken: row.session_token,
      userId: row.user_id,
      partnerId: row.partner_id,
      expiresAt: row.expires_at,
    }));
  }

  getNextPendingExpiry(): number | null {
    const rows = this.sql
      .exec<{ min_exp: number | null }>(
        `SELECT MIN(expires_at) as min_exp FROM pending_disconnects`
      )
      .toArray();
    return rows[0]?.min_exp ?? null;
  }

  private trimRecentEvents(): void {
    this.sql.exec(
      `DELETE FROM recent_events
       WHERE id NOT IN (
         SELECT id FROM recent_events ORDER BY id DESC LIMIT ?
       )`,
      MAX_RECENT_EVENTS
    );
    this.insertsSinceTrim = 0;
  }
}
