import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ResearchRunId } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ResearchComputeService from "./ResearchComputeService.ts";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";

export const artifactLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "research",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* ResearchComputeService.ResearchComputeService;
    return handlers.handle(
      "artifact",
      Effect.fn("environment.research.artifact")(function* ({ params, query, endpoint }) {
        yield* annotateEnvironmentRequest(endpoint.identifier);
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        if (!/^[a-f0-9]{64}$/.test(params.artifactId))
          return HttpServerResponse.empty({ status: 404 });
        const file = yield* service
          .getArtifact(
            params.researchProjectId,
            params.runId,
            params.artifactId,
            query.preview === "1",
          )
          .pipe(Effect.option);
        if (file._tag === "None") return HttpServerResponse.empty({ status: 404 });
        const { artifact, body, truncated } = file.value;
        const disposition =
          artifact.contentType === "application/octet-stream" ? "attachment" : "inline";
        const filename = artifact.filename.replace(/[^a-zA-Z0-9._ -]/g, "_");
        return HttpServerResponse.uint8Array(body, {
          contentType: artifact.contentType,
          headers: {
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "content-disposition": `${disposition}; filename="${filename}"`,
            "x-preview-truncated": String(truncated),
          },
        });
      }),
    );
  }),
);

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const service = yield* ResearchComputeService.ResearchComputeService;
    return HttpRouter.add(
      "POST",
      "/api/research/runs/:runId/:operation",
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const id = params.runId,
          op = params.operation;
        if (
          !id ||
          !op ||
          !["metrics", "params", "artifacts", "status", "finish", "progress"].includes(op)
        )
          return HttpServerResponse.empty({ status: 404 });
        const req = yield* HttpServerRequest.HttpServerRequest;
        const auth = req.headers.authorization;
        if (!auth?.startsWith("Bearer ") || !service.authorize(id, auth.slice(7)))
          return HttpServerResponse.empty({ status: 401 });
        const body = yield* req.json;
        yield* service.ingest(ResearchRunId.make(id), auth.slice(7), op, body);
        return HttpServerResponse.empty({ status: 204 });
      }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 }))),
    );
  }),
);
