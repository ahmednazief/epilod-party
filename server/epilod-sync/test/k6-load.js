// Reproducible k6 Load Test for Epilod Party Staging Worker
// Usage (NEVER run against production; set K6_STAGING_URL to isolated staging worker):
//   k6 run -e K6_STAGING_URL=wss://epilod-sync-staging.example.workers.dev -e VUS=100 server/epilod-sync/test/k6-load.js
//   k6 run -e K6_STAGING_URL=wss://epilod-sync-staging.example.workers.dev -e VUS=1000 server/epilod-sync/test/k6-load.js
//   k6 run -e K6_STAGING_URL=wss://epilod-sync-staging.example.workers.dev -e VUS=10000 server/epilod-sync/test/k6-load.js

import ws from "k6/ws";
import { check, sleep } from "k6";

const BASE_WS = __ENV.K6_STAGING_URL;
if (!BASE_WS) {
  throw new Error("K6_STAGING_URL must be set to an isolated staging Worker URL.");
}

const TARGET_VUS = Number(__ENV.VUS || 100);

export const options = {
  scenarios: {
    room_sync_and_reconnect: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "15s", target: TARGET_VUS },
        { duration: "45s", target: TARGET_VUS },
        { duration: "10s", target: 0 },
      ],
    },
  },
  thresholds: {
    ws_connecting: ["p(95)<1500"],
    checks: ["rate>0.99"],
  },
};

export default function () {
  const roomIdx = __VU % Math.max(1, Math.floor(TARGET_VUS / 4));
  const room = `k6-stage-room-${roomIdx}`;
  const url = `${BASE_WS}/ws?v=1&room=${encodeURIComponent(room)}`;

  const res = ws.connect(url, {}, function (socket) {
    let gotWelcome = false;
    socket.on("open", () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          username: `LoadUser${__VU}`,
          clientId: String(__VU).padStart(32, "0"),
        }),
      );
    });
    socket.on("message", (data) => {
      if (typeof data === "string" && data.includes('"type":"welcome"')) {
        gotWelcome = true;
      }
    });
    socket.setTimeout(() => {
      socket.send("ping");
    }, 3000);
    socket.setTimeout(() => {
      check(gotWelcome, { "received welcome": (v) => v === true });
      socket.close();
    }, 6000);
  });

  check(res, { "status is 101": (r) => r && r.status === 101 });
  sleep(1);
}
