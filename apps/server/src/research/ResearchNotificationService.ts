import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Context from "effect/Context";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type * as NodeSqlite from "node:sqlite";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { AgentAwarenessRelay, type ResearchPushActivity } from "../relay/AgentAwarenessRelay.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ResearchLedgerService } from "./ResearchLedgerService.ts";

const messages = {
  question: { headline: "Research question is ready", phase: "waiting_for_input" },
  gate: { headline: "Research gate needs a decision", phase: "waiting_for_approval" },
  compute: { headline: "Compute hold needs approval", phase: "waiting_for_approval" },
  claim: { headline: "Research claim is ready for review", phase: "waiting_for_approval" },
  finished: { headline: "Research run finished", phase: "completed" },
  failed: { headline: "Research run failed", phase: "failed" },
} as const satisfies Record<string, Pick<ResearchPushActivity, "headline" | "phase">>;

type NotificationKind = keyof typeof messages;
type EventKind = NotificationKind | "resolved";

export interface ResearchNotificationEvent {
  readonly kind: EventKind;
  readonly id: string;
  readonly researchProjectId: string;
  readonly threadId: ThreadId;
}

function isEventKind(kind: unknown): kind is EventKind {
  return kind === "resolved" || (typeof kind === "string" && Object.hasOwn(messages, kind));
}

export function watchResearchNotificationEvents(db: NodeSqlite.DatabaseSync) {
  // The triggers participate in the ledger transaction, including its rollback.
  db.exec(`
    CREATE TEMP TABLE research_notification_events (
      kind TEXT NOT NULL, id TEXT NOT NULL, project TEXT NOT NULL, node TEXT, branch TEXT
    );
    CREATE TEMP TRIGGER notify_research_gate AFTER INSERT ON main.gates
    WHEN json_extract(new.payload, '$.status') = 'open'
    BEGIN
      INSERT INTO research_notification_events VALUES (
        CASE json_extract(new.payload, '$.kind')
          WHEN 'question' THEN 'question' WHEN 'budget' THEN 'compute'
          WHEN 'claims' THEN 'claim' ELSE 'gate'
        END, new.id, new.project, json_extract(new.payload, '$.nodeId'), NULL
      );
    END;
    CREATE TEMP TRIGGER notify_research_gate_resolved AFTER UPDATE ON main.gates
    WHEN json_extract(old.payload, '$.status') = 'open' AND json_extract(new.payload, '$.status') <> 'open'
    BEGIN
      INSERT INTO research_notification_events VALUES (
        'resolved', new.id, new.project, coalesce(json_extract(new.payload, '$.nodeId'),
          (SELECT r.node FROM research_reservations res JOIN runs r ON r.id=res.run WHERE res.gate=new.id)
        ),
        (SELECT r.branch FROM research_reservations res JOIN runs r ON r.id=res.run WHERE res.gate=new.id)
      );
    END;
    CREATE TEMP TRIGGER notify_research_claim_resolved AFTER UPDATE ON main.findings
    WHEN json_extract(old.payload, '$.status') IN ('critic-passed', 'critic-broken')
      AND json_extract(new.payload, '$.status') NOT IN ('critic-passed', 'critic-broken')
    BEGIN
      INSERT INTO research_notification_events VALUES ('resolved', new.id, new.project, NULL, NULL);
    END;
  `);
  for (const operation of ["INSERT", "UPDATE"] as const) {
    const changed =
      operation === "UPDATE"
        ? " AND json_extract(old.payload, '$.status') <> json_extract(new.payload, '$.status')"
        : "";
    db.exec(`
      CREATE TEMP TRIGGER notify_research_run_${operation} AFTER ${operation} ON main.runs
      WHEN json_extract(new.payload, '$.status') IN ('finished', 'failed')${changed}
      BEGIN
        INSERT INTO research_notification_events VALUES (
          json_extract(new.payload, '$.status'), new.id, new.project,
          json_extract(new.payload, '$.nodeId'), new.branch
        );
      END;
      CREATE TEMP TRIGGER notify_research_claim_${operation} AFTER ${operation} ON main.findings
      WHEN json_extract(new.payload, '$.status') IN ('critic-passed', 'critic-broken')${changed}
      BEGIN
        INSERT INTO research_notification_events VALUES ('claim', new.id, new.project, NULL, NULL);
      END;
    `);
  }
  const next = db.prepare(`
    SELECT e.rowid AS sequence, e.kind, e.id, e.project, coalesce(
      s.thread, json_extract(b.payload, '$.threadId'), json_extract(p.payload, '$.threadId'),
      (SELECT thread FROM research_sessions WHERE project=e.project ORDER BY rowid LIMIT 1)
    ) AS thread
    FROM research_notification_events e
    JOIN projects p ON p.id=e.project
    LEFT JOIN research_reservations res ON e.kind='compute' AND res.gate=e.id
    LEFT JOIN runs r ON r.id=res.run
    LEFT JOIN research_sessions s ON s.project=e.project
      AND s.node=coalesce(e.node, json_extract(r.payload, '$.nodeId'))
    LEFT JOIN branches b ON b.project=e.project AND b.id=coalesce(e.branch, r.branch)
    ORDER BY e.rowid
  `);
  const clear = db.prepare("DELETE FROM research_notification_events WHERE rowid=?");
  return Effect.sync(() => {
    const rows = next.all();
    return rows.flatMap(({ sequence, kind, id, project, thread }): ResearchNotificationEvent[] => {
      if (
        !isEventKind(kind) ||
        typeof id !== "string" ||
        typeof project !== "string" ||
        typeof thread !== "string" ||
        !thread ||
        (typeof sequence !== "number" && typeof sequence !== "bigint")
      )
        return [];
      clear.run(sequence);
      return [{ kind, id, researchProjectId: project, threadId: ThreadId.make(thread) }];
    });
  });
}

