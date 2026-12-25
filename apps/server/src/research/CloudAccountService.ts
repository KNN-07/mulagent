import {
  CloudAccount,
  type CloudConnection,
  type CloudProvider,
} from "@t3tools/contracts/research";
import { ResearchOperationError } from "@t3tools/contracts/researchRpc";
import { cloudCommand, execute, type Execute } from "@t3tools/research-backends";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

const environmentJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeEnvironment = Schema.decodeUnknownEffect(environmentJson);
const encodeEnvironment = Schema.encodeEffect(environmentJson);
const decodeProviderData = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      gpuTypes: CloudAccount.fields.gpuTypes,
      accountLabel: CloudAccount.fields.accountLabel,
      balance: CloudAccount.fields.balance,
      spendPerHour: CloudAccount.fields.spendPerHour,
      balanceUnavailableReason: CloudAccount.fields.balanceUnavailableReason,
    }),
  ),
);
const failure = (operation: string) => new ResearchOperationError({ operation });
const name = (provider: CloudProvider) => "research-cloud-" + provider;
type Environment = Record<string, string>;
export const ResearchBackendExecute = Context.Reference<Execute>("t3/research/BackendExecute", {
  defaultValue: () => execute,
});
const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const uuid = () => random.uuidV4();
  const run = yield* ResearchBackendExecute;
  const store = yield* ServerSecretStore;
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const lock = yield* Semaphore.make(1);
  let flow: { id: string; verifier: string; until: number } | undefined;
  const command = (action: string, provider: CloudProvider, env: Environment) =>
    Effect.tryPromise({
      try: (signal) =>
        run(
          "python3",
          cloudCommand(action, provider),
          undefined,
          AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          env,
        ),
      catch: (cause) => {
        const message = cause instanceof Error ? cause.message : "";
        if (message.includes("spawn python3 ENOENT"))
          return failure("Install Python 3 on the server and make python3 available on PATH.");
        if (message === "Cloud provider software unavailable")
          return failure(
            provider === "colab"
              ? "Install google-colab-cli on the server for python3 or put its colab command on PATH."
              : provider === "modal"
                ? "Install modal on the server for python3 or put its modal command on PATH."
                : provider === "hf"
                  ? "Install huggingface_hub 2.7 or later for python3 or put the hf command on PATH."
                  : message,
          );
        if (["Cloud provider denied access", "Cloud provider request timed out"].includes(message))
          return failure(message);
        return failure(
          "Cloud provider request failed. Check credentials, CLI installation and connectivity.",
        );
      },
    });
  const read = Effect.fn("CloudAccountService.read")(function* (provider: CloudProvider) {
    const value = yield* store
      .get(name(provider))
      .pipe(Effect.mapError(() => failure("read cloud credentials")));
    if (Option.isNone(value)) return;
    return yield* decodeEnvironment(new TextDecoder().decode(value.value)).pipe(
      Effect.mapError(() => failure("decode cloud credentials")),
    );
  });
  const inspect = Effect.fn("CloudAccountService.inspect")(function* (
    provider: CloudProvider,
    env: Environment,
  ) {
    const output = yield* command("account", provider, env);
    const data = yield* decodeProviderData(output).pipe(
      Effect.mapError(() => failure("Invalid provider account response")),
    );
    return { ...data, connected: true, checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now())) };
  });
  const getCloudAccount = Effect.fn("CloudAccountService.get")(function* (provider: CloudProvider) {
    const env = yield* read(provider);
    if (env) return yield* inspect(provider, env);
    const tools = yield* command("tools", provider, {});
    if (tools.trim() === "server-login")
      return { ...(yield* inspect(provider, {})), serverLogin: true };
    return {
      connected: false,
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now())),
      gpuTypes: [],
    } satisfies CloudAccount;
  }, lock.withPermits(1));
  const startColabSignIn = Effect.fn("CloudAccountService.startColabSignIn")(function* () {
    const id = yield* uuid();
    const verifier = (yield* uuid()) + (yield* uuid());
    const verificationUrl = (yield* command("colab-start", "colab", {
      T3_COLAB_VERIFIER: verifier,
    })).trim();
    if (!verificationUrl.startsWith("https://accounts.google.com/"))
      return yield* failure("Invalid Google sign-in URL");
    flow = { id, verifier, until: now() + 600_000 };
    return { flowId: id, verificationUrl };
  }, lock.withPermits(1));
  const connectCloudProvider = Effect.fn("CloudAccountService.connect")(function* (
    input: CloudConnection,
  ) {
    let env: Environment;
    switch (input.provider) {
      case "hf":
        env = { HF_TOKEN: input.credentials.apiKey };
        break;
      case "runpod":
        env = { RUNPOD_API_KEY: input.credentials.apiKey };
        break;
      case "modal":
        env = {
          MODAL_TOKEN_ID: input.credentials.tokenId,
          MODAL_TOKEN_SECRET: input.credentials.tokenSecret,
        };
        break;
      case "colab": {
        if (!flow || flow.id !== input.credentials.flowId || flow.until <= now())
          return yield* failure("Colab sign-in expired");
        const verifier = flow.verifier;
        flow = undefined;
        env = {
          T3_COLAB_ADC: (yield* command("colab-complete", "colab", {
            T3_COLAB_VERIFIER: verifier,
            T3_COLAB_CODE: input.credentials.code,
          })).trim(),
        };
        break;
      }
    }
    const summary = yield* inspect(input.provider, env);
    const encoded = yield* encodeEnvironment(env).pipe(
      Effect.mapError(() => failure("encode cloud credentials")),
    );
    yield* store
      .set(name(input.provider), new TextEncoder().encode(encoded))
      .pipe(Effect.mapError(() => failure("store cloud credentials")));
    return summary;
  }, lock.withPermits(1));
  const disconnectCloudProvider = Effect.fn("CloudAccountService.disconnect")(function* (
    provider: CloudProvider,
  ) {
    yield* store
      .remove(name(provider))
      .pipe(Effect.mapError(() => failure("remove cloud credentials")));
    if (provider === "colab") flow = undefined;
  }, lock.withPermits(1));
  const checkAccount = Effect.fn("CloudAccountService.check")(function* (provider: CloudProvider) {
    return yield* inspect(provider, (yield* read(provider)) ?? {});
  });
  return {
    checkAccount,
    getCloudAccount,
    connectCloudProvider,
    disconnectCloudProvider,
    startColabSignIn,
    read,
  };
});
export class CloudAccountService extends Context.Service<
  CloudAccountService,
  Effect.Success<typeof make>
>()("t3/research/CloudAccountService") {}
export const layer = Layer.effect(CloudAccountService, make);
