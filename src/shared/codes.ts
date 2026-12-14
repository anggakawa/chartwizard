// What a ticker code may look like, shared by the IPC handlers and the MCP tool inputs. Pure, so the stdio bridge can load it.

/** What a chart or watchlist code may look like; it also keeps path-like text out of every query and log line. */
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9.\-]{0,19}$/;

/** `v` is a string that looks like a ticker code. */
export const isCode = (v: unknown): v is string => typeof v === 'string' && CODE_PATTERN.test(v);