type NotificationSettings = NonNullable<ServerSettings["researchNotifications"]>;

function httpsUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url : undefined;
  } catch {
    return undefined;
  }
}

export const makeResearchNotificationService = Effect.gen(function* () {
  const secrets = yield* SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const deliver = Effect.fn("ResearchNotificationService.deliver")(function* (
    config: NotificationSettings,
    environmentId: EnvironmentId,
    event: ResearchNotificationEvent & { readonly kind: NotificationKind },
  ) {
    const origin = httpsUrl(config.appOrigin ?? DEFAULT_HOSTED_APP_URL);
    if (!origin) {
      yield* Effect.logWarning("Research notification app origin must use HTTPS");
      return;
    }
    const link = hostedThreadLink({ environmentId, threadId: event.threadId }, origin.origin);
    const headline = messages[event.kind].headline;
    const text = `${headline}\n${link}`;
    const values = yield* secrets.read(
      config.destinations.map((destination) =>
        destination.kind === "telegram" ? destination.botToken : destination.url,
      ),
    );
    yield* Effect.forEach(
      config.destinations,
      (destination, index) =>
        Effect.gen(function* () {
          const value = values[index];
          if (!value) return false;
          const telegram = destination.kind === "telegram";
          if (telegram && !/^\d+:[A-Za-z0-9_-]+$/.test(value)) return false;
          const url = httpsUrl(
            telegram ? `https://api.telegram.org/bot${value}/sendMessage` : value,
          );
          if (!url) return false;
          const body =
            destination.kind === "telegram"
              ? { chat_id: destination.chatId, text, link_preview_options: { is_disabled: true } }
              : destination.kind === "slack"
                ? { text, unfurl_links: false, unfurl_media: false }
                : { ...event, environmentId, headline, link };
          const response = yield* http
            .execute(HttpClientRequest.post(url.href).pipe(HttpClientRequest.bodyJsonUnsafe(body)))
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
              Effect.withTracerEnabled(false),
              Effect.timeout("10 seconds"),
              Effect.option,
            );
          return (
            response._tag === "Some" && response.value.status >= 200 && response.value.status < 300
          );
        }).pipe(
          Effect.flatMap((ok) =>
            ok
              ? Effect.void
              : Effect.logWarning("Research notification delivery failed", {
                  destination: destination.kind,
                  id: event.id,
                  kind: event.kind,
                }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
  });
  return { deliver };
});

export class ResearchNotificationService extends Context.Service<
  ResearchNotificationService,
  Effect.Success<typeof makeResearchNotificationService>
>()("t3/research/ResearchNotificationService") {}

export const layer = Layer.effect(ResearchNotificationService, makeResearchNotificationService);

export const listenerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* ResearchLedgerService;
    const settings = yield* ServerSettingsService;
    const notifications = yield* ResearchNotificationService;
    const environment = yield* ServerEnvironment;
    const awareness = yield* AgentAwarenessRelay;
    const readEvents = watchResearchNotificationEvents(store.db);
    yield* store.changes.pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const events = yield* readEvents;
          if (!events.length) return;
          const environmentId = yield* environment.getEnvironmentId;
          const config = yield* Effect.option(settings.getSettings);
          const destinations =
            config._tag === "Some" ? config.value.researchNotifications : undefined;
          for (const event of events) {
            if (event.kind === "resolved") {
              yield* awareness.publishThread(event.threadId);
              continue;
            }
            const updatedAt = DateTime.formatIso(yield* DateTime.now);
            yield* awareness.publishResearchActivity(event.threadId, {
              ...messages[event.kind],
              updatedAt,
            });
            if (destinations)
              yield* notifications.deliver(destinations, environmentId, {
                ...event,
                kind: event.kind,
              });
          }
        }),
      ),
      Effect.forkScoped,
    );
  }),
);
