// The exchange socket: what it subscribes to, and what it does when the connection drops, goes silent or never opens.
import { beforeEach, expect, it } from 'vitest';
import { createTopicSocket } from '../../../src/main/crypto-live/socket';

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(s); }
  close() { this.closed = true; }
}
let clock = 0;
let timers = new Map<number, { at: number; fn: () => void }>();
let ids = 0;
/** Moves the clock, running what falls due on the way. */
function advance(ms: number): void {
  const end = clock + ms;
  for (;;) {
    const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (due === undefined) break;
    timers.delete(due[0]);
    clock = due[1].at;
    due[1].fn();
  }
  clock = end;
}
let up = 0, down = 0;
let messages: unknown[] = [];
const make = () => createTopicSocket({
  name: 'X', urls: ['wss://a', 'wss://b'], onMessage: m => messages.push(m), onUp: () => { up++; }, onDown: () => { down++; },
  protocol: { subscribe: t => `+${t.join()}`, unsubscribe: t => `-${t.join()}`, ping: 'ping' },
  WebSocketImpl: FakeSocket as unknown as typeof WebSocket, now: () => clock,
  setTimer: ((fn: () => void, ms: number) => { timers.set(++ids, { at: clock + ms, fn }); return ids; }) as unknown as typeof setTimeout,
  clearTimer: ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout,
});
const last = () => FakeSocket.all.at(-1)!;
beforeEach(() => { FakeSocket.all = []; clock = 0; timers = new Map(); up = down = 0; messages = []; });

it('connects only once something is wanted, and sends only what changed, gathered', () => {
  const s = make();
  expect(FakeSocket.all).toHaveLength(0);
  s.want(['a', 'b']);
  last().onopen!({});
  expect([last().sent, up]).toEqual([['+a,b'], 1]);
  s.want(['b', 'c']);
  s.want(['b', 'd']);
  expect(last().sent).toHaveLength(1);
  advance(250);
  expect(last().sent.slice(1)).toEqual(['-a', '+d']);
  expect(FakeSocket.all).toHaveLength(1);
});

it('comes back after a drop, at the other address, with everything wanted', () => {
  const s = make();
  s.want(['a']);
  last().onopen!({});
  last().onclose!({ code: 1006 });
  expect(down).toBe(1);
  s.want(['a', 'b']);   // while it waits: no second socket
  expect(FakeSocket.all).toHaveLength(1);
  advance(1000);
  expect(FakeSocket.all.map(x => x.url)).toEqual(['wss://a', 'wss://b']);
  last().onopen!({});
  expect(last().sent).toEqual(['+a,b']);
});

it('waits longer after each failure, and starts over after a connection that lasted', () => {
  make().want(['a']);
  for (const wait of [1000, 2000, 5000, 30_000, 30_000]) {
    const n = FakeSocket.all.length;
    last().onclose!({ code: 1006 });
    advance(wait - 1);
    expect(FakeSocket.all).toHaveLength(n);
    advance(1);
    expect(FakeSocket.all).toHaveLength(n + 1);
  }
  last().onopen!({});
  for (let i = 0; i < 4; i++) { advance(10_000); last().onmessage!({ data: '{}' }); }
  const n = FakeSocket.all.length;
  last().onclose!({ code: 1000 });
  advance(1000);
  expect(FakeSocket.all).toHaveLength(n + 1);
});

it('asks a silent connection to answer, and replaces one that does not', () => {
  make().want(['a']);
  last().onopen!({});
  advance(15_000);
  expect(last().sent.at(-1)).toBe('ping');
  last().onmessage!({ data: 'pong' });
  advance(20_000);
  expect(FakeSocket.all).toHaveLength(1);
  const dead = last();
  advance(16_000);
  expect([dead.closed, down, FakeSocket.all.length]).toEqual([true, 1, 2]);
  expect(dead.onmessage).toBeNull();
  expect(messages).toEqual([]);
});

it('gives up on a connection that never opens', () => {
  make().want(['a']);
  advance(31_000);
  expect([FakeSocket.all[0].closed, FakeSocket.all.length, down]).toEqual([true, 2, 1]);
});

it('leaves no socket and no timer behind when it is closed or nothing is wanted', () => {
  const s = make();
  s.want(['a']);
  last().onopen!({});
  s.want(['a', 'b']);
  s.want([]);
  expect([last().closed, timers.size, down]).toEqual([true, 0, 0]);
  s.want(['a']);
  last().onclose!({ code: 1006 });
  s.close();
  expect(timers.size).toBe(0);
});

it('skips messages that are not JSON text, or too long', () => {
  make().want(['a']);
  last().onopen!({});
  for (const data of [new ArrayBuffer(4), '{', `"${'x'.repeat(1_000_001)}"`, '{"ok":1}']) last().onmessage!({ data });
  expect(messages).toEqual([{ ok: 1 }]);
});
