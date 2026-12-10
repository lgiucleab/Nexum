// Tests for the phone's relay connection: reconnecting never doubles up.
import { afterEach, expect, test, vi } from "vitest";
import { relayConnector } from "./link";
import { Relay } from "./relay";
import vector from "../../src-tauri/tests/fixtures/relay/vector.json";

/** A WebSocket stand-in that records every socket the connector opens. */
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  onopen?: () => void;
  onclose?: (e: { code: number }) => void;
  onmessage?: (e: { data: string }) => void;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send() {}
  close() {
    this.drop(1000);
  }
  /** The server or network ends this socket. */
  drop(code = 1006) {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.all = [];
});

test("coming back to the tab while a reconnect is pending opens one socket, not two", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  let answer!: (r: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>((res) => (answer = res)));
  const relay = (await Relay.fromKey(vector.key))!;
  const link = relayConnector(relay, "https://x")({ onState: () => {}, onMessage: () => {} });

  FakeSocket.all[0].drop();
  // The tab wakes while the probe is still out: that opens the next socket.
  document.dispatchEvent(new Event("visibilitychange"));
  expect(FakeSocket.all).toHaveLength(2);
  // The probe answering late must not start a second reconnect chain.
  answer(new Response(null, { status: 426 }));
  await vi.runAllTimersAsync();
  expect(FakeSocket.all).toHaveLength(2);
  link.close();
});
