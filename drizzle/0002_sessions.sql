CREATE TABLE demo_sessions (
 token_hash TEXT PRIMARY KEY,
 account TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX demo_sessions_expiry ON demo_sessions(expires_at);
