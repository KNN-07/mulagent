"""Provider-side resource lifetime is bounded even if the scheduler disconnects."""
import base64
from contextlib import closing
import importlib.util
import json
import math
import os
from pathlib import Path
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


def use_provider_python(provider):
    # uv tool and pipx expose a CLI on PATH but keep its imports in a private venv.
    module = {"colab": "colab_cli", "modal": "modal", "hf": "huggingface_hub"}.get(provider)
    if not module or importlib.util.find_spec(module) is not None:
        return
    command = shutil.which(provider)
    if command:
        python = Path(command).resolve().with_name("python")
        if ((python.parent.parent / "pyvenv.cfg").is_file() and python.is_file()
                and python.parent != Path(sys.executable).parent):
            os.execv(python, [str(python), *sys.orig_argv[1:]])
    sys.exit("Cloud provider software unavailable")


def has_server_login(provider):
    if provider == "hf":
        from huggingface_hub import get_token
        return bool(get_token())
    if provider == "modal":
        from modal.config import config
        return bool(config.get("token_id") and config.get("token_secret"))
    if provider == "runpod":
        return bool(os.environ.get("RUNPOD_API_KEY"))
    return False


def api(endpoint, operation, body=None):
    req = urllib.request.Request(
        f"https://api.runpod.ai/v2/{endpoint}/{operation}",
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['RUNPOD_API_KEY']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response)


