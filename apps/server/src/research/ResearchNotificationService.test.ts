import * as NodeSqlite from "node:sqlite";
import { it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { ResearchLedger } from "@t3tools/research-core";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { expect } from "vite-plus/test";
import {
  makeResearchNotificationService,
  watchResearchNotificationEvents,
} from "./ResearchNotificationService.ts";

it.effect("captures committed gates and terminal runs without replaying unchanged rows", () =>
  Effect.gen(function* () {
    const { db } = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const db = new NodeSqlite.DatabaseSync(":memory:");
        return { db, ledger: new ResearchLedger(db) };
      }),
      ({ ledger }) => Effect.sync(() => ledger.close()),
    );
    db.exec(`
    CREATE TABLE research_sessions (node TEXT, project TEXT, thread TEXT);
    CREATE TABLE research_reservations (run TEXT, gate TEXT);
    INSERT INTO projects VALUES ('project', '{"threadId":"root"}');
    INSERT INTO branches VALUES ('branch','project','{"threadId":"branch-thread"}');
    INSERT INTO workflow_nodes (id,project,payload) VALUES ('node','project','{"branchId":"branch"}');
    INSERT INTO research_sessions VALUES ('node','project','node-thread');
    INSERT INTO gates (id,project,payload) VALUES ('old','project','{"kind":"question","status":"open"}');
  `);
    const readEvents = watchResearchNotificationEvents(db);
    expect(yield* readEvents).toEqual([]);
    db.exec(`
    BEGIN;
    INSERT INTO gates (id,project,payload) VALUES ('rolled-back','project','{"kind":"question","status":"open"}');
    ROLLBACK;
    INSERT INTO gates (id,project,payload) VALUES ('question','project','{"nodeId":"node","kind":"question","status":"open"}');
    INSERT INTO gates (id,project,payload) VALUES ('ballot','project','{"kind":"pick-ideas","status":"open"}');
    INSERT INTO runs (id,project,payload) VALUES ('run','project','{"branchId":"branch","status":"running"}');
    INSERT INTO runs (id,project,payload) VALUES ('run2','project','{"branchId":"branch","status":"running"}');
    INSERT INTO gates (id,project,payload) VALUES ('hold','project','{"kind":"budget","status":"open"}');
    INSERT INTO research_reservations VALUES ('run','hold');
    UPDATE runs SET payload=json_set(payload,'$.status','finished') WHERE id='run';
    UPDATE runs SET payload=json_set(payload,'$.change','amended') WHERE id='run';
    UPDATE runs SET payload=json_set(payload,'$.status','failed') WHERE id='run2';
    INSERT INTO findings VALUES ('claim','project','{"status":"critic-passed"}');
  `);
    expect((yield* readEvents).map(({ kind, id, threadId }) => [kind, id, threadId])).toEqual([
      ["question", "question", "node-thread"],
      ["gate", "ballot", "root"],
      ["compute", "hold", "branch-thread"],
      ["finished", "run", "branch-thread"],
      ["failed", "run2", "branch-thread"],
      ["claim", "claim", "root"],
    ]);
    expect(yield* readEvents).toEqual([]);
  }),
);

it.effect("POSTs webhook, Slack, and Telegram payloads with an encoded thread link", () =>
  Effect.gen(function* () {
    const provider = SecretProviderId.make("test");
    const references = ["hook", "slack", "telegram"].map((reference) => ({ provider, reference }));
    const secretValues = [
      "https://receiver.example/webhook",
      "https://hooks.slack.com/services/test",
      "123:fake_token",
    ];
    const requests = new Map<string, unknown>();
    const post = HttpClient.make((request) => {
      expect(request.method).toBe("POST");
      if (request.body._tag !== "Uint8Array") throw Error("Expected JSON request body");
      const payload: unknown = JSON.parse(new TextDecoder().decode(request.body.body));
      requests.set(request.url, payload);
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(null, { status: request.url === secretValues[0] ? 503 : 200 }),
        ),
      );
    });
    const event = {
      kind: "question" as const,
      id: "gate",
      researchProjectId: "project",
      threadId: ThreadId.make("thread/with spaces"),
    };
    const environmentId = EnvironmentId.make("remote");
    yield* Effect.gen(function* () {
      const service = yield* makeResearchNotificationService;
      yield* service.deliver(
        {
          appOrigin: "https://mulagent.example",
          destinations: [
            { kind: "webhook", url: references[0]! },
            { kind: "slack", url: references[1]! },
            { kind: "telegram", botToken: references[2]!, chatId: "-123" },
          ],
        },
        environmentId,
        event,
      );
    }).pipe(
      Effect.provideService(SecretResolver, {
        read: (wanted) => {
          expect(wanted).toEqual(references);
          return Effect.succeed(secretValues);
        },
        invalidate: () => Effect.void,
        label: () => Effect.succeed("test"),
      }),
      Effect.provideService(HttpClient.HttpClient, post),
    );
    const link = "https://mulagent.example/threads/remote/thread%2Fwith%20spaces";
    const headline = "Research question is ready";
    expect(requests.get(secretValues[0]!)).toEqual({ ...event, environmentId, link, headline });
    expect(requests.get(secretValues[1]!)).toMatchObject({ text: `${headline}\n${link}` });
    expect(requests.get("https://api.telegram.org/bot123:fake_token/sendMessage")).toMatchObject({
      chat_id: "-123",
      text: `${headline}\n${link}`,
    });
  }),
);
