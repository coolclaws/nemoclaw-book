# 第 5 章 Blueprint 生命周期

> Blueprint 是 NemoClaw 的"合同"——它定义了沙盒应该长什么样，而不是如何构建它。声明式设计的精髓在于意图与实现的分离。

## 5.1 blueprint.yaml 的结构

Blueprint 是整个 NemoClaw 系统的声明式核心：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L1-60
version: "0.1.0"
min_openshell_version: "0.1.0"
min_openclaw_version: "2026.3.0"
digest: ""  # 在发布时计算

profiles:
  - default
  - ncp
  - nim-local
  - vllm

components:
  sandbox:
    image: "ghcr.io/nvidia/openshell-community/sandboxes/openclaw:latest"
    name: "openclaw"
    forward_ports:
      - 18789

  inference:
    profiles:
      default:
        provider_type: "nvidia"
        provider_name: "nvidia-inference"
        endpoint: "https://integrate.api.nvidia.com/v1"
        model: "nvidia/nemotron-3-super-120b-a12b"

      ncp:
        provider_type: "nvidia"
        provider_name: "nvidia-ncp"
        dynamic_endpoint: true
        # ...

      nim-local:
        provider_type: "openai"
        provider_name: "nim-local"
        endpoint: "http://nim-service.local:8000/v1"
        model: "nvidia/nemotron-3-super-120b-a12b"
```

Blueprint 有几个关键设计点：

1. **多 Profile 支持**：同一个 Blueprint 支持 `default`（云端）、`ncp`（NVIDIA 合作伙伴）、`nim-local`（本地 NIM）、`vllm`（vLLM 实例）四种部署模式，通过 `--profile` 参数切换。

2. **版本约束**：`min_openshell_version` 和 `min_openclaw_version` 确保运行时兼容性，避免版本不匹配导致的静默错误。

3. **digest 字段**：生产发布时会填入内容哈希，用于验证 Blueprint 的完整性，防止供应链攻击。

## 5.2 Runner 的进程间通信协议

Python Runner 通过标准输出与调用方（TypeScript 层）通信，使用了一个简单但有效的文本协议：

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L22-36
def log(msg: str) -> None:
    print(msg, flush=True)

def progress(pct: int, label: str) -> None:
    print(f"PROGRESS:{pct}:{label}", flush=True)

def emit_run_id() -> str:
    rid = f"nc-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:8]}"
    print(f"RUN_ID:{rid}", flush=True)
    return rid
```

协议规范（来自文件头注释）：

```
Protocol:
  - stdout lines starting with PROGRESS:<0-100>:<label>
    are parsed as progress updates
  - stdout line RUN_ID:<id> reports the run identifier
  - exit code 0 = success, non-zero = failure
```

这个协议设计非常轻量，TypeScript 调用方只需解析每行输出中的前缀即可获得状态更新，无需复杂的 JSON 解析或 IPC 框架。

## 5.3 plan 动作

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L71-113
def action_plan(
    profile: str,
    blueprint: dict[str, Any],
    *,
    dry_run: bool = False,
    endpoint_url: str | None = None,
) -> dict[str, Any]:
    """Plan the deployment: validate inputs, resolve profile, check prerequisites."""
    rid = emit_run_id()
    progress(10, "Validating blueprint")

    inference_profiles = blueprint.get("components", {}).get("inference", {}).get("profiles", {})
    if profile not in inference_profiles:
        available = ", ".join(inference_profiles.keys())
        log(f"ERROR: Profile '{profile}' not found. Available: {available}")
        sys.exit(1)

    progress(20, "Checking prerequisites")
    if not openshell_available():
        log("ERROR: openshell CLI not found.")
        sys.exit(1)

    # 构建 plan 对象并序列化输出
    plan = {
        "run_id": rid,
        "profile": profile,
        "sandbox": { ... },
        "inference": { ... },
        "dry_run": dry_run,
    }

    progress(100, "Plan complete")
    log(json.dumps(plan, indent=2))
    return plan
