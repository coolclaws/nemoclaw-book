## 第十六章 GPU 检测与 VRAM 匹配

> 硬件千差万别，软件必须学会自适应——不是每台机器都有 80GB 的 A100。

### GPU 检测的总体策略

NemoClaw 在两个层面实现了 GPU 检测：JavaScript 模块 `nim.js` 中的 `detectGpu` 函数用于运行时检测，Shell 脚本 `install.sh` 中的 `detect_gpu` 和 `get_vram_mb` 函数用于安装阶段检测。两者的检测逻辑一脉相承，但适用场景不同——前者面向 NIM 容器管理，后者面向 Ollama 模型拉取。

### nvidia-smi 查询 VRAM

`detectGpu` 函数的第一步是通过 `nvidia-smi` 查询 GPU 的显存信息：

```javascript
// 文件: bin/lib/nim.js L28-46
const output = runCapture(
  "nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits",
  { ignoreError: true }
);
if (output) {
  const lines = output.split("\n").filter((l) => l.trim());
  const perGpuMB = lines.map((l) => parseInt(l.trim(), 10)).filter((n) => !isNaN(n));
  if (perGpuMB.length > 0) {
    const totalMemoryMB = perGpuMB.reduce((a, b) => a + b, 0);
    return {
      type: "nvidia",
      count: perGpuMB.length,
      totalMemoryMB,
      perGpuMB: perGpuMB[0],
      nimCapable: true,
    };
  }
}
```

`--query-gpu=memory.total` 返回每块 GPU 的总显存（MiB），`--format=csv,noheader,nounits` 确保输出是纯数字。多 GPU 环境下，输出会有多行，函数将每行解析为一个显存值，并计算总和。返回结果中的 `nimCapable: true` 标记表示该 GPU 可以运行 NIM 容器。

`ignoreError: true` 参数至关重要——在没有 NVIDIA GPU 的机器上（如 Apple Silicon Mac），`nvidia-smi` 命令本身就不存在，必须静默失败而非抛出异常。

### DGX Spark GB10 统一内存检测

DGX Spark 搭载的 GB10 芯片采用 Grace-Blackwell 统一内存架构，CPU 与 GPU 共享 128GB 物理内存。标准的 VRAM 查询对 GB10 无效，因为统一内存不会在 `memory.total` 字段中报告。`detectGpu` 函数通过 GPU 名称来识别这种特殊硬件：

```javascript
// 文件: bin/lib/nim.js L50-70
const nameOutput = runCapture(
  "nvidia-smi --query-gpu=name --format=csv,noheader,nounits",
  { ignoreError: true }
);
if (nameOutput && nameOutput.includes("GB10")) {
  // GB10 has 128GB unified memory shared with Grace CPU — use system RAM
  let totalMemoryMB = 0;
  try {
    const memLine = runCapture("free -m | awk '/Mem:/ {print $2}'",
      { ignoreError: true });
    if (memLine) totalMemoryMB = parseInt(memLine.trim(), 10) || 0;
  } catch {}
  return {
    type: "nvidia",
    count: 1,
    totalMemoryMB,
    perGpuMB: totalMemoryMB,
    nimCapable: true,
    spark: true,
  };
}
```

当检测到 GPU 名称包含 "GB10" 时，函数不再使用 VRAM 查询，而是通过 `free -m` 获取系统总内存。返回对象中的 `spark: true` 标志使调用者能够区分 DGX Spark 与传统 GPU 服务器，在后续的模型选择中做出更准确的决策。

### Apple Silicon 检测

对于 macOS 平台，函数使用 `system_profiler` 获取 GPU 信息：

```javascript
// 文件: bin/lib/nim.js L74-111
if (process.platform === "darwin") {
  const spOutput = runCapture(
    "system_profiler SPDisplaysDataType 2>/dev/null",
    { ignoreError: true }
  );
  // ... 解析 Chipset Model、VRAM、Core 数量
  return {
    type: "apple",
    name,
    count: 1,
    cores: coresMatch ? parseInt(coresMatch[1], 10) : null,
    totalMemoryMB: memoryMB,
    perGpuMB: memoryMB,
    nimCapable: false,
  };
}
```

Apple Silicon 返回的 `nimCapable: false` 标记是关键——NIM 容器依赖 NVIDIA CUDA 运行时，无法在 Apple GPU 上运行。但内存信息仍然有用，可以指导 Ollama 等支持 Metal 加速的本地推理引擎选择合适的模型规模。

Apple Silicon 同样采用统一内存架构，因此当 `VRAM` 字段不可用时，函数回退到 `sysctl -n hw.memsize` 获取系统总内存。

### 模型选择与 VRAM 匹配

安装脚本中的模型选择逻辑直接基于 VRAM 容量：

```bash
# 文件: install.sh L184-190
if (( vram_gb >= 120 )); then
  info "Pulling nemotron-3-super:120b…"
  ollama pull nemotron-3-super:120b
else
  info "Pulling nemotron-3-nano:30b…"
  ollama pull nemotron-3-nano:30b
fi
```

120GB 是分界线：拥有 120GB 以上 VRAM 的设备（如 DGX Spark 的 128GB 统一内存或双 A100 80GB）可以运行完整的 Nemotron 3 Super 120B 模型；其余设备则降级到 Nano 30B。这个阈值的选择考虑了模型权重本身的显存占用以及 KV 缓存等运行时开销。

### 安装脚本中的 GPU 自动检测流程

`install.sh` 的 GPU 检测更为简洁，专注于"有没有 GPU"这一二元判断：

```bash
# 文件: install.sh L130-136
detect_gpu() {
  if command_exists nvidia-smi; then
    nvidia-smi &>/dev/null && return 0
  fi
  return 1
}
```

只有检测到 GPU 时才会安装 Ollama 并拉取模型。没有 GPU 的机器（如纯 CPU 云 VM）将跳过本地推理引擎的安装，用户仍可通过 NVIDIA Build 云端 API 使用推理服务。

`get_vram_mb` 函数为 macOS 提供了特殊处理：

```bash
# 文件: install.sh L146-153
if [[ "$(uname -s)" == "Darwin" ]] && command_exists sysctl; then
  local bytes
  bytes=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
  echo $(( bytes / 1024 / 1024 ))
  return
fi
```

macOS 上通过 `sysctl` 读取总内存字节数并转换为 MiB。这与 `nim.js` 中 Apple Silicon 检测的回退逻辑保持一致。

### 本章小结

NemoClaw 的 GPU 检测机制覆盖了三种硬件平台：标准 NVIDIA GPU（通过 `nvidia-smi` 查询 VRAM）、DGX Spark GB10（通过 GPU 名称识别并读取系统内存）和 Apple Silicon（通过 `system_profiler` 获取芯片信息）。VRAM 容量直接决定了模型选择，120GB 为 Super/Nano 的分界线。`nimCapable` 标志区分了可运行 NIM 容器的 NVIDIA GPU 与仅支持 Ollama 的 Apple GPU，确保自动检测流程不会在不兼容的硬件上尝试错误的部署路径。
