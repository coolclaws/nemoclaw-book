# 第 9 章 Blueprint Runner（Python）

> Python 在 NemoClaw 的架构中承担了一个微妙的角色：它不是主角，却是不可或缺的执行者。通过子进程调用，TypeScript 层将声明式意图传递给 Python，Python 将其翻译为 openshell 命令序列。

## 9.1 Runner 的定位

Blueprint Runner 是一个 Python 脚本，由 TypeScript 层通过 `subprocess` 调用：

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L1-20
"""
NemoClaw Blueprint Runner

Orchestrates OpenClaw sandbox lifecycle inside OpenShell.
Called by the thin TS plugin via subprocess.

Protocol:
  - stdout lines starting with PROGRESS:<0-100>:<label>
    are parsed as progress updates
  - stdout line RUN_ID:<id> reports the run identifier
  - exit code 0 = success, non-zero = failure
"""
```

这个注释是整个文件最重要的文档——它精确定义了 Runner 与调用方的契约：结构化的 stdout 输出协议和 exit code 语义。

## 9.2 Blueprint 加载

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L40-49
def load_blueprint() -> dict[str, Any]:
    blueprint_path = Path(os.environ.get("NEMOCLAW_BLUEPRINT_PATH", "."))
    bp_file = blueprint_path / "blueprint.yaml"
    if not bp_file.exists():
        log(f"ERROR: blueprint.yaml not found at {bp_file}")
        sys.exit(1)
    with bp_file.open() as f:
        return yaml.safe_load(f)
```

`NEMOCLAW_BLUEPRINT_PATH` 环境变量允许在不同环境中指向不同的 Blueprint 文件。默认值 `.` 意味着从当前目录加载，适合本地开发；生产环境中会指向解压后的 Blueprint artifact。

使用 `yaml.safe_load` 而非 `yaml.load` 是安全的选择——`safe_load` 不执行 YAML 中的 Python 标签，防止任意代码执行。

## 9.3 run_id 的设计

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L32-36
def emit_run_id() -> str:
    rid = f"nc-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:8]}"
    print(f"RUN_ID:{rid}", flush=True)
    return rid
```

run_id 的格式是 `nc-YYYYMMDD-HHMMSS-<8位UUID>`，例如 `nc-20260315-103045-a7f23c91`。

这个设计兼顾了：
- **可读性**：时间戳部分方便人眼识别和排序
- **唯一性**：UUID 片段防止同秒内的冲突
- **可追踪性**：`nc-` 前缀方便在日志中搜索 NemoClaw 相关的 run

## 9.4 plan 动作的完整流程

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L71-113
def action_plan(profile, blueprint, *, dry_run=False, endpoint_url=None):
    rid = emit_run_id()
    progress(10, "Validating blueprint")

    # 验证 profile 存在
    inference_profiles = blueprint.get("components", {}).get("inference", {}).get("profiles", {})
    if profile not in inference_profiles:
        available = ", ".join(inference_profiles.keys())
        log(f"ERROR: Profile '{profile}' not found. Available: {available}")
        sys.exit(1)

    progress(20, "Checking prerequisites")
    if not openshell_available():
        log("ERROR: openshell CLI not found. Install OpenShell first.")
        sys.exit(1)

    # 构建执行计划
    sandbox_cfg = blueprint.get("components", {}).get("sandbox", {})
    inference_cfg = inference_profiles[profile]
    if endpoint_url:
        inference_cfg = {**inference_cfg, "endpoint": endpoint_url}

    plan = {
        "run_id": rid,
        "profile": profile,
        "sandbox": { "image": ..., "name": ..., "forward_ports": ... },
        "inference": { "provider_type": ..., "provider_name": ..., ... },
        "policy_additions": ...,
        "dry_run": dry_run,
    }

    progress(100, "Plan complete")
    log(json.dumps(plan, indent=2))
    return plan
```

`endpoint_url` 的覆盖逻辑 `{**inference_cfg, "endpoint": endpoint_url}` 是 Python 字典解包的惯用写法——创建一个新字典，在原有配置基础上覆盖 `endpoint` 字段。这用于 NCP（NVIDIA Cloud Partner）模式，其中 endpoint 是动态获取的。

