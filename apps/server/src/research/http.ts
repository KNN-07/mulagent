import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ResearchProjectId, ResearchRunId } from "@t3tools/contracts/research";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ResearchComputeService from "./ResearchComputeService.ts";
import * as Layer from "effect/Layer";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import { authenticateRawRouteWithScope } from "../http.ts";

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const service = yield* ResearchComputeService.ResearchComputeService;
    const download = HttpRouter.add(
      "GET",
      "/api/research/projects/:researchProjectId/runs/:runId/artifacts/:artifactId",
      Effect.gen(function* () {
        yield* authenticateRawRouteWithScope(AuthOrchestrationReadScope);
        const { researchProjectId, runId, artifactId } = yield* HttpRouter.params;
        if (
          !researchProjectId?.trim() ||
          !runId?.trim() ||
          !artifactId ||
          !/^[a-f0-9]{64}$/.test(artifactId)
        )
          return HttpServerResponse.empty({ status: 404 });
        const { artifact, body, truncated } = yield* service.getArtifact(
          ResearchProjectId.make(researchProjectId),
          ResearchRunId.make(runId),
          artifactId,
        );
        return HttpServerResponse.uint8Array(body, {
          contentType: artifact.contentType,
          headers: {
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "content-disposition":
              artifact.contentType === "application/octet-stream" ? "attachment" : "inline",
            "x-preview-truncated": String(truncated),
          },
        });
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
          ResearchOperationError: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
        }),
      ),
    );
    const upload = HttpRouter.add(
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
    return Layer.merge(download, upload);
  }),
);