```

`plan` 动作是纯验证阶段，不修改任何状态。它验证 profile 存在、openshell 可用，然后输出一个 JSON 格式的执行计划。这与 Terraform `plan` 的设计哲学完全一致：**先展示意图，再执行**。

## 5.4 apply 动作

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L116-175
def action_apply(profile, blueprint, plan_path=None, endpoint_url=None):
    """Apply the plan: create sandbox, configure provider, set inference route."""
    rid = emit_run_id()

    # Step 1: 创建沙盒
    progress(20, "Creating OpenClaw sandbox")
    create_args = ["openshell", "sandbox", "create", "--from", sandbox_image, "--name", sandbox_name]
    result = run_cmd(create_args, check=False, capture=True)
    if result.returncode != 0:
        if "already exists" in (result.stderr or ""):
            log(f"Sandbox '{sandbox_name}' already exists, reusing.")
        else:
            log(f"ERROR: Failed to create sandbox: {result.stderr}")
            sys.exit(1)

    # Step 2: 配置推理提供者
    progress(50, "Configuring inference provider")
    provider_args = ["openshell", "provider", "create", "--name", provider_name, "--type", provider_type]
    if credential:
        provider_args.extend(["--credential", f"OPENAI_API_KEY={credential}"])
    if endpoint:
        provider_args.extend(["--config", f"OPENAI_BASE_URL={endpoint}"])
    run_cmd(provider_args, check=False, capture=True)

    # Step 3: 设置推理路由
    progress(70, "Setting inference route")
    run_cmd(["openshell", "inference", "set", "--provider", provider_name, "--model", model], ...)

    # Step 4: 保存运行状态
    progress(85, "Saving run state")
    state_dir = Path.home() / ".nemoclaw" / "state" / "runs" / rid
    state_dir.mkdir(parents=True, exist_ok=True)
    (state_dir / "plan.json").write_text(json.dumps({...}, indent=2))

    progress(100, "Apply complete")
```

`apply` 的设计有几个亮点：

- **幂等的沙盒创建**：检测到"already exists"时跳过而非报错
- **命令以 argv list 传入**（`run_cmd` 接受 `list[str]`），不使用 `shell=True`，避免注入风险
- **State 持久化**：每次 apply 都生成唯一 run_id，状态保存在 `~/.nemoclaw/state/runs/`

## 5.5 rollback 动作

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L191-215
def action_rollback(rid: str) -> None:
    """Rollback a specific run: stop sandbox, remove provider config."""
    state_dir = Path.home() / ".nemoclaw" / "state" / "runs" / rid
    plan = json.loads(plan_file.read_text())
    sandbox_name = plan.get("sandbox_name", "openclaw")

    progress(30, f"Stopping sandbox {sandbox_name}")
    run_cmd(["openshell", "sandbox", "stop", sandbox_name], ...)

    progress(60, f"Removing sandbox {sandbox_name}")
    run_cmd(["openshell", "sandbox", "remove", sandbox_name], ...)

    progress(90, "Cleaning up run state")
    (state_dir / "rolled_back").write_text(datetime.now(UTC).isoformat())
```

Rollback 通过 run_id 查找历史 plan，然后按逆向顺序清理资源。注意 `rolled_back` 文件的写入——这是一个简单的状态标记，避免重复回滚。

## 5.6 run_cmd 的安全设计

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L50-58
def run_cmd(
    args: list[str],
    *,
    check: bool = True,
    capture: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Run a command as an argv list (never shell=True)."""
    return subprocess.run(args, check=check, capture_output=capture, text=True)
```

注释明确写了 `never shell=True`。使用 `list[str]` 传参意味着每个参数都是独立的，不会经过 shell 解析，完全消除了命令注入的可能性。这是一个非常好的安全习惯。

## 本章小结

Blueprint 生命周期由 `plan`、`apply`、`status`、`rollback` 四个动作组成，通过简单的文本协议（`PROGRESS:`/`RUN_ID:`）与上层通信。`never shell=True` 的 `run_cmd` 设计是安全编程的典范。多 Profile 机制让同一套声明式配置能适配云端、本地 NIM、vLLM 等多种推理后端。