## 9.5 apply 动作的状态持久化

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L165-180
# Step 4: 保存运行状态
progress(85, "Saving run state")
state_dir = Path.home() / ".nemoclaw" / "state" / "runs" / rid
state_dir.mkdir(parents=True, exist_ok=True)
(state_dir / "plan.json").write_text(
    json.dumps(
        {
            "run_id": rid,
            "profile": profile,
            "sandbox_name": sandbox_name,
            "inference": inference_cfg,
            "timestamp": datetime.now(UTC).isoformat(),
        },
        indent=2,
    )
)
```

每次 apply 都会在 `~/.nemoclaw/state/runs/{rid}/` 下创建一个 `plan.json`，记录本次部署的完整上下文。这个"audit trail"（审计轨迹）对于后续的 `status` 查询和 `rollback` 操作都是必要的。

## 9.6 status 动作

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L183-198
def action_status(rid=None):
    """Report current state of the most recent (or specified) run."""
    emit_run_id()
    state_dir = Path.home() / ".nemoclaw" / "state" / "runs"

    if rid:
        run_dir = state_dir / rid
    else:
        # 没有指定 rid，取最新的
        if not state_dir.exists():
            log("No runs found.")
            sys.exit(0)
        runs = sorted(state_dir.iterdir(), reverse=True)
        run_dir = runs[0]

    plan_file = run_dir / "plan.json"
    if plan_file.exists():
        log(plan_file.read_text())
```

`sorted(state_dir.iterdir(), reverse=True)` 利用了目录名（run_id）中时间戳的字典序来找最新的运行记录。这是一个聪明的设计——时间戳格式 `YYYYMMDD-HHMMSS` 的字典序与时间序完全一致。

## 9.7 rollback 的幂等性保证

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L201-215
def action_rollback(rid):
    state_dir = Path.home() / ".nemoclaw" / "state" / "runs" / rid
    # ...
    progress(90, "Cleaning up run state")
    (state_dir / "rolled_back").write_text(datetime.now(UTC).isoformat())
    progress(100, "Rollback complete")
```

`rolled_back` 文件是一个简单的"已完成"标记。当前代码并没有检查这个文件来阻止重复回滚，但文件的存在至少提供了可审计的回滚历史。这是一个值得改进的地方——生产级实现应该在 rollback 前检查此文件。

## 9.8 CLI 入口

```python
# 文件: nemoclaw-blueprint/orchestrator/runner.py L218-245
def main():
    parser = argparse.ArgumentParser(description="NemoClaw Blueprint Runner")
    parser.add_argument("action", choices=["plan", "apply", "status", "rollback"])
    parser.add_argument("--profile", default="default")
    parser.add_argument("--plan", dest="plan_path")
    parser.add_argument("--run-id", dest="run_id")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--endpoint-url", dest="endpoint_url", default=None,
                        help="Override endpoint URL for the selected profile")

    args = parser.parse_args()
    blueprint = load_blueprint()

    if args.action == "plan":
        action_plan(args.profile, blueprint, dry_run=args.dry_run, endpoint_url=args.endpoint_url)
    elif args.action == "apply":
        action_apply(args.profile, blueprint, plan_path=args.plan_path, ...)
    elif args.action == "status":
        action_status(rid=args.run_id)
    elif args.action == "rollback":
        if not args.run_id:
            log("ERROR: --run-id is required for rollback")
            sys.exit(1)
        action_rollback(args.run_id)
```

`--endpoint-url` 参数是 NCP 场景的关键接口——当 NVIDIA 合作伙伴提供动态端点 URL 时，TypeScript 层获取到 URL 后通过此参数传入 Runner。

## 本章小结

Blueprint Runner 是一个设计精良的"薄执行层"：它不做决策（决策在 TypeScript 层），只负责执行。`PROGRESS:/RUN_ID:` 协议使得进度反馈与日志输出共享同一个 stdout 流，简洁而高效。run state 的持久化为 rollback 和审计提供了可靠的基础。`never shell=True` 的命令执行方式是整个文件最值得学习的安全实践。