def save(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
    os.replace(tmp.name, path)


def submit(root):
    req = json.load(sys.stdin)
    cfg, job = req["config"], req["job"]
    resources = job["resources"]
    if cfg["cloudProvider"] == "hf" and ((root / "provider.json").exists() or (root / "cloud-status.json").exists()):
        raise ValueError("Attempt already submitted")
    with closing(sqlite3.connect(root.parent / "cloud-budget.sqlite")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS reservations (job TEXT PRIMARY KEY, backend TEXT NOT NULL, usd REAL NOT NULL)")
        spent, = db.execute("SELECT coalesce(sum(usd),0) FROM reservations WHERE backend=?", (cfg["description"]["id"],)).fetchone()
        if spent + req["maximumCost"] > cfg["spendCapUsd"]:
            if cfg["cloudProvider"] in ("colab", "hf"):
                save(root / "cloud-status.json", b'{"state":"failed","elapsedSeconds":0}')
                (root / "cloud-fetched").touch()
            raise ValueError("Cloud spend cap exhausted")
        db.execute("INSERT INTO reservations VALUES (?,?,?)", (root.name,cfg["description"]["id"],req["maximumCost"]))
    seconds = math.ceil(resources["hours"] * 3600)
    image = resources.get("image", cfg.get("defaultImage"))
    provider = cfg["cloudProvider"]
    info = {"provider": provider, "files": job["artifacts"] + job.get("metrics", [])}
    if provider == "hf":
        submit_hf(root, cfg, job, info, seconds)
    elif provider == "colab":
        submit_colab(root, cfg, job, info, seconds)
    elif provider == "modal":
        import modal
        volume_name = "mulagent-" + root.name
        vol = modal.Volume.from_name(volume_name, create_if_missing=True)
        if job.get("runId"):
            for name in info["files"]:
                (root / "work" / name).mkdir(parents=True, exist_ok=True)
        with vol.batch_upload() as upload:
            upload.put_directory(root / "work", "/work")
        app = modal.App.lookup("mulagent", create_if_missing=True)
        gpu = cfg["description"].get("accelerator")
        command = shlex.join(job["command"]) + " > /data/log 2>&1"
        if job.get("runId"):
            command = "date +%s > /data/started; " + command + "; rc=$?; date +%s > /data/ended; exit $rc"
        sandbox = modal.Sandbox.create(
            "sh", "-c", command if job.get("runId") else "exec " + command,
            workdir="/data/work", image=modal.Image.from_registry(image), app=app,
            volumes={"/data": vol}, timeout=seconds, env=job.get("env", {}),
            **({"block_network": True} if job.get("runId") else {}),
            gpu=f"{gpu}:{resources['gpus']}" if resources["gpus"] else None,
            cpu=resources.get("cpus"), memory=math.ceil(resources["memGb"]*1024) if "memGb" in resources else None,
        )
        try:
            sandbox.set_tags({"backend":cfg["description"]["id"], "gpus":str(resources["gpus"])})
        except Exception:
            sandbox.terminate()
            raise
        info.update(native=sandbox.object_id, volume=volume_name, research=bool(job.get("runId")))
    else:
        endpoint = cfg["endpoint"]
        files = {}
        executable = []
        size = 0
        for path in (root / "work").rglob("*"):
            if path.is_file() and not path.is_symlink():
                size += path.stat().st_size
                if size > 6_000_000:
                    raise ValueError("RunPod inline workspace exceeds 6 MB")
                name = str(path.relative_to(root / "work"))
                if path.stat().st_mode & 0o111:
                    executable.append(name)
                files[name] = base64.b64encode(path.read_bytes()).decode()
        result = api(endpoint, "run", {"input": {"command": job["command"], "env": job.get("env", {}),
                     "files": files, "executable": executable, "artifacts": info["files"]}, "policy": {"executionTimeout": seconds*1000}})
        info.update(endpoint=endpoint, native=result["id"])
    save(root / "provider.json", json.dumps(info).encode())
    print(info["native"])


def handle(action, root, provider=None):
    if action == "status" and (root/"cloud-status.json").exists():
        print((root/"cloud-status.json").read_text())
        return
    if action == "fetch" and (root/"cloud-fetched").exists():
        return
    if action == "status" and provider == "hf" and not (root / "provider.json").exists():
        # The launch intent is always durable before a provider request.
        print(json.dumps({"state": "failed", "elapsedSeconds": 0}))
        return
    info = json.loads((root / "provider.json").read_text())
    if info["provider"] == "hf":
        return handle_hf(action, root, info)
    if info["provider"] == "colab":
        try:
            return handle_colab(action, root, info)
        except Exception:
            if action != "status" or (root / "colab-terminal.json").exists():
                raise
            finish_colab(root, info["native"], {"state":"failed"})
            print((root / "cloud-status.json").read_text())
            return
    if info["provider"] == "modal":
        import modal
        if action in ("status", "cancel"):
            sb = modal.Sandbox.from_id(info["native"])
        if action == "cancel":
            sb.terminate()
            return
        vol = modal.Volume.from_name(info["volume"])
        if action == "status":
            code = sb.poll()
            try:
                save(root / "log", b"".join(vol.read_file("/log")))
            except FileNotFoundError:
                pass
            status = {"state":"running"} if code is None else {"state":"succeeded" if code==0 else "failed","exitCode":code}
            if code is not None and info.get("research"):
                try:
                    started = int(b"".join(vol.read_file("/started")))
                    ended = int(b"".join(vol.read_file("/ended")))
                    status["elapsedSeconds"] = max(0, ended - started)
                except (FileNotFoundError, ValueError):
                    pass
            if code is not None:
                save(root/"cloud-status.json",json.dumps(status).encode())
            print(json.dumps(status))
        else:
            import subprocess
            for name in info["files"]:
                path = root / "work" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                subprocess.run([sys.executable, "-m", "modal", "volume", "get", "--force", info["volume"], "/work/"+name, str(path)], check=True)
            (root/"cloud-fetched").touch()
            subprocess.run([sys.executable, "-m", "modal", "volume", "delete", "--yes", "--allow-missing", info["volume"]], check=True)
    else:
        endpoint, native = info["endpoint"], info["native"]
        if action == "cancel":
            api(endpoint, "cancel/"+native, {})
            return
        cache = root/"runpod-result.json"
        result = json.loads(cache.read_text()) if cache.exists() else api(endpoint, "status/"+native)
        if result.get("status") in ("COMPLETED","FAILED","CANCELLED","TIMED_OUT") and not cache.exists():
            save(cache,json.dumps(result).encode())
        progress = result.get("progress")
        if isinstance(progress, str):
            save(root/"log",progress.encode())
        output = result.get("output") or {}
        if "log" in output:
            save(root / "log", output["log"].encode())
        if action == "status":
            state = {"IN_QUEUE":"queued", "IN_PROGRESS":"running","COMPLETED":"succeeded",
                     "FAILED":"failed","CANCELLED":"cancelled","TIMED_OUT":"failed"}.get(result.get("status"), "unknown")
            if state == "succeeded" and output.get("exitCode") != 0:
                state = "failed"
            execution_ms = result.get("executionTime")
            print(json.dumps({"state":state, **({"elapsedSeconds": execution_ms / 1000}
                if isinstance(execution_ms, (int, float)) else {})}))
        else:
            for name, data in output.get("files", {}).items():
                path = (root / "work" / name).resolve()
                if not path.is_relative_to((root / "work").resolve()) or not any(name==a or name.startswith(a+"/") for a in info["files"]):
                    raise ValueError("Unexpected artifact path")
                path.parent.mkdir(parents=True, exist_ok=True)
                save(path, base64.b64decode(data,validate=True))
            if result.get("status") == "COMPLETED":
                (root/"cloud-fetched").touch()


def hf_api():
    from huggingface_hub import HfApi
    return HfApi(endpoint="https://huggingface.co", token=True)


def hf_gpus(api):
    rows = []
    for item in api.list_jobs_hardware():
        gpu = item.accelerator
        if not gpu or gpu.type.lower() != "gpu" or item.unit_label != "minute":
            continue
        quantity = int(gpu.quantity)
        rate = math.ceil(item.unit_cost_micro_usd * 60 / (quantity * 100)) / 10000
        if rate <= 0:
            continue
        row = {"id": item.name, "displayName": item.pretty_name, "quantity": quantity,
               "usdPerGpuHour": rate, "available": item.availability != "not_available"}
        if gpu.vram and gpu.vram.endswith(" GB"):
            row["memoryGb"] = float(gpu.vram.split()[0]) / quantity
        rows.append(row)
    return rows


def hf_flavor(api, cfg):
    desc = cfg["description"]
    choice = next((g for g in hf_gpus(api) if g["id"] == desc["accelerator"]), None)
    if (not choice or choice["quantity"] != desc["gpusTotal"]
            or choice["usdPerGpuHour"] > desc["usdPerGpuHour"]
            or choice.get("memoryGb", 0) < cfg.get("gpuMemGb", 0)):
        raise ValueError("Select a current Hugging Face hardware configuration and price")
    return choice


# Execute from local disk. Bucket mounts are object storage, not POSIX workspaces.
HF_COMMAND = """
import json, pathlib, shutil, subprocess, sys, tempfile, zipfile
work = pathlib.Path("/tmp/mulagent/work")
work.mkdir(parents=True)
subprocess.run(["tar", "-xf", "/ma/input.tar", "-C", str(work)], check=True)
result = subprocess.call(sys.argv[2:], cwd=work)
with tempfile.TemporaryDirectory() as tmp:
    path = pathlib.Path(tmp) / "output.zip"
    with zipfile.ZipFile(path, "w") as out:
        for name in json.loads(sys.argv[1]):
            base = work / name
            for item in base.rglob("*") if base.is_dir() else [base]:
                if item.is_file() and item.resolve().is_relative_to(work) and not item.is_symlink():
                    out.write(item, item.relative_to(work))
    shutil.copyfile(path, "/ma/output.zip")
sys.exit(result)
"""


def hf_terminal(root, info, status):
    # Only this attempt's newly-created private bucket may be removed.
    if info.get("bucket"):
        hf_api().delete_bucket(info["bucket"], missing_ok=True)
    if "elapsedSeconds" in status and "rate" in info:
        billed = math.ceil(status["elapsedSeconds"] / 60) * info["rate"] / 60
        with closing(sqlite3.connect(root.parent / "cloud-budget.sqlite")) as db, db:
            db.execute("UPDATE reservations SET usd=? WHERE job=?", (billed, root.name))
    (root / "cloud-fetched").touch()
    save(root / "cloud-status.json", json.dumps(status).encode())


def submit_hf(root, cfg, job, info, seconds):
    import tarfile
    info["rate"] = cfg["description"]["usdPerGpuHour"] * job["resources"]["gpus"] + cfg.get("baseUsdPerHour", 0)
    try:
        from huggingface_hub import Volume
        api = hf_api()
        gpu = hf_flavor(api, cfg)
        if job["resources"]["gpus"] != gpu["quantity"] or seconds <= 0:
            raise ValueError("Hardware request changed")
        owner = api.whoami()["name"]
        bucket = owner + "/mulagent-" + root.name
        api.create_bucket(bucket_id=bucket, private=True, exist_ok=False)
        info.update(bucket=bucket, owner=owner)
        save(root / "provider.json", json.dumps(info).encode())
        if not api.bucket_info(bucket).private:
            raise ValueError("Expected a private storage bucket")
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "input.tar"
            with tarfile.open(source, "w") as archive:
                archive.add(root / "work", arcname=".")
            api.batch_bucket_files(bucket, add=[(source, "input.tar")])
        volume = Volume(type="bucket", source=bucket, mount_path="/ma", read_only=False)
        # Persist intent before the only billable call. A lost reply is resolved by
        # label on the next poll, never by submitting a second copy.
        info["deadline"] = time.time() + 900 + seconds + 60
        save(root / "provider.json", json.dumps(info).encode())
        remote = api.run_job(
            namespace=owner, image=cfg["defaultImage"], flavor=gpu["id"],
            command=["python3", "-c", HF_COMMAND, json.dumps(info["files"]), *job["command"]],
            secrets=job.get("env", {}), volumes=[volume], timeout=seconds,
            scheduling_timeout=900, attempts=1, labels={"mulagent": root.name},
        )
        info["native"] = remote.id
    except Exception as exc:
        code = getattr(getattr(exc, "response", None), "status_code", None)
        if "deadline" not in info or (code is not None and 400 <= code < 500 and code != 408):
            hf_terminal(root, info, {"state": "failed", "elapsedSeconds": 0})
        raise


def handle_hf(action, root, info):
    import zipfile
    api = hf_api()
    if (root / "hf-terminal.json").exists():
        status = json.loads((root / "hf-terminal.json").read_text())
        hf_terminal(root, info, status)
        print(json.dumps(status))
        return
    if "native" not in info:
        matches = []
        if "deadline" in info:
            matches = [j for j in api.list_jobs(namespace=info["owner"], labels={"mulagent": root.name})
                       if (j.labels or {}).get("mulagent") == root.name]
        if not matches:
            if time.time() < info.get("deadline", 0):
                if action == "cancel":
                    raise RuntimeError("Pending launch reconciliation")
                print(json.dumps({"state": "unknown"}))
                return
            status = {"state": "failed"}
            hf_terminal(root, info, status)
            print(json.dumps(status))
            return
        if len(matches) != 1:
            raise RuntimeError("Ambiguous Hugging Face job identity")
        info["native"] = matches[0].id
        save(root / "provider.json", json.dumps(info).encode())
    ids = {"job_id": info["native"], "namespace": info["owner"]}
    remote = api.inspect_job(**ids)
    terminal = {"COMPLETED": "succeeded", "ERROR": "failed", "CANCELED": "cancelled", "DELETED": "failed"}
    if action == "cancel" and remote.status.stage not in terminal:
        api.cancel_job(**ids)
        remote = api.inspect_job(**ids)
        if remote.status.stage not in terminal:
            raise RuntimeError("Cancellation not confirmed yet")
    stage = remote.status.stage
    state = terminal.get(stage, {"RUNNING": "running", "SCHEDULING": "queued"}.get(stage, "unknown"))
    status = {"state": state, "nativeId": remote.id}
    if remote.started_at:
        status["startedAt"] = remote.started_at.isoformat()
    if remote.finished_at:
        status["endedAt"] = remote.finished_at.isoformat()
    if remote.durations and remote.durations.running_secs is not None:
        status["elapsedSeconds"] = remote.durations.running_secs
    elif not remote.started_at and stage in terminal:
        status["elapsedSeconds"] = 0
    log = root / "log"
    if stage in terminal or (stage == "RUNNING" and time.time() - log.stat().st_mtime >= 15):
        try:
            lines = api.fetch_job_logs(**ids, follow=False, tail=500)
            save(log, "\n".join(lines).encode()[-131073:])
        except Exception:
            pass
    if stage in terminal:
        if stage in ("COMPLETED", "ERROR") and not (root / "cloud-fetched").exists():
            with tempfile.TemporaryDirectory() as tmp:
                result = Path(tmp) / "output.zip"
                api.download_bucket_files(info["bucket"], [("output.zip", result)])
                try:
                    if result.exists():
                        extract_outputs(result, root, info["files"])
                    elif state == "succeeded":
                        status["state"] = "failed"
                except (ValueError, zipfile.BadZipFile):
                    status["state"] = "failed"
        save(root / "hf-terminal.json", json.dumps(status).encode())
        hf_terminal(root, info, status)
    print(json.dumps(status))


def extract_outputs(source, root, files):
    import zipfile
    work = (root / "work").resolve()
    with zipfile.ZipFile(source) as archive:
        for entry in archive.infolist():
            path = (work / entry.filename).resolve()
            if (".." in Path(entry.filename).parts or not path.is_relative_to(work)
                    or not any(entry.filename == name or entry.filename.startswith(name + "/") for name in files)):
                raise ValueError("Unexpected artifact")
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
                shutil.copyfileobj(src, out)
            os.replace(out.name, path)


def lookup_modal_app(modal):
    try:
        return modal.App.lookup("mulagent")
    except modal.exception.NotFoundError:
        return None


def check(config):
    if config["cloudProvider"] == "hf":
        hub = hf_api()
        next(iter(hub.list_jobs(labels={"mulagent": "probe"})), None)
        hf_flavor(hub, config)
        return
    if config["cloudProvider"] == "colab":
        colab_usage()
        return
    if config["cloudProvider"] == "runpod":
        api(config["endpoint"], "health")
    else:
        import modal
        lookup_modal_app(modal)


def monitor(config):
    if config["cloudProvider"] == "hf":
        gpu = hf_flavor(hf_api(), config)
        print(json.dumps({"gpusFree": gpu["quantity"] if gpu["available"] else 0}))
        return
    if config["cloudProvider"] == "colab":
        usage = colab_usage()
        if usage["balance"]["amount"] <= 0:
            raise ValueError("Cloud account balance exhausted")
        print(json.dumps({}))
        return
    if config["cloudProvider"] == "runpod":
        health = api(config["endpoint"], "health")
        free = health["workers"].get("idle", 0) * config["description"]["gpusTotal"]
        queued = health["jobs"].get("inQueue", 0)
    else:
        import modal
        app = lookup_modal_app(modal)
        active = (
            modal.Sandbox.list(app_id=app.app_id, tags={"backend": config["description"]["id"]})
            if app else ()
        )
        used = sum(int(sb.get_tags()["gpus"]) for sb in active)
        free = max(0, config["description"]["gpusTotal"] - used)
        queued = 0
    print(json.dumps({"gpusFree":free,"queueDepth":queued}))



COLAB_GPUS = ("T4", "L4", "G4", "H100", "A100")


COLAB_SESSION_FILE = None


# The CLI's "new" command generates a notebook hash internally. Keeping that hash stable lets a
# restarted server release its own allocation even if the original allocation response was lost.
COLAB_ASSIGNMENT = """
import os, sys, uuid
from colab_cli.auth import AuthProvider
from colab_cli.client import Assignment
from colab_cli.commands.session import resolve_runtime_options
from colab_cli.common import state
from colab_cli.state import SessionState
action, session, gpu, config = sys.argv[1:]
state.config_path = config
state.use_public_api = False
state.auth_provider = AuthProvider.ADC if os.environ.get("T3_COLAB_USING_ADC") else AuthProvider.OAUTH2
variant, accelerator, shape = resolve_runtime_options(gpu=gpu)
key = uuid.UUID(session.removeprefix("mulagent-"))
if action == "release":
    allocation = state.client._get_assignment(key, variant, accelerator, shape)
    if isinstance(allocation, Assignment):
        state.client.unassign(allocation.endpoint)
    state.store.remove(session)
else:
    allocation = state.client.assign(key, variant, accelerator, shape)
    proxy = allocation.runtime_proxy_info
    state.store.add(SessionState(name=session, token=proxy.token, url=proxy.url,
        endpoint=allocation.endpoint, token_expires_at=proxy.expires_at(),
        variant=variant.value, accelerator=accelerator.value, machine_shape=shape.name))
"""


def colab(args, timeout=15):
    env = os.environ.copy()
    adc = env.pop("T3_COLAB_ADC", None)
    with tempfile.TemporaryFile() as credentials:
        if adc:
            credentials.write(adc.encode())
            credentials.seek(0)
            env["GOOGLE_APPLICATION_CREDENTIALS"] = f"/dev/fd/{credentials.fileno()}"
        if args[0] in ("new", "release"):
            if adc:
                env["T3_COLAB_USING_ADC"] = "1"
            env["COLAB_CLI_ASSIGN_RETRIES"] = "0"
            command = [sys.executable, "-c", COLAB_ASSIGNMENT, args[0], args[2], args[4], str(COLAB_SESSION_FILE)]
        else:
            command = [sys.executable, "-m", "colab_cli.cli", *(["--auth=adc"] if adc else []),
                       *(["--config", str(COLAB_SESSION_FILE)] if COLAB_SESSION_FILE else []), *args]
        return subprocess.run(
            command,
            env=env, pass_fds=(credentials.fileno(),) if adc else (),
            stdin=subprocess.DEVNULL, capture_output=True, text=True,
            timeout=timeout, check=True,
        ).stdout


def colab_exec(session, source):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".py") as script:
        script.write(source)
        script.flush()
        return colab(["exec", "-s", session, "-f", script.name], timeout=60)


def submit_colab(root, cfg, job, info, seconds):
    import zipfile
    gpu = cfg["description"].get("accelerator")
    if gpu not in COLAB_GPUS or job["resources"]["gpus"] != 1:
        raise ValueError("Unsupported Colab GPU or sandbox request")
    session = "mulagent-" + root.name
    started = time.time()
    deadline = started + seconds
    info.update(native=session, gpu=gpu, started=started, deadline=deadline)
    save(root / "provider.json", json.dumps(info).encode())
    try:
        colab(["new", "-s", session, "--gpu", gpu], timeout=90)
        # Budget estimates use $0.10 per compute unit; usage is account-wide, so this bound is conservative.
        usage = colab_usage()
        if usage["balance"]["amount"] <= 0 or usage["spendPerHour"] * 0.10 > cfg["description"]["usdPerGpuHour"]:
            raise ValueError("Colab usage exceeds configured GPU rate or balance")
        # The kernel releases the VM at its deadline even if the scheduler loses its connection.
        colab_exec(session, f"import threading,time\nfrom google.colab import runtime\n"
                            f"_expiry = threading.Timer(max(0,{deadline!r}-time.time()),runtime.unassign)\n_expiry.start()")
        with tempfile.NamedTemporaryFile(suffix=".zip") as staged:
            with zipfile.ZipFile(staged.name, "w") as archive:
                for path in (root / "work").rglob("*"):
                    if path.is_file() and not path.is_symlink():
                        archive.write(path, path.relative_to(root / "work"))
            colab(["upload", "-s", session, staged.name, "/content/input.zip"], timeout=90)
        runner = """
import json, os, subprocess, zipfile
from pathlib import Path
work = Path('/content/work')
work.mkdir(exist_ok=True)
with zipfile.ZipFile('/content/input.zip') as archive:
    archive.extractall(work)
    for entry in archive.infolist():
        (work / entry.filename).chmod((entry.external_attr >> 16) & 0o777)
for key in ("MULAGENT_RECEIPT_DIR", "MULAGENT_CHECKPOINT_DIR"):
    if env.get(key):
        Path(env[key]).mkdir(parents=True, exist_ok=True)
with open('/content/output.log','wb') as log:
    try:
        code = subprocess.call(command, cwd=work, env={**os.environ, **env}, stdout=log, stderr=subprocess.STDOUT)
    except OSError as error:
        log.write(str(error).encode())
        code = 127
with zipfile.ZipFile('/content/output.zip','w') as archive:
    for name in files:
        target = work / name
        for path in target.rglob('*') if target.is_dir() else [target]:
            if path.is_file() and path.resolve().is_relative_to(work):
                archive.write(path,path.relative_to(work))
Path('/content/result.tmp').write_text(str(code))
Path('/content/result.tmp').replace('/content/result')
"""
        data = f"command={job['command']!r}\nenv={job.get('env', {})!r}\nfiles={info['files']!r}\n"
        colab_exec(session, "import subprocess,sys\nfrom pathlib import Path\nPath('/content/output.log').touch()\n"
                   f"subprocess.Popen([sys.executable,'-c',{(data+runner)!r}],"
                   "stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)")
    except BaseException:
        finish_colab(root, session, {"state":"failed"})
        raise


def finish_colab(root, session, status):
    pending = root / "colab-terminal.json"
    save(pending, json.dumps(status).encode())
    info = json.loads((root / "provider.json").read_text())
    try:
        colab(["stop", "-s", session])
    except (subprocess.SubprocessError, OSError):
        colab(["release", "-s", session, "--gpu", info["gpu"]])
    status["elapsedSeconds"] = max(0, min(info["deadline"], time.time()) - info["started"])
    save(root / "cloud-status.json", json.dumps(status).encode())
    (root / "cloud-fetched").touch()


def handle_colab(action, root, info):
    import zipfile
    session = info["native"]
    if action == "cancel":
        finish_colab(root, session, {"state":"cancelled"})
        return
    if action == "fetch":
        raise ValueError("Colab results have not been collected")
    if (root / "colab-terminal.json").exists():
        status = json.loads((root / "colab-terminal.json").read_text())
    elif time.time() >= info["deadline"]:
        status = {"state":"failed"}
    else:
        result = colab_exec(session, "from pathlib import Path\np=Path('/content/result')\n"
                            "print('T3_RESULT='+ (p.read_text() if p.exists() else 'running'))")
        import re
        match = re.search(r"^T3_RESULT=(running|-?\d+)$", result, re.M)
        if not match:
            raise ValueError("Colab returned no job status")
        colab(["download","-s",session,"/content/output.log",str(root/"log")])
        if match[1] == "running":
            print(json.dumps({"state":"running"}))
            return
        code = int(match[1])
        try:
            with tempfile.NamedTemporaryFile() as artifacts:
                colab(["download","-s",session,"/content/output.zip",artifacts.name], timeout=90)
                extract_outputs(artifacts.name, root, info["files"])
            (root/"cloud-fetched").touch()
            status = {"state":"succeeded" if code == 0 else "failed","exitCode":code}
        except Exception:
            status = {"state":"failed"}
    finish_colab(root, session, status)
    print(json.dumps(status))


def colab_usage():
    import re
    output = colab(["usage"])
    balance = re.search(r"^Current balance: (-?\d+(?:\.\d+)?) compute units$", output, re.M)
    rate = re.search(r"^Usage rate: (\d+(?:\.\d+)?)/hr$", output, re.M)
    if not balance or not rate:
        raise ValueError("Unrecognized Colab usage response")
    return {"balance": {"amount": float(balance[1]), "unit": "compute_units"},
            "spendPerHour": float(rate[1]),
            "gpuTypes": [{"id": gpu, "displayName": gpu} for gpu in COLAB_GPUS]}


def colab_oauth(action):
    from importlib.resources import files
    from colab_cli.auth import PUBLIC_SCOPES, REMOTE_REDIRECT_URI
    from google_auth_oauthlib.flow import InstalledAppFlow
    config = json.loads(files("colab_cli").joinpath("oauth_config.json").read_text())
    flow = InstalledAppFlow.from_client_config(config, PUBLIC_SCOPES,
        code_verifier=os.environ["T3_COLAB_VERIFIER"], autogenerate_code_verifier=False)
    flow.redirect_uri = REMOTE_REDIRECT_URI
    if action == "colab-start":
        url, _ = flow.authorization_url(prompt="consent", token_usage="remote")
        print(url)
    else:
        flow.oauth2session.scope = None
        token = flow.fetch_token(code=os.environ["T3_COLAB_CODE"], timeout=10)
        if not token.get("refresh_token"):
            raise ValueError("Missing refresh token")
        print(json.dumps({"type": "authorized_user", "client_id": config["installed"]["client_id"],
                          "client_secret": config["installed"]["client_secret"],
                          "refresh_token": token["refresh_token"]}))


def cloud_account(provider):
    if provider == "hf":
        api = hf_api()
        return {"accountLabel": api.whoami()["name"], "gpuTypes": hf_gpus(api)}
    if provider == "colab":
        return colab_usage()
    if provider == "modal":
        import modal
        lookup_modal_app(modal)
        # Published GPU-only prices in USD/second: https://modal.com/pricing
        prices = [("T4",16,.000150), ("L4",24,.000206), ("A10",24,.000275),
                  ("L40S",48,.000553), ("A100-40GB",40,.000608), ("A100-80GB",80,.000747),
                  ("A100",40,.000608), ("H100",80,.001192), ("H200",141,.001386),
                  ("B200",192,.002081), ("B300",288,.002497), ("RTX-PRO-6000",96,.000942)]
        from datetime import datetime, timedelta, timezone
        end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        try:
            rows = modal.Workspace.from_context().billing.report(start=end-timedelta(hours=1), end=end, resolution="h")
            spend = {"spendPerHour": float(sum(row.cost for row in rows))}
        except Exception:
            spend = {}
        return {**spend, "balanceUnavailableReason": "Modal does not expose a credit balance.",
                "gpuTypes": [{"id":gpu, "displayName":gpu, "memoryGb":memory,
                              "usdPerGpuHour":rate*3600} for gpu,memory,rate in prices]}
    query = "{ myself { clientBalance currentSpendPerHr } gpuTypes { id displayName memoryInGb securePrice } }"
    request = urllib.request.Request("https://api.runpod.io/graphql",
        data=json.dumps({"query":query}).encode(), headers={"Content-Type":"application/json",
        "Authorization":"Bearer "+os.environ["RUNPOD_API_KEY"]})
    with urllib.request.urlopen(request, timeout=10) as response:
        payload = json.load(response)
    if payload.get("errors"):
        raise ValueError("RunPod account query failed")
    account = payload["data"]["myself"]
    return {"balance":{"amount":account["clientBalance"],"unit":"usd"},
            "spendPerHour":account["currentSpendPerHr"],
            "gpuTypes":[{"id":gpu["id"],"displayName":gpu["displayName"],
                         "memoryGb":gpu["memoryInGb"],
                         **({"usdPerGpuHour":gpu["securePrice"]} if gpu.get("securePrice") is not None else {})}
                        for gpu in payload["data"]["gpuTypes"]]}


if __name__ == "__main__":
    action, folder = sys.argv[-2:]
    use_provider_python(sys.argv[1] if len(sys.argv) == 4 else folder)
    if action in ("submit", "status", "fetch", "cancel"):
        COLAB_SESSION_FILE = Path(folder) / "colab-session.json"
    if action in ("tools", "account", "colab-start", "colab-complete"):
        try:
            if action == "tools":
                print("server-login" if has_server_login(folder) else "available")
            elif action == "account":
                print(json.dumps(cloud_account(folder)))
            else:
                colab_oauth(action)
        except (ModuleNotFoundError, FileNotFoundError):
            sys.exit("Cloud provider software unavailable")
        except (TimeoutError, subprocess.TimeoutExpired):
            sys.exit("Cloud provider request timed out")
        except urllib.error.HTTPError as exc:
            sys.exit("Cloud provider denied access" if exc.code in (401,403) else "Cloud provider request failed")
        except Exception:
            sys.exit("Cloud provider request failed")
    elif action == "monitor":
        monitor(json.load(sys.stdin))
    elif action == "check":
        check(json.load(sys.stdin))
    elif action == "submit":
        submit(Path(folder))
    else:
        handle(action, Path(folder), sys.argv[1] if len(sys.argv) == 4 else None)
