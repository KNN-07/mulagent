import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import cloud


class CloudTests(unittest.TestCase):
    def test_hf_rental_recovers_without_relaunch_and_releases_private_output(self):
        import zipfile
        hub = Mock()
        hub.whoami.return_value = {"name": "researcher"}
        gpu = types.SimpleNamespace(type="gpu", quantity="2", vram="48 GB")
        hub.list_jobs_hardware.return_value = [types.SimpleNamespace(
            accelerator=gpu, name="l4x2", pretty_name="2x L4", unit_label="minute",
            unit_cost_micro_usd=50000, availability="available")]
        module = types.SimpleNamespace(Volume=Mock())
        config = {"cloudProvider": "hf", "defaultImage": "team/trainer:v1", "spendCapUsd": 9,
                  "description": {"id": "gpu", "gpusTotal": 2, "accelerator": "l4x2", "usdPerGpuHour": 1.5}}
        request = {"config": config, "maximumCost": 3, "job": {"command": ["python", "trial.py"],
            "artifacts": [".mulagent-output"], "resources": {"hours": 1, "gpus": 2},
            "env": {"MULAGENT_TOKEN": "sensitive"}}}
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, huggingface_hub=module), \
                patch.object(cloud, "hf_api", return_value=hub), contextlib.redirect_stdout(io.StringIO()):
            hub.list_jobs.return_value = []
            cloud.check(config)
            hub.create_bucket.assert_not_called()
            hub.run_job.assert_not_called()
            for case in ["lost", "cancel", "price"]:
                root = Path(tmp) / case
                (root / "work").mkdir(parents=True)
                (root / "work" / "trial.py").write_text("pass")
                (root / "log").touch()
                remote = types.SimpleNamespace(id="job-" + case, labels={"mulagent": case},
                    status=types.SimpleNamespace(stage="RUNNING"), started_at=None,
                    finished_at=None, durations=types.SimpleNamespace(running_secs=42))
                hub.inspect_job.return_value = remote
                hub.run_job.return_value = remote
                hub.run_job.side_effect = TimeoutError if case == "lost" else None
                hub.fetch_job_logs.return_value = ["GPU ready"]
                hub.bucket_info.return_value.private = True
                if case == "price":
                    config["description"]["usdPerGpuHour"] = 1.0
                with patch("sys.stdin", io.StringIO(json.dumps(request))):
                    if case == "lost":
                        with self.assertRaises(TimeoutError):
                            cloud.submit(root)
                        hub.list_jobs.return_value = [remote]
                    elif case == "price":
                        with self.assertRaises(ValueError):
                            cloud.submit(root)
                        self.assertEqual(hub.run_job.call_count, 2)
                        self.assertEqual(hub.create_bucket.call_count, 2)
                        continue
                    else:
                        cloud.submit(root)
                bucket = "researcher/mulagent-" + case
                hub.create_bucket.assert_called_with(bucket_id=bucket, private=True, exist_ok=False)
                args = hub.run_job.call_args.kwargs
                self.assertEqual(args["timeout"], 3600)
                self.assertEqual(args["attempts"], 1)
                self.assertEqual(args["secrets"], request["job"]["env"])
                self.assertNotIn("sensitive", (root / "provider.json").read_text() + str(args["command"]))
                cloud.handle("status", root)
                self.assertEqual(json.loads((root / "provider.json").read_text())["native"], remote.id)
                hub.delete_bucket.assert_not_called()
                if case == "lost":
                    remote.status.stage = "COMPLETED"
                    def download(bucket_id, files):
                        with zipfile.ZipFile(files[0][1], "w") as archive:
                            archive.writestr(".mulagent-output/receipt.jsonl", "done")
                    hub.download_bucket_files.side_effect = download
                    cloud.handle("status", root)
                    cloud.handle("fetch", root)
                    self.assertEqual((root / "work/.mulagent-output/receipt.jsonl").read_text(), "done")
                    self.assertEqual(hub.run_job.call_count, 1)
                else:
                    hub.cancel_job.side_effect = lambda **_: setattr(remote.status, "stage", "CANCELED")
                    cloud.handle("cancel", root)
                    hub.cancel_job.assert_called_once_with(job_id=remote.id, namespace="researcher")
                hub.delete_bucket.assert_called_once_with(bucket, missing_ok=True)
                result = json.loads((root / "cloud-status.json").read_text())
                self.assertEqual(result["state"], "succeeded" if case == "lost" else "cancelled")
                self.assertEqual(result["elapsedSeconds"], 42)
                hub.delete_bucket.reset_mock()

    def test_runpod_account_authenticates_using_only_environment(self):
        payload = {"data": {"myself": {"clientBalance": 5.5, "currentSpendPerHr": 0.4},
                            "gpuTypes": [{"id": "T4", "displayName": "Tesla T4",
                                          "memoryInGb": 16, "securePrice": 0.22}]}}
        with patch.dict(cloud.os.environ, RUNPOD_API_KEY="sensitive"), patch(
                "urllib.request.urlopen", return_value=io.BytesIO(json.dumps(payload).encode())) as post:
            summary = cloud.cloud_account("runpod")
        req = post.call_args.args[0]
        self.assertEqual(req.get_header("Authorization"), "Bearer sensitive")
        self.assertNotIn("sensitive", req.full_url + req.data.decode() + json.dumps(summary))
        self.assertEqual(summary["balance"], {"unit": "usd", "amount": 5.5})
        self.assertEqual(summary["gpuTypes"][0]["usdPerGpuHour"], 0.22)

    def test_modal_reports_pricing_without_billing_access(self):
        modal = types.SimpleNamespace(App=Mock())
        with patch.dict(sys.modules, modal=modal):
            summary = cloud.cloud_account("modal")
        self.assertNotIn("balance", summary)
        self.assertIn("balanceUnavailableReason", summary)
        self.assertEqual(summary["gpuTypes"][0]["id"], "T4")
        modal.App.lookup.assert_called_once_with("mulagent")

    def test_colab_reconciles_a_lost_assignment_by_the_original_job_id(self):
        import uuid
        key = uuid.uuid4()
        session = "mulagent-" + str(key)
        proxy = types.SimpleNamespace(token="vm-token", url="https://test.invalid", expires_at=lambda: None)
        class Assignment:
            runtime_proxy_info = proxy
            endpoint = "endpoint"
        client = Mock()
        client.assign.return_value = Assignment()
        client._get_assignment.return_value = Assignment()
        state = types.SimpleNamespace(store=Mock(), client=client)
        shape = types.SimpleNamespace(value="T4", name="STANDARD")
        modules = {"colab_cli.auth": types.SimpleNamespace(AuthProvider=types.SimpleNamespace(ADC="adc", OAUTH2="oauth2")),
                   "colab_cli.common": types.SimpleNamespace(state=state),
                   "colab_cli.commands.session": types.SimpleNamespace(resolve_runtime_options=lambda **_: (shape,shape,shape)),
                   "colab_cli.state": types.SimpleNamespace(SessionState=types.SimpleNamespace),
                   "colab_cli.client": types.SimpleNamespace(Assignment=Assignment)}
        with patch.dict(sys.modules, modules):
            for action in ("new","release"):
                with patch.object(sys,"argv",["cloud",action,session,"T4","state-file"]):
                    exec(cloud.COLAB_ASSIGNMENT, {})
        client.assign.assert_called_once_with(key,shape,shape,shape)
        client._get_assignment.assert_called_once_with(key,shape,shape,shape)
        client.unassign.assert_called_once_with("endpoint")

    def test_colab_adc_reaches_only_the_cli_through_a_private_descriptor(self):
        def invoke(argv, **kwargs):
            self.assertEqual(argv, [sys.executable, "-m", "colab_cli.cli", "--auth=adc", "usage"])
            self.assertNotIn("T3_COLAB_ADC", kwargs["env"])
            path = Path(kwargs["env"]["GOOGLE_APPLICATION_CREDENTIALS"])
            self.assertEqual(path.read_text(), "private-credential")
            self.assertEqual(path.stat().st_mode & 0o077, 0)
            return types.SimpleNamespace(stdout="ok")
        with patch.dict(cloud.os.environ, T3_COLAB_ADC="private-credential"), patch(
                "subprocess.run", side_effect=invoke):
            self.assertEqual(cloud.colab(["usage"]), "ok")

    def test_colab_usage_and_gpu_validation(self):
        with patch.object(cloud, "colab", return_value="Current balance: 44.50 compute units\nUsage rate: 2.50/hr\nActive assignments: 1"):
            summary = cloud.cloud_account("colab")
        self.assertEqual(summary["balance"], {"amount": 44.5, "unit": "compute_units"})
        self.assertEqual(summary["spendPerHour"], 2.5)
        self.assertNotIn("computeUnitsPerHour", summary["gpuTypes"][0])
        with patch.object(cloud, "colab") as cli, self.assertRaises(ValueError):
            cloud.submit_colab(Path("test"), {"description":{"accelerator":"invalid"}}, {}, {}, 20)
        cli.assert_not_called()

    def test_colab_uses_fresh_sessions_and_stops_on_all_terminal_paths(self):
        import time
        import zipfile
        usage = "Current balance: 20 compute units\nUsage rate: 4/hr\nActive assignments: 1"
        cfg = {"description": {"accelerator": "T4", "usdPerGpuHour": 1}}
        job = {"runId":"run", "command":["true"], "resources":{"gpus":1}}
        with tempfile.TemporaryDirectory() as tmp:
            sessions = set()
            stopped = []
            for case in ("success", "failure", "cancel", "timeout", "upload-error"):
                root = Path(tmp) / case
                (root / "work").mkdir(parents=True)
                def cli(args, **kwargs):
                    if args[0] == "usage":
                        return usage
                    session = args[2]
                    if args[0] == "new":
                        self.assertNotIn(session, sessions)
                        self.assertEqual(args[3:], ["--gpu","T4"])
                        sessions.add(session)
                    if args[0] == "upload" and case == "upload-error":
                        raise ValueError("upload")
                    if args[0] == "stop":
                        stopped.append(session)
                    if args[0] == "download" and args[3].endswith(".zip"):
                        with zipfile.ZipFile(args[4], "w") as archive:
                            archive.writestr("metric", "3")
                    return ""
                info = {"provider":"colab","files":["metric"]}
                with patch.object(cloud, "colab", side_effect=cli), patch.object(
                        cloud, "colab_exec", return_value="T3_RESULT=" + ("1" if case == "failure" else "0")):
                    if case == "upload-error":
                        with self.assertRaisesRegex(ValueError, "upload"):
                            cloud.submit_colab(root, cfg, job, info, 30)
                    else:
                        cloud.submit_colab(root, cfg, job, info, 30)
                        if case == "timeout":
                            info["deadline"] = time.time() - 1
                        with contextlib.redirect_stdout(io.StringIO()):
                            cloud.handle_colab("cancel" if case == "cancel" else "status", root, info)
                    result = json.loads((root / "cloud-status.json").read_text())
                    state = {"success":"succeeded","cancel":"cancelled"}.get(case,"failed")
                    self.assertEqual(result["state"], state)
                    if case == "success":
                        self.assertEqual((root/"work"/"metric").read_text(), "3")
            self.assertCountEqual(stopped, sessions)

    def test_checks_provider_without_creating_compute_resources(self):
        with patch.object(cloud, "api") as api:
            cloud.check({"cloudProvider": "runpod", "endpoint": "fixture"})
            api.assert_called_once_with("fixture", "health")

        class NotFoundError(Exception):
            pass

        modal = types.ModuleType("modal")
        modal.exception = types.SimpleNamespace(NotFoundError=NotFoundError)
        modal.App = types.SimpleNamespace(lookup=Mock(side_effect=NotFoundError))
        config = {"cloudProvider": "modal", "description": {"id": "gpu", "gpusTotal": 2}}
        with patch.dict(sys.modules, modal=modal), contextlib.redirect_stdout(io.StringIO()) as output:
            cloud.check(config)
            cloud.monitor(config)
        self.assertEqual(modal.App.lookup.call_args_list, [call("mulagent"), call("mulagent")])
        self.assertEqual(json.loads(output.getvalue()), {"gpusFree": 2, "queueDepth": 0})

    def test_runpod_round_trip_and_persistent_cap(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, runpod=types.ModuleType("runpod")):
            import runpod_worker
            root = Path(tmp) / "job"
            work = root / "work"
            work.mkdir(parents=True)
            (work / "source").write_text("metric=42")
            cfg = {"cloudProvider": "runpod", "description": {"id": "gpu"},
                   "defaultImage": "worker:v1", "endpoint": "fixture", "spendCapUsd": 1}
            request = {"maximumCost": 1, "config": cfg, "job": {
                "command": ["sh", "-c", "cat source > metric; echo measured"],
                "artifacts": [], "metrics": ["metric"], "resources": {"hours": 1, "gpus": 1}}}
            output = {}

            def api(endpoint, operation, body=None):
                self.assertEqual(endpoint, "fixture")
                if operation == "run":
                    self.assertEqual(body["policy"]["executionTimeout"], 3600000)
                    output.update(runpod_worker.handle(body))
                    return {"id": "native"}
                self.assertEqual(operation, "status/native")
                return {"status": "COMPLETED", "output": output}

            with patch.object(cloud, "api", side_effect=api), contextlib.redirect_stdout(io.StringIO()) as stdout:
                with patch("sys.stdin", io.StringIO(json.dumps(request))):
                    cloud.submit(root)
                cloud.handle("status", root)
                self.assertIn('"state": "succeeded"', stdout.getvalue())
                cloud.handle("fetch", root)
                self.assertEqual((root / "log").read_text(), "measured\n")
                self.assertEqual((work / "metric").read_text(), "metric=42")
                with patch("sys.stdin", io.StringIO(json.dumps(request))), self.assertRaisesRegex(ValueError, "cap"):
                    cloud.submit(Path(tmp) / "second")


if __name__ == "__main__":
    unittest.main()
